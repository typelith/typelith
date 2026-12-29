import "../support/source.mjs"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import assert from "node:assert/strict"
import { test } from "node:test"
import { schema } from "../../../lapis-editor/src/core/model.ts"
import { EditorState } from "../../../lapis-editor/src/core/state.ts"
import { writerSpec } from "../../../lapis-editor/test/contract/spec.ts"
import "../support/db.mjs"

registerHooks({
  resolve(id, ctx, next) {
    // Stand-in for the draft-writer thread; the test decides when it replies and when it dies.
    if (id === "lith:worker") return {url: "data:text/javascript,export const Worker = globalThis.StandInWorker", shortCircuit: true}
    return next(id, ctx)
  }
})
const { LoroDoc, LoroList, LoroText } = await import("@typelith/loro")
const { LoroStore, Autosave } = await import("@typelith/loro/store")
const { holds, readEditor, remember, writeEditor, loroSyncPlugin } = await import("@typelith/loro/editor")
const { measure } = await import("../source.mjs")
const s = schema(writerSpec)
const p = text => s.node("paragraph", {}, text ? [s.text(text)] : [])

test("SQLite groups at 999ms and starts a new group at 1000ms, restore appends", t => {
  t.mock.timers.enable({apis: ["setTimeout", "Date"], now: 1000})
  const tick = ms => t.mock.timers.tick(ms)
  const store = new LoroStore(":memory:", 3)
  t.after(() => store.close())
  const doc = new LoroDoc(1)
  const first = s.doc([p("甲"), p("乙")])
  function projection(d) {
    const node = readEditor(d, s)
    return {title: "三字题", body: node.textBetween(0, node.contentSize, "\n", () => ""), tags: ["一", "二"]}
  }
  writeEditor(doc, first, s)
  const draft = store.create("1", "doc", doc, projection(doc))
  const stale = store.open("1")
  const auto = new Autosave(draft, () => projection(doc), e => { throw e })
  for (const ms of [0, 599, 600, 0]) {
    tick(ms)
    const now = s.doc([p("字" + Date.now()), p("乙")])
    writeEditor(doc, now, s)
    auto.changed()
    tick(400)
    assert.ok(readEditor(store.open("1").doc, s).eq(now))
  }
  assert.deepEqual(store.versions("1").map(v => v.continuedFrom), [null, null, 2, null, 4])
  assert.deepEqual(store.history("1").map(v => v.seq), [1, 3, 5])
  assert.throws(() => stale.save(projection(stale.doc)), /Stale/)
  auto.flush()
  assert.ok(readEditor(store.restore("1", 1, projection, 5).doc, s).eq(first))
  const frames = []
  store.replay("1", (seq, d) => {
    assert.ok(d.readOnly)
    assert.equal(seq, frames.length + 1)
    frames.push(readEditor(d, s).toJSON())
  })
  assert.equal(frames.length, 6)
  assert.deepEqual(frames[0], frames[5])
  assert.equal(store.search("三字题").length, 1)
})

test("local steps visit one path, preserve empty text identity and reject invalid versions", () => {
  const doc = new LoroDoc()
  const initial = s.doc([p("字".repeat(100000))])
  const plugin = loroSyncPlugin(doc)
  const st = new EditorState(s, initial, () => 0)
  plugin.init(st)
  const text = () => doc.getMap("doc").getList("children").child(0).getList("children").child(0)
  const id = text().id
  const tr = st.tr({origin: "composition", time: 1}).insertText("你", 50001)
  measure(() => plugin.applied(tr, st.next(tr)))
  assert.ok(readEditor(doc, s).eq(tr.doc))
  const next = st.next(tr)
  const mark = next.tr({origin: "command", time: 2}).addMark(1, 5, s.mark("strong"))
  plugin.applied(mark, next.next(mark))
  assert.ok(readEditor(doc, s).eq(mark.doc))
  writeEditor(doc, s.doc([p("")]), s)
  assert.equal(text().id, id)
  assert.equal(text().length, 0)
  doc.getMap("doc").set("schemaVersion", 99)
  assert.throws(() => readEditor(doc, s), /schemaVersion/)
})

