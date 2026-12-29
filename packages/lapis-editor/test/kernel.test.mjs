import { test } from "node:test"
import assert from "node:assert/strict"
import { schema } from "../src/core/model.ts"
import { EditorSession } from "../src/core/session.ts"
import { commands as c } from "../src/core/commands.ts"

// The platform-independent kernel suite: Web and native views share it.
class Headless extends EditorSession {
  constructor(options) {
    super(options)
    this.init()
  }
  changed() {}
  finishComposition() { return true }
  focus() {}
  hasFocus() { return false }
  coordsAtPos() { return { left: 0, right: 0, top: 0, bottom: 0 } }
  posAtCoords() { return null }
  scrollIntoView() {}
  refresh() {}
}
const s = schema({
  nodes: [
    { name: "doc", content: "block+" },
    { name: "paragraph", group: "block", content: "inline*" },
    {
      name: "heading",
      group: "block",
      content: "inline*",
      attrs: { level: { kind: "number", default: 1, values: [1, 2] } },
    },
    { name: "blockquote", group: "block", content: "block+" },
    { name: "bullet_list", group: "block", content: "list_item+" },
    { name: "list_item", content: "paragraph block*" },
    { name: "horizontal_rule", group: "block", atom: true },
    { name: "text", group: "inline" },
  ],
  marks: [{ name: "strong" }, { name: "link", attrs: { href: { kind: "string" } } }],
})
const p = text => s.node("paragraph", {}, text ? [s.text(text)] : [])
const view = (options = {}) =>
  new Headless({ schema: s, doc: s.doc([p("ab"), p("尾")]), now: () => 0, ...options })
const meta = { origin: "typing", time: 0 }
const sel = (anchor, head = anchor) => ({ type: "text", anchor, head })
const bold = s.mark("strong")

