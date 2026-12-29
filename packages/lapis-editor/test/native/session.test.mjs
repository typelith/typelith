import { test } from "node:test"
import assert from "node:assert/strict"
import { EditorSession } from "../../src/core/session.ts"
import { commands } from "../../src/core/commands.ts"
import { schema } from "../../src/core/model.ts"
import { cursor } from "../../src/core/transform.ts"
import { encode, intent } from "../../src/core/input.ts"
import { Pastes } from "../../src/core/paste.ts"

const s = schema({
  nodes: [
    { name: "doc", content: "block+" },
    { name: "paragraph", content: "inline*", group: "block" },
    { name: "code_block", content: "text*", group: "block", code: true, marks: [] },
    { name: "text", group: "inline" },
    { name: "hard_break", group: "inline", atom: true },
  ],
  marks: [{ name: "strong" }, { name: "code", code: true }],
})
const p = (text = "", type = "paragraph") => s.node(type, {}, text ? [s.text(text)] : [])
class UnitSession extends EditorSession {
  changes = []
  pastes = new Pastes(this)
  changed(change) {
    this.changes.push(change)
  }
  finishComposition() {
    return !this.composing
  }
  value() {
    return this.state.doc.textBetween(0, this.state.doc.contentSize, "|", () => "\n")
  }
  press(key, modifiers = []) {
    return this.handle({ type: "key", key, code: key, modifiers })
  }
  typeText(text, committedIME = false) {
    const { anchor, head } = this.state.selection
    return this.handle({
      type: "text",
      from: Math.min(anchor, head),
      to: Math.max(anchor, head),
      text,
      committedIME,
    })
  }
}
function create(options = {}) {
  const v = new UnitSession({ schema: s, doc: s.doc([p()]), now: () => 1, ...options })
  v.init()
  return v
}
test("read-only permits selection and structured copy only", () => {
  const v = create({ doc: s.doc([p("甲"), p("乙")]), readOnly: true })
  assert.ok(v.select(cursor(5, 1)))
  let data
  assert.ok(v.handle({ type: "copy", write: x => (data = x) }))
  assert.equal(data.text, "甲\n\n乙")
  assert.equal(data.slice.openStart, 1)
  assert.equal(v.typeText("字"), false)
  assert.equal(v.press("b", ["Mod"]), false)
  assert.equal(v.state.revision, 1)
  assert.ok(intent(create(), { kind: "paste", items: encode(data) }))
})
test("pair wrapping keeps reverse direction, skip, deletion, exceptions", () => {
  const v = create({ doc: s.doc([p("ab")]), selection: cursor(3, 1) })
  assert.ok(v.typeText("「"))
  assert.equal(v.value(), "「ab」")
  assert.deepEqual(v.state.selection, cursor(4, 2))
  assert.ok(v.run(commands.undo))
  assert.equal(v.value(), "ab")
  const empty = create()
  assert.ok(empty.typeText("“"))
  assert.deepEqual(empty.state.selection, cursor(2))
  assert.ok(empty.typeText("”"))
  assert.equal(empty.value(), "“”")
  assert.ok(empty.select(cursor(2)))
  assert.ok(empty.press("Backspace"))
  assert.equal(empty.value(), "")
  const code = create({ doc: s.doc([p("", "code_block")]) })
  assert.ok(code.typeText("「"))
  assert.equal(code.value(), "「")
  assert.ok(code.handle({ type: "paste", at: 2, data: { text: "x\r\ny", files: [] } }))
  assert.equal(code.value(), "「x\ny")
})
test("cross block CRLF paste, undo and exact private transfer validation", () => {
  const v = create({ doc: s.doc([p("ab"), p("cd")]), selection: cursor(6, 2) })
  assert.ok(
    intent(v, {
      kind: "paste",
      items: [
        { mime: "application/x-lapis-slice+json", data: '{"schemaVersion":2}' },
        { mime: "text/html", data: "<script>bad</script>" },
        { mime: "text/plain", data: "水\r\n火" },
      ],
    }),
  )
  assert.equal(v.value(), "a水|火d")
  assert.deepEqual(v.state.selection, cursor(6))
  assert.ok(v.run(commands.undo))
  assert.equal(v.value(), "ab|cd")
  assert.deepEqual(v.state.selection, cursor(6, 2))
})
test("veto, stale identity, failure, immutable changes and queued follow-up", () => {
  const events = []
  const v = create({
    plugins: [
      {
        key: "a",
        init() {
          events.push("init")
        },
        filterTransaction(c) {
          events.push("filter")
          return c.meta.origin !== "proposal"
        },
        applied(c) {
          events.push("applied")
          if (c.before.revision === 0) v.run(commands.selectAll)
        },
        destroy() {
          events.push("destroy")
        },
      },
    ],
  })
  const stale = v.state.tr({ origin: "typing", time: 2 }).insertText("s")
  const failed = v.state.tr({ origin: "typing", time: 2 }).insertText("x")
  assert.throws(() => failed.delete(9, 10))
  assert.equal(v.dispatch(failed), false)
  assert.equal(v.dispatch(v.state.tr({ origin: "proposal", time: 1 }).insertText("x")), false)
  assert.ok(v.typeText("好"))
  assert.equal(v.dispatch(stale), false)
  assert.equal(v.value(), "好")
  assert.deepEqual(v.state.selection, { type: "all" })
  assert.throws(() => v.changes[0].steps[0].slice.content.push({ type: "paragraph" }))
  v.destroy()
  v.destroy()
  assert.deepEqual(events, ["init", "filter", "filter", "applied", "filter", "applied", "destroy"])
  assert.throws(() => create({ plugins: [{ key: "a" }, { key: "a" }] }))
})
test("composition freeze, stored marks and explicit history boundary", () => {
  const v = create()
  assert.ok(v.press("b", ["Mod"]))
  assert.deepEqual(v.state.storedMarks, [{ type: "strong" }])
  v.composition(true)
  assert.equal(v.typeText("ni"), false)
  assert.equal(v.changes.length, 1)
  v.composition(false)
  assert.ok(v.typeText("你", true))
  assert.deepEqual(v.state.doc.child(0).child(0).marks, [{ type: "strong" }])
  assert.equal(v.state.storedMarks, null)
  assert.ok(v.typeText("a"))
  assert.ok(v.dispatch(v.state.tr({ origin: "typing", time: 1, closeHistory: true })))
  assert.ok(v.typeText("b"))
  assert.equal(v.state.undoDepth, 3)
  assert.ok(v.run(commands.undo))
  assert.equal(v.value(), "你a")
})
test("reverse replacements move a cursor on the first replaced character", () => {
  const v = create({ doc: s.doc([p("ab ab")]) })
  const tr = v.state.tr({ origin: "command", time: 1 })
  assert.ok(v.dispatch(tr.insertText("河", 4, 6).insertText("河", 1, 3)))
  assert.equal(v.value(), "河 河")
  assert.deepEqual(v.state.selection, cursor(2))
  assert.ok(v.run(commands.undo))
  assert.equal(v.value(), "ab ab")
  assert.deepEqual(v.state.selection, cursor(1))
})
test("failed selection or stored marks cannot leak earlier steps", () => {
  for (const invalid of [
    tr => tr.setSelection(cursor(100)),
    tr => tr.setStoredMarks([{ type: "unknown" }]),
  ]) {
    const v = create()
    const tr = v.state.tr({ origin: "command", time: 1 }).insertText("x")
    assert.throws(() => invalid(tr))
    assert.equal(v.dispatch(tr), false)
    assert.equal(v.value(), "")
  }
})
test("composition uses the host replacement interval across equal text and shared emoji surrogates", async () => {
  const { Echo } = await import("../../src/core/echo.ts")
  for (const [original, to, text] of [
    ["人人", 0, "人"],
    ["😀河", 2, "😁"],
  ]) {
    const v = create({ doc: s.doc([p(original)]), selection: cursor(1 + to, 1) })
    v.setComposition = on => v.composition(on)
    const rendered = {
      value: original,
      peek() {
        return this.value
      },
    }
    v.docView = { leafAt: () => ({ text: rendered }), posAtPoint: () => 1, shows: () => true }
    const echo = new Echo()
    const batch = (end, insert, active) => ({
      mutations: [{ leaf: 1, from: 0, to: end, insert, composition: 1 }],
      rev: 1,
      composing: active ? { leaf: 1, from: 0, to: insert.length } : null,
      intents: [],
    })
    assert.ok(echo.receive(v, batch(to, "ren", true)))
    assert.equal(rendered.value, "ren" + original.slice(to))
    assert.equal(v.value(), original)
    assert.equal(v.state.revision, 0)
    assert.ok(echo.receive(v, batch(3, text, false)))
    assert.equal(v.value(), text + original.slice(to))
    assert.deepEqual(v.state.selection, cursor(1 + text.length))
    assert.equal(v.changes[0].steps[0].from, 1)
    assert.equal(v.changes[0].steps[0].to, 1 + to)
    assert.ok(v.run(commands.undo))
    assert.equal(v.value(), original)
  }
})
test("redo returns to the edited range after navigation and preserves an untouched reverse selection", () => {
  const v = create()
  assert.ok(v.typeText("abc"))
  assert.ok(v.select(cursor(3, 1)))
  assert.ok(v.run(commands.undo))
  assert.ok(v.run(commands.redo))
  assert.deepEqual(v.state.selection, cursor(4))
  assert.ok(v.select(cursor(3, 1)))
  assert.ok(v.run(commands.toggleMark(s.mark("strong"))))
  assert.ok(v.run(commands.undo))
  assert.deepEqual(v.state.selection, cursor(3, 1))
  assert.ok(v.run(commands.redo))
  assert.deepEqual(v.state.selection, cursor(3, 1))
})
test("nullable attributes survive native scalar validation", () => {
  const schema2 = schema({
    nodes: [
      { name: "doc", content: "image+" },
      { name: "image", attrs: { title: { kind: "string", default: null } } },
      { name: "text" },
    ],
    marks: [],
  })
  const node = schema2.node("image")
  assert.equal(node.attrs.title, null)
  assert.equal(schema2.fromJSON(node.toJSON()).attrs.title, null)
})

test("history bookmarks survive navigation and repeated reverse cross-block formatting", () => {
  const v = create({ doc: s.doc([p("ab"), p("cd")]) })
  assert.ok(v.typeText("字"))
  assert.ok(v.select(cursor(7, 1)))
  assert.ok(v.run(commands.undo))
  assert.ok(v.run(commands.redo))
  assert.deepEqual(v.state.selection, cursor(2, 2))
  assert.ok(v.select(cursor(7, 1)))
  assert.ok(v.run(commands.toggleMark(s.mark("strong"))))
  for (const command of [commands.undo, commands.redo, commands.undo, commands.redo]) {
    assert.ok(v.run(command))
    assert.deepEqual(v.state.selection, cursor(7, 1))
  }
})