test("continuous edits group across the two-second timer and persist the idle boundary", t => {
  t.mock.timers.enable({apis: ["setTimeout", "Date"], now: 1000})
  const store = new LoroStore(":memory:")
  t.after(() => store.close())
  const doc = new LoroDoc()
  const project = () => ({title: "稿", body: doc.getText("body").toString(), tags: []})
  const draft = store.create("burst", "doc", doc, project())
  const auto = new Autosave(draft, project, error => { throw error })
  const type = ms => {
    doc.getText("body").insert(0, "字")
    auto.changed()
    t.mock.timers.tick(ms)
  }
  type(400)
  for (let i = 0; i < 10; i++) type(200)
  assert.equal(auto.dirty, false)
  t.mock.timers.tick(800)
  type(400)
  assert.deepEqual(store.versions("burst").map(v => v.continuedFrom), [null, null, 2, null])
  assert.deepEqual(store.history("burst").map(v => v.seq), [1, 3, 4])
  assert.equal(store.open("burst").doc.getText("body").toString(), "字".repeat(12))
})

test("local typing can be undone through remote addition and removal of optional fill", async () => {
  const { remote } = await import("../../src/editor/remote.ts")
  for (const [before, after] of [[{}, {fill: "green"}], [{fill: "green"}, {}]]) {
    const paragraph = (attrs, text) => s.doc([s.node("paragraph", attrs, [s.text(text)])])
    let state = new EditorState(s, paragraph(before, "ab"), () => 0)
    state = state.next(state.tr({origin: "typing", time: 1}).insertText("X", 2, 2))
    state = state.next(remote(state, paragraph(after, "aXb"), 2))
    assert.ok(state.commands.undo(state, tr => { state = state.next(tr); return true }))
    assert.ok(state.doc.eq(paragraph(after, "ab")))
  }
})

test("holds() reads only the blocks that changed and notices a CRDT that differs", t => {
  const doc = new LoroDoc(1), known = new WeakMap()
  const first = s.doc([p("甲"), p("乙"), p("丙")])
  writeEditor(doc, first, s)
  assert.ok(holds(doc, first, s, known))
  const next = s.doc([first.child(0), p("乙二"), first.child(2)])
  assert.equal(holds(doc, next, s, known), false)
  writeEditor(doc, next, s)
  let reads = 0
  const child = LoroList.prototype.child
  const ids = t.mock.method(LoroList.prototype, "childId")
  LoroList.prototype.child = function (...args) { reads++; return child.apply(this, args) }
  try { assert.ok(holds(doc, next, s, known)) }
  finally { LoroList.prototype.child = child }
  assert.equal(reads, 2) // the block and its text
  assert.equal(ids.mock.callCount(), 2, "only those two native lookups")
  assert.equal(holds(doc, s.doc([next.child(0), next.child(1)]), s, known), false)
  // The blocks are known, but not in these places.
  const swapped = s.doc([next.child(1), next.child(0), next.child(2)])
  assert.equal(holds(doc, swapped, s, known), false)
  assert.equal(holds(doc, swapped, s), false)
  writeEditor(doc, swapped, s)
  assert.ok(holds(doc, swapped, s, known))
  const read = readEditor(doc, s), fresh = new WeakMap()
  remember(doc, read, fresh)
  ids.mock.resetCalls()
  LoroList.prototype.child = () => { throw new Error("read again") }
  try { assert.ok(holds(doc, read, s, fresh)) }
  finally { LoroList.prototype.child = child }
  assert.equal(ids.mock.callCount(), 0)
  const blocks = doc.getMap("doc").getList("children")
  blocks.child(0).getList("children").child(0).insert(0, "外")
  doc.commit()
  assert.equal(holds(doc, read, s, fresh), false, "external edit in the same container")
})