test("canonical JSON, positions, pruning, open slices, strict paths", () => {
  const doc = s.doc([s.node("heading"), p("ab")])
  assert.deepEqual(doc.toJSON().content[0], { type: "heading", attrs: { level: 1 } })
  assert(s.parse(doc.toJSON()).eq(doc))
  assert.equal(doc.resolve(4).parent, doc.child(1))
  assert.equal(doc.resolve(4).before(1), 2)
  assert.equal(doc.slice(1, 4).openEnd, 1)
  const visits = []
  doc.nodesBetween(0, 6, n => {
    visits.push(n.type)
    return false
  })
  assert.deepEqual(visits, ["heading", "paragraph"])
  for (const bad of [
    { type: "heading", attrs: { level: 3 } },
    { type: "heading", attrs: { extra: true } },
    { type: "text", text: "" },
    { type: "text", text: "a", marks: [bold, bold] },
    { type: "unknown" },
    { type: "paragraph", content: [p().toJSON()] },
  ])
    assert.throws(() => s.parse({ type: "doc", content: [bad] }), /content\[0\]/)
  assert.throws(() => s.mark("link"))
  assert.throws(() => s.parse({ type: "doc", content: [] }))
  assert.throws(() => doc.resolve(1.5))
})
test("builder snapshots, mapping, partial failure, stale and readonly", () => {
  const v = view(),
    initial = v.state,
    tr = initial.tr(meta).insertText("水")
  const map = tr.mapping
  assert.equal(map.map(1, -1), 1)
  assert.equal(map.map(1, 1), 2)
  assert.deepEqual(map.mapSelection(sel(3, 1)), sel(4, 2))
  tr.delete(2, 4)
  assert.equal(map.map(3, 1), 4)
  assert(tr.mapping.deleted(2, 1))
  assert(v.dispatch(tr))
  assert.equal(initial.doc.child(1), v.state.doc.child(1))
  assert(!v.dispatch(initial.tr(meta)))
  assert.throws(() => tr.insertText("x"))
  const bad = v.state.tr(meta).insertText("z")
  assert.throws(() => bad.setSelection(sel(0)))
  // tryDispatch: a builder poisoned by a failed step is refused atomically.
  const current = v.state
  assert(!v.dispatch(bad))
  assert.equal(v.state, current)
  const locked = view({ readOnly: true })
  assert(!locked.dispatch(locked.state.tr(meta).insertText("!")))
  assert(locked.run(c.selectAll))
})
test("filters, queued commands, sealed replay including structural steps", () => {
  const seen = []
  let v
  const plugin = {
    key: "p",
    filterTransaction: ch => ch.meta.time !== 123,
    applied(ch, state) {
      const replay = ch.before.tr(ch.meta)
      for (const step of ch.steps) {
        replay.step(step)
        seen.push(step.type)
      }
      assert(replay.doc.eq(state.doc))
      if (state.revision === 1) v.run(c.setNodeAttr(0, "level", 2))
    },
  }
  v = view({ plugins: [plugin] })
  assert(!v.dispatch(v.state.tr({ ...meta, time: 123 }).insertText("!")))
  assert(c.setBlockType("heading")(v.state))
  assert.equal(v.state.revision, 0)
  assert(v.run(c.setBlockType("heading")))
  assert.equal(v.state.revision, 2)
  assert.equal(v.state.doc.child(0).attrs.level, 2)
  assert(v.dispatch(v.state.tr(meta).addMark(1, 3, bold).removeMark(1, 2, bold).insertText("z")))
  assert.deepEqual(seen, ["replaceAround", "attr", "addMark", "removeMark", "replace"])
  assert.throws(() => view({ plugins: [plugin, plugin] }))
})
test("structural commands, node selection and list nesting", () => {
  const v = view()
  assert(v.run(c.wrapIn("blockquote")))
  assert(v.run(c.lift))
  assert(v.run(c.wrapInList("bullet_list")))
  assert(v.run(c.splitListItem("list_item")))
  assert(v.run(c.sinkListItem("list_item")))
  assert(v.run(c.liftListItem("list_item")))
  assert(v.run(c.insertNode(s.node("horizontal_rule"))))
  assert(v.run(c.undo))
  assert(v.run(c.redo))
})
test("typing windows, explicit boundaries and remote mapping", () => {
  const v = view()
  for (const time of [0, 499, 999]) assert(v.dispatch(v.state.tr({ ...meta, time }).insertText("字")))
  assert.equal(v.state.undoDepth, 2)
  assert(v.dispatch(v.state.tr({ origin: "remote", time: 1000 }).insertText("远", 1)))
  assert(v.run(c.undo))
  assert.equal(v.state.doc.child(0).child(0).text, "远字字ab")
  assert(v.run(c.redo))
  assert(v.dispatch(v.state.tr({ ...meta, time: 1001, closeHistory: true }).insertText("x")))
  assert.equal(v.state.undoDepth, 3)
})
test("cluster deletion across marks and reversed replacement", () => {
  const v = view({ doc: s.doc([s.node("paragraph", {}, [s.text("👩", [bold]), s.text("‍👧é")]), p("尾")]) })
  assert(v.run(c.deleteForward))
  assert.equal(v.state.doc.child(0).child(0).text, "é")
  assert(v.dispatch(v.state.tr(meta).setSelection(sel(6, 1)).insertText("水")))
  assert.equal(v.state.doc.childCount, 1)
  assert.equal(v.state.doc.child(0).child(0).text, "水")
})
test("stored marks survive history bookmarks, including an explicit empty set", () => {
  for (const marks of [[bold], []]) {
    const v = view()
    assert(v.dispatch(v.state.tr(meta).setStoredMarks(marks)))
    assert(v.dispatch(v.state.tr(meta).insertText("字")))
    assert(v.run(c.undo))
    assert.deepEqual(v.state.storedMarks, marks)
    assert(v.run(c.redo))
    assert.equal(v.state.storedMarks, null)
  }
})
test("ordered filters, read-only stored marks, rejected reentry and identity", () => {
  const order = []
  let v
  v = view({
    plugins: ["one", "two", "three"].map(key => ({
      key,
      init: () => order.push("init " + key),
      filterTransaction(change) {
        assert(Object.isFrozen(change.steps))
        assert(!v.dispatch(change.before.tr(meta)))
        order.push(key)
        return key !== "two"
      },
      applied: () => assert.fail("vetoed"),
      destroy: () => order.push("destroy " + key),
    })),
  })
  const before = v.state
  assert(!v.run(c.selectAll))
  assert.equal(v.state, before)
  assert(!v.dispatch(view().state.tr(meta)))
  v.destroy()
  v.destroy()
  assert.deepEqual(order, [
    "init one",
    "init two",
    "init three",
    "one",
    "two",
    "destroy one",
    "destroy two",
    "destroy three",
  ])
  const locked = view({ readOnly: true })
  assert(!locked.run(c.toggleMark(bold)))
  assert.equal(locked.state.revision, 0)
})
test("strict slices, unsupported steps and illegal ranges abort atomically", () => {
  const v = view()
  const empty = { content: [], openStart: 0, openEnd: 0 }
  const state = v.state
  for (const [name, wrong, message] of [
    ["replace", tr => tr.replace(0, 1, empty)],
    ["open slice", tr => tr.replace(0, 0, { ...empty, openEnd: 1 })],
    ["step", tr => tr.step({ type: "unsupported", from: 1, to: 2 }), /Unsupported/],
    ["mark range", tr => tr.addMark(1, 99, bold)],
    ["unknown mark", tr => tr.addMark(1, 2, { type: "unknown" })],
    ["remove range", tr => tr.removeMark(1, 99, bold)],
    ["text position", tr => tr.insertText("B", 999)],
    ["slice of an unknown node", tr => tr.replaceSelection({ content: [{ type: "unknown" }], openStart: 0, openEnd: 0 })],
    ["selection", tr => tr.setSelection({ type: "node", anchor: 1 })],
    ["attribute", tr => tr.step({ type: "attr", pos: 0, name: "unknown", value: true })],
  ]) {
    // The first half is fine. Whoever catches the error cannot commit it alone, nor go on.
    const tr = state.tr(meta).insertText("A")
    assert.throws(() => wrong(tr), message, name)
    assert.equal(v.dispatch(tr), false, name)
    assert.throws(() => tr.insertText("C"), name)
    assert.equal(v.state, state, name)
  }
})