test("a document that was just read is not read again, unless the CRDT has another version by then", t => {
  const doc = new LoroDoc(1)
  writeEditor(doc, s.doc([p("甲"), p("乙")]), s)
  const open = (change = () => {}, content = undefined) => {
    const read = readEditor(doc, s), plugin = loroSyncPlugin(doc, () => 1, read)
    let state = new EditorState(s, content ?? read, () => 0)
    change()
    const reads = t.mock.method(LoroList.prototype, "child")
    plugin.init(state)
    const blocked = !plugin.filterTransaction({steps: [1], meta: {origin: "typing"}})
    plugin.attach({get state() { return state }, dispatch(tr) { state = state.next(tr); return true }})
    reads.mock.restore()
    const typing = plugin.filterTransaction({steps: [1], meta: {origin: "typing"}})
    return {plugin, blocked, typing, reads: reads.mock.callCount(), get state() { return state }}
  }
  const same = open()
  assert.deepEqual([same.reads, same.blocked, same.typing], [0, false, true])
  // A later change of the CRDT still arrives.
  writeEditor(doc, s.doc([p("甲"), p("乙二")]), s)
  assert.ok(same.state.doc.eq(s.doc([p("甲"), p("乙二")])))
  same.plugin.attach(null)
  // Changed between the reading and the opening: read, and nothing is typed into the old text.
  const later = open(() => writeEditor(doc, s.doc([p("甲"), p("丙")]), s))
  assert.ok(later.reads > 0 && later.blocked && later.typing)
  assert.ok(later.state.doc.eq(s.doc([p("甲"), p("丙")])))
  later.plugin.attach(null)
  // An editor that was given another document gets the one of the CRDT.
  const other = open(undefined, s.doc([p("别的")]))
  assert.ok(other.blocked && other.typing)
  assert.ok(other.state.doc.eq(s.doc([p("甲"), p("丙")])))
})

test("after a step that could not be written the CRDT has the document again", t => {
  const doc = new LoroDoc(1), plugin = loroSyncPlugin(doc)
  const st = new EditorState(s, s.doc([p("甲"), p("乙")]), () => 0)
  plugin.init(st)
  const type = (state, text) => {
    const tr = state.tr({origin: "typing", time: 1}).insertText(text, 1, 1)
    return [tr, state.next(tr)]
  }
  const [one, a] = type(st, "春"), [two, b] = type(a, "江")
  const broken = t.mock.method(LoroText.prototype, "insert", () => { throw new RangeError("offset") }, {times: 1})
  assert.throws(() => plugin.applied(one, a), /offset/)
  assert.equal(broken.mock.callCount() > 0, true)
  assert.ok(holds(doc, one.doc, s))
  // Not even the whole document can be written: the next edit does it.
  const full = t.mock.method(LoroList.prototype, "insertMap", () => { throw new RangeError("full") })
  const text = t.mock.method(LoroText.prototype, "insert", () => { throw new RangeError("offset") })
  assert.throws(() => plugin.applied(two, b), /full/)
  full.mock.restore()
  text.mock.restore()
  const [three, c] = type(b, "花")
  plugin.applied(three, c)
  assert.ok(holds(doc, three.doc, s))
})

test("SIGKILL while saving keeps every reported save and an intact library", async t => {
  const dir = mkdtempSync(join(tmpdir(), "loro-kill-"))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const path = join(dir, "w.sqlite")
  for (let round = 0; round < 3; round++) {
    const child = spawn(process.execPath, ["--no-warnings", new URL("./save-loop.mjs", import.meta.url).pathname, path], {stdio: ["ignore", "pipe", "inherit"]})
    let out = ""
    child.stdout.on("data", chunk => {
      out += chunk
      if (out.split("\n").length > 20 + round * 17) child.kill("SIGKILL")
    })
    const [, signal] = await once(child, "close")
    assert.equal(signal, "SIGKILL")
    const last = Number(out.trimEnd().split("\n").at(out.endsWith("\n") ? -1 : -2))
    const store = new LoroStore(path)
    try {
      const doc = store.open("1").doc
      // The kill can land after a commit that was not reported yet, never before one that was.
      assert.ok(doc.getMap("m").get("n") >= last)
      assert.equal(store.list().length, 1)
    } finally { store.close() }
  }
})

test("a save on another thread advances only once written, and save() overtakes it either way", async t => {
  const dir = mkdtempSync(join(tmpdir(), "loro-back-"))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const store = new LoroStore(join(dir, "w.sqlite")), other = new LoroStore(join(dir, "w.sqlite"), 3, false)
  t.after(() => { store.close(); other.close() })
  const body = {title: "题", body: "文", tags: []}
  const draft = store.create("1", "doc", new LoroDoc(1), body), map = draft.doc.getMap("m")
  const stored = () => store.open("1").doc.getMap("m").get("n")

  map.set("n", 1)
  const late = Promise.withResolvers()
  let saving = draft.saveIn(() => late.promise, body)
  assert.equal(draft.revision, 1)
  await assert.rejects(draft.saveIn(() => late.promise, body), /in progress/)
  map.set("n", 2) // an edit made while the first is being written
  assert.equal(stored(), undefined)
  assert.equal(draft.save(body), 2) // nothing was written yet: save() carries everything
  assert.equal(stored(), 2)
  late.resolve()
  assert.equal(await saving, false)

  map.set("n", 3)
  let sent
  const answer = Promise.withResolvers()
  saving = draft.saveIn(c => { sent = c; other.commit(c); return answer.promise }, body)
  map.set("n", 4)
  assert.equal(draft.save(body), 4) // revision 3 is on the disk, 4 is the rest
  assert.equal(stored(), 4)
  answer.resolve()
  assert.equal(await saving, false)
  assert.throws(() => other.commit(sent), /Stale/)

  map.set("n", 5)
  await assert.rejects(draft.saveIn(() => Promise.reject(new Error("disk full")), body), /disk full/)
  assert.equal(draft.revision, 4)
  assert.equal(await draft.saveIn(async c => other.commit(c), body), true)
  assert.equal(draft.revision, 5)
  map.set("n", 6)
  assert.equal(await draft.saveIn(async c => other.commit(c), body), true) // compacts at an interval of 3
  assert.equal(stored(), 6)
})

test("a snapshot that cannot be written neither fails the save nor blocks the next ones, and is tried again", async t => {
  const dir = mkdtempSync(join(tmpdir(), "loro-full-"))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  t.mock.method(console, "error", () => {})
  const store = new LoroStore(join(dir, "w.sqlite"), 3), other = new LoroStore(join(dir, "w.sqlite"), 3, false)
  t.after(() => { store.close(); other.close() })
  const body = {title: "题", body: "文", tags: []}
  const full = on => store.db.unsafe.execute(on
    ? "CREATE TRIGGER full BEFORE INSERT ON doc_blobs BEGIN SELECT RAISE(ABORT,'disk full'); END" : "DROP TRIGGER full")
  const compacted = id => store.db.unsafe.query("SELECT version FROM doc_blobs WHERE doc_id=?", [id])[0].version
  for (const [id, save] of [
    ["thread", draft => draft.saveIn(async c => other.commit(c), body)],
    ["here", async draft => draft.save(body)],
  ]) {
    const draft = store.create(id, "doc", new LoroDoc(1), body), map = draft.doc.getMap("m")
    const put = async n => { map.set("n", n); await save(draft) }
    await put(2)
    full(true)
    await put(3) // due for a snapshot
    assert.equal(draft.revision, 3, id)
    assert.equal(compacted(id), 1)
    map.set("n", 4)
    assert.equal(draft.save(body), 4)
    assert.equal(store.open(id).doc.getMap("m").get("n"), 4)
    full(false)
    await put(5)
    await put(6)
    assert.equal(compacted(id), 6)
    assert.deepEqual(store.versions(id).map(v => v.seq), [1, 2, 3, 4, 5, 6])
    assert.equal(store.search("文").length > 0, true)
    assert.throws(() => other.commit({id, seq: 6, update: new Uint8Array(), at: 0, frontiers: new Uint8Array(), previous: null, data: body}), /Stale/)
  }
  assert.equal(console.error.mock.callCount() > 0, true)
})