test("history bookmarks survive navigation and repeated reverse cross-block formatting", () => {
  const v = view()
  assert(v.dispatch(v.state.tr(meta).insertText("字")))
  assert(v.dispatch(v.state.tr(meta).setSelection(sel(7, 1))))
  assert(v.run(c.undo))
  assert(v.run(c.redo))
  assert.deepEqual(v.state.selection, sel(2))
  assert(v.dispatch(v.state.tr(meta).setSelection(sel(7, 1))))
  assert(v.run(c.toggleMark(bold)))
  for (const command of [c.undo, c.redo, c.undo, c.redo]) {
    assert(v.run(command))
    assert.deepEqual(v.state.selection, sel(7, 1))
  }
})

test("selection snaps off UTF-16 surrogate midpoints and erase deletes the full grapheme cluster", () => {
  const emojiView = view({ doc: s.doc([p("😀")]) })
  const tr = emojiView.state.tr(meta).setSelection(sel(2, 2))
  assert(emojiView.dispatch(tr))
  assert.deepEqual(emojiView.state.selection, sel(3, 3))
  assert(emojiView.run(c.backspace))
  assert.equal(emojiView.state.doc.child(0).textBetween(0, emojiView.state.doc.child(0).contentSize, "", () => ""), "")

  const rangeView = view({ doc: s.doc([p("😀")]) })
  assert(rangeView.dispatch(rangeView.state.tr(meta).setSelection(sel(1, 2))))
  assert.deepEqual(rangeView.state.selection, sel(1, 3))

  const combining = view({ doc: s.doc([p("e\u0301")]) })
  assert(combining.dispatch(combining.state.tr(meta).setSelection(sel(2, 2))))
  assert(combining.run(c.backspace))
  assert.equal(combining.state.doc.child(0).textBetween(0, combining.state.doc.child(0).contentSize, "", () => ""), "")
})

test("destroy isolates throwing plugins so every plugin cleanup runs before rethrowing", () => {
  const cleaned = []
  const single = view({
    plugins: [
      { key: "first", destroy() { cleaned.push("first"); throw new Error("boom-1") } },
      { key: "second", destroy() { cleaned.push("second") } },
    ],
  })
  assert.throws(() => single.destroy(), /boom-1/)
  assert.deepEqual(cleaned, ["first", "second"])

  const multi = view({
    plugins: [
      { key: "a", destroy() { throw new Error("err-a") } },
      { key: "b", destroy() { throw new Error("err-b") } },
      { key: "c", destroy() { cleaned.push("c") } },
    ],
  })
  assert.throws(() => multi.destroy(), err => err instanceof AggregateError && err.errors.length === 2)
  assert.deepEqual(cleaned, ["first", "second", "c"])
})

test("collaborative rebase preserves multi-step remote edits across insertions and replacements", () => {
  // 1) Local inserts "XY" at pos 2 ("aXYb"); remote inserts "R" inside "XY" AND "PRE" at pos 1 in one transaction.
  const v = view()
  assert(v.dispatch(v.state.tr({ ...meta, time: 0 }).insertText("XY", 2)))
  assert.equal(v.state.doc.child(0).child(0).text, "aXYb")
  assert(
    v.dispatch(
      v.state
        .tr({ origin: "remote", time: 100 })
        .insertText("R", 3)
        .insertText("PRE", 1),
    ),
  )
  assert.equal(v.state.doc.child(0).child(0).text, "PREaXRYb")
  assert(v.run(c.undo))
  assert.equal(v.state.doc.child(0).child(0).text, "PREaRb")
  assert(v.run(c.redo))
  assert.equal(v.state.doc.child(0).child(0).text, "PREaXRYb")

  // 2) Non-empty local replacement ("ab" -> "earth") followed by remote insertion inside "earth" + prefix shift.
  const v2 = view()
  assert(v2.dispatch(v2.state.tr({ ...meta, time: 0 }).setSelection(sel(1, 3)).insertText("earth")))
  assert.equal(v2.state.doc.child(0).child(0).text, "earth")
  assert(
    v2.dispatch(
      v2.state
        .tr({ origin: "remote", time: 100 })
        .insertText("!", 3)
        .insertText("yo ", 1),
    ),
  )
  assert.equal(v2.state.doc.child(0).child(0).text, "yo ea!rth")
  assert(v2.run(c.undo))
  assert.equal(v2.state.doc.child(0).child(0).text, "yo ab!")
  assert(v2.run(c.redo))
  assert.equal(v2.state.doc.child(0).child(0).text, "yo ea!rth")

  // 3) Empty-gap replaceAround keeps right-associated position inside the wrapper.
  const v3 = view({ doc: s.doc([p("")]) })
  const wrap = v3.state.tr(meta).step({
    type: "replaceAround",
    from: 0,
    to: 2,
    gapFrom: 1,
    gapTo: 1,
    insert: 2,
    slice: { content: [{ type: "blockquote", content: [{ type: "paragraph", content: [] }] }], openStart: 0, openEnd: 0 },
    structure: true,
  })
  assert.equal(wrap.mapping.map(1, 1), 2)
})