test("a snapshot is not missed when only revisions before a deletion fall on its number", t => {
  const store = new LoroStore(":memory:", 8)
  t.after(() => store.close())
  const body = {title: "题", body: "文", tags: []}
  const draft = store.create("d", "doc", new LoroDoc(1), body), map = draft.doc.getMap("m")
  while (draft.revision < 41) {
    map.set("n", draft.revision)
    draft.checkpoint()
    map.set("n", -draft.revision)
    draft.save(body)
  }
  assert.equal(store.db.unsafe.query("SELECT version FROM doc_blobs")[0].version, 41)
})

test("while no snapshot can be written, few saves make one", t => {
  const log = t.mock.method(console, "error", () => {})
  const store = new LoroStore(":memory:")
  t.after(() => store.close())
  const body = {title: "题", body: "文", tags: []}
  const draft = store.create("d", "doc", new LoroDoc(1), body), map = draft.doc.getMap("m")
  const save = () => { map.set("n", draft.revision); draft.save(body) }
  const last = () => store.db.unsafe.query("SELECT version FROM doc_blobs")[0].version
  while (draft.revision < 63) save()
  store.db.unsafe.execute("CREATE TRIGGER full BEFORE INSERT ON doc_blobs BEGIN SELECT RAISE(ABORT,'disk full'); END")
  while (draft.revision < 127) save()
  assert.equal(log.mock.callCount(), 4)
  store.db.unsafe.execute("DROP TRIGGER full")
  save()
  assert.equal(last(), 128)
})

test("concurrent deletes that empty a list still open", () => {
  const list = items => s.node("bullet_list", {}, items.map(t => s.node("list_item", {}, [p(t)])))
  const a = new LoroDoc(1), b = new LoroDoc(2)
  writeEditor(a, s.doc([p("题"), list(["甲", "乙"])]), s)
  const clock = a.version()
  b.import(a.export({mode: "snapshot"}))
  writeEditor(a, s.doc([p("题"), list(["乙"])]), s)
  writeEditor(b, s.doc([p("题"), list(["甲"])]), s)
  const from = b.export({mode: "update", from: clock})
  b.import(a.export({mode: "update", from: clock}))
  a.import(from)
  for (const doc of [a, b]) assert.ok(readEditor(doc, s).eq(s.doc([p("题")])))
})

test("a remote change around an unchanged block leaves it alone", async () => {
  const { remote } = await import("../../src/editor/remote.ts")
  const doc = s.doc(["甲", "乙", "丙", "丁", "戊"].map(p))
  const start = new EditorState(s, doc, () => 0)
  const state = start.next(start.tr({origin: "command", time: 0}).setSelection({type: "text", anchor: 8, head: 8}))
  const next = s.doc(["乙", "丙", "丁改", "戊", "己"].map(p))
  const tr = remote(state, next, 1)
  assert.equal(tr.mapping.result(8, 1).deleted, false)
  assert.equal(tr.doc.resolve(tr.selection.anchor).parent.textContent ?? tr.doc.resolve(tr.selection.anchor).parent.child(0).text, "丙")
})

test("search folds the case of letters beyond ASCII, and a row an older writer rewrote is replaced", t => {
  const dir = mkdtempSync(join(tmpdir(), "loro-"))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const path = join(dir, "library.sqlite"), store = new LoroStore(path)
  t.after(() => store.close())
  const doc = new LoroDoc(1)
  writeEditor(doc, s.doc([p("Ünal")]), s)
  const draft = store.create("1", "doc", doc, {title: "Ég", body: "Ünal", tags: []})
  for (const query of ["ü", "ég", "ÜN"]) assert.equal(store.search(query).length, 1, query)
  const older = new DatabaseSync(path)
  t.after(() => older.close())
  older.exec("DELETE FROM fts WHERE doc_id='1'")
  older.exec("INSERT INTO fts(rowid,doc_id,title,body) VALUES(77,'1','旧','旧')")
  draft.save({title: "新", body: "新", tags: []})
  const rows = () => older.prepare("SELECT rowid,doc_id,title FROM fts").all().map(r => [r.doc_id, r.title])
  assert.deepEqual(rows(), [["1", "新"]])
  draft.save({title: "再", body: "再", tags: []})
  assert.deepEqual(rows(), [["1", "再"]])
  assert.equal(older.prepare("SELECT fts_row=(SELECT rowid FROM fts) AS same FROM docs").get().same, 1)
})

// An empty list skipped on read still takes a slot in Loro, so later blocks cannot be written by their index in the document.
for (const [where, wrap] of [["at the top", blocks => blocks],
  ["inside a list item", blocks => [s.node("bullet_list", {}, [s.node("list_item", {}, blocks)])]]]) {
  test(`after a list was emptied by two peers, later edits reach the block they were made in (${where})`, () => {
    const list = items => s.node("bullet_list", {}, items.map(t => s.node("list_item", {}, [p(t)])))
    const of = blocks => s.doc(wrap(blocks))
    const a = new LoroDoc(1), b = new LoroDoc(2)
    const sync = () => {
      const fromA = a.export({mode: "update", from: b.version()}), fromB = b.export({mode: "update", from: a.version()})
      b.import(fromA)
      a.import(fromB)
    }
    const same = blocks => {
      for (const doc of [a, b]) {
        assert.deepEqual(readEditor(doc, s).toJSON(), of(blocks).toJSON())
        assert.ok(holds(doc, of(blocks), s))
      }
    }
    writeEditor(a, of([p("题"), list(["甲", "乙"]), p("尾"), p("末")]), s)
    sync()
    writeEditor(a, of([p("题"), list(["乙"]), p("尾"), p("末")]), s)
    writeEditor(b, of([p("题"), list(["甲"]), p("尾"), p("末")]), s)
    sync()
    same([p("题"), p("尾"), p("末")])

    // Write through the plugin, as the UI does: typing takes the text-only shortcut, adding and removing blocks takes the whole-document comparison.
    const peers = [a, b].map(doc => {
      let state = new EditorState(s, readEditor(doc, s), () => 0)
      const plugin = loroSyncPlugin(doc)
      plugin.init(state)
      return change => {
        state = new EditorState(s, readEditor(doc, s), () => 0)
        const tr = change(state.tr({origin: "typing", time: 0}), text => {
          let end = -1
          state.doc.nodesBetween(0, state.doc.contentSize, (n, pos) => {
            if (n.text === text) end = pos + n.text.length
            return true
          })
          assert.ok(end > 0, text)
          return end
        })
        plugin.applied(tr)
      }
    })
    const [inA, inB] = peers
    const type = (text, after) => (tr, end) => tr.insertText(text, end(after), end(after))
    const add = (text, after) => (tr, end) => tr.replace(end(after) + 1, end(after) + 1, {content: [p(text).toJSON()], openStart: 0, openEnd: 0})
    const drop = text => (tr, end) => tr.delete(end(text) - text.length - 1, end(text) + 1)
    for (const [first, second] of [[inA, inB], [inB, inA]]) {
      const n = first === inA ? "甲" : "乙"
      first(type(n, "末"))
      second(type(n, "尾"))
      sync()
      same([p("题"), p("尾" + n), p("末" + n)])
      first(add("新", "尾" + n))
      second(type("续", "末" + n))
      sync()
      same([p("题"), p("尾" + n), p("新"), p("末" + n + "续")])
      first(drop("尾" + n))
      second(type("增", "新"))
      sync()
      same([p("题"), p("新增"), p("末" + n + "续")])
      // Back to the start; let the other peer act first.
      first((tr, end) => tr.replace(end("新增") - 3, end("末" + n + "续") + 1,
        {content: [p("尾").toJSON(), p("末").toJSON()], openStart: 0, openEnd: 0}))
      sync()
      same([p("题"), p("尾"), p("末")])
    }
  })
}

test("when the save thread stops, the next save starts another and no edit is missing, committed or not", async t => {
  const threads = []
  globalThis.StandInWorker = class {
    sent = []
    on_ = {}
    constructor() { threads.push(this) }
    on(event, listener) { this.on_[event] = listener }
    unref() {}
    terminate() {}
    postMessage(commit) { this.sent.push(commit) }
  }
  const { backgroundWriter } = await import("../../src/store/background.ts")
  const dir = mkdtempSync(join(tmpdir(), "loro-"))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  for (const committed of [false, true]) {
    const path = join(dir, committed + ".sqlite"), store = new LoroStore(path), other = new LoroStore(path)
    t.after(() => { store.close(); other.close() })
    const doc = new LoroDoc(1), data = {title: "稿", body: "", tags: []}
    const draft = store.create("1", "doc", doc, data)
    threads.length = 0
    const {write} = backgroundWriter(path)
    const type = text => {
      doc.getText("body").insert(doc.getText("body").length, text)
      return draft.saveIn(write, data)
    }
    const first = type("一"), [dead] = threads
    if (committed) other.commit(dead.sent[0])
    dead.on_.error(new Error("thread died"))
    if (committed) assert.equal(await first, true)
    else await assert.rejects(first, /thread died/)
    const second = type("二")
    assert.equal(threads.length, 2)
    // A late exit notice of the old thread does not count against the new one.
    dead.on_.exit(1)
    other.commit(threads[1].sent[0])
    threads[1].on_.message(null)
    assert.equal(await second, true)
    assert.deepEqual(threads.map(w => w.sent.length), [1, 1])
    assert.deepEqual(store.versions("1").map(v => v.seq), committed ? [1, 2, 3] : [1, 2])
    assert.equal(other.open("1").doc.getText("body").toString(), "一二")
  }
})

test("one edit of two blocks, attributes and text, is one commit, and a peer never reads half of it", () => {
  const h = (level, text) => s.node("heading", {level}, [s.text(text)])
  const a = new LoroDoc(1), b = new LoroDoc(2)
  const before = s.doc([h(2, "甲"), h(2, "乙")]), after = s.doc([h(1, "甲改"), h(3, "乙改")])
  writeEditor(a, before, s)
  b.import(a.export({mode: "snapshot"}))
  const seen = []
  a.subscribe(change => {
    b.import(a.export({mode: "update", from: b.version()}))
    seen.push([change, readEditor(b, s).eq(after)])
  })
  writeEditor(a, after, s)
  assert.deepEqual(seen, [["local", true]])
})

test("loroSyncPlugin resets pending and detaches cleanly when pull() throws, and LoroStore opens in WAL mode", t => {
  const dir = mkdtempSync(join(tmpdir(), "loro-wal-"))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const dbPath = join(dir, "wal.sqlite")
  const store = new LoroStore(dbPath)
  t.after(() => store.close())
  const mode = String(store.db.unsafe.query("PRAGMA journal_mode")[0].journal_mode).toLowerCase()
  assert.equal(mode, "wal")

  const doc = new LoroDoc(1)
  writeEditor(doc, s.doc([p("甲")]), s)
  const plugin = loroSyncPlugin(doc, () => 1)
  const st = new EditorState(s, s.doc([p("乙")]), () => 0)
  plugin.init(st)
  assert.throws(() => plugin.attach({state: st, dispatch: () => false}), /Remote transaction rejected/)
  // pending must be reset to false and listener detached after initial pull() threw
  assert.equal(plugin.filterTransaction({steps: [1], meta: {origin: "typing"}}), true)
  writeEditor(doc, s.doc([p("丙")]), s) // must not re-invoke rejected view after failed attach()
})
