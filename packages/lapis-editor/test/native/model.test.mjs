import { test } from "node:test"
import assert from "node:assert/strict"
import { schema } from "../../src/core/model.ts"
import { commands } from "../../src/core/commands.ts"
import { EditorState } from "../../src/core/state.ts"
import { apply, cursor, invert, closed } from "../../src/core/transform.ts"

const s = schema({
  nodes: [
    { name: "doc", content: "block+" },
    { name: "paragraph", group: "block", content: "inline*" },
    { name: "blockquote", group: "block", content: "block+" },
    { name: "bullet_list", group: "block", content: "list_item+" },
    { name: "list_item", content: "paragraph block*" },
    { name: "code_block", group: "block", code: true, content: "text*", marks: [] },
    { name: "heading", group: "block", content: "inline*", attrs: { level: { kind: "number", default: 1 } } },
    { name: "horizontal_rule", group: "block", atom: true },
    { name: "text", group: "inline" },
    { name: "table", group: "block", content: "table_row+", isolating: true },
    { name: "table_row", content: "table_cell+" },
    { name: "table_cell", content: "inline*", isolating: true },
  ],
  marks: [{ name: "link", inclusive: false }, { name: "em" }, { name: "strong" }],
})
const p = t => s.node("paragraph", {}, t ? [s.text(t)] : [])
const lines = (...t) => s.doc(t.map(p))
const state = (doc, selection = cursor(1)) => new EditorState(s, doc, () => 1, selection)
function run(before, cmd) {
  assert.equal(cmd(before), true)
  let result
  assert.equal(
    cmd(before, tr => {
      let doc = tr.before.doc
      for (const step of tr.steps) {
        const next = apply(doc, step)
        assert.ok(apply(next, invert(doc, step)).eq(doc), JSON.stringify(step))
        doc = next
      }
      assert.ok(doc.eq(tr.doc))
      result = before.next(tr)
      return true
    }),
    true,
  )
  return result
}
test("schema rejects malformed trees and preserves canonical UTF-16 paths", () => {
  for (const input of [
    null,
    {},
    lines("河").content,
    { type: "doc", content: [] },
    { type: "doc", content: [{ type: "heading", attrs: { level: 9 } }] },
    { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "" }] }] },
  ])
    assert.throws(() => s.parse(input))
  const n = s.node("paragraph", {}, [
    s.text("a", [s.mark("strong"), s.mark("em")]),
    s.text("b", [s.mark("em"), s.mark("strong")]),
  ])
  assert.equal(n.childCount, 1)
  assert.deepEqual(
    n.child(0).marks.map(m => m.type),
    ["em", "strong"],
  )
  const doc = s.doc([n, p("👩‍💻")])
  assert.equal(doc.contentSize, 11)
  assert.equal(doc.resolve(8).index(0), 1)
  assert.throws(() => doc.resolve(12))
  assert.ok(s.parse(doc.toJSON()).eq(doc))
})
test("strict open boundaries, reverse replacement, identity and mapping", () => {
  const doc = lines("ab", "cd", "尾")
  const tr = state(doc, cursor(6, 2))
    .tr({ origin: "paste", time: 0 })
    .replaceSelection(lines("水", "火").slice(1, 5))
  assert.deepEqual(tr.selection, cursor(6))
  assert.ok(tr.doc.eq(lines("a水", "火d", "尾")))
  assert.equal(tr.doc.child(2), doc.child(2))
  assert.ok(apply(tr.doc, tr.inverses[0]).eq(doc))
  assert.throws(() => apply(doc, { ...tr.steps[0], structure: true }))
  const t = state(doc).tr({ origin: "typing", time: 1 }).insertText("人")
  assert.equal(t.mapping.map(1, -1), 1)
  assert.equal(t.mapping.map(1, 1), 2)
  assert.equal(t.mapping.deleted(1, 1), false)
})
test("every nonempty range round trips across nested and asymmetric open edges", () => {
  const doc = s.doc([p("abc"), s.node("blockquote", {}, [p("甲乙"), p("ab")]), p("尾")])
  for (let a = 0; a < doc.contentSize; a++)
    for (let b = a + 1; b <= doc.contentSize; b++)
      assert.ok(
        apply(doc, { type: "replace", from: a, to: b, slice: doc.slice(a, b), structure: false }).eq(doc),
        a + " " + b,
      )
})
test("mark, attr, wrap, lift, split and join invert", () => {
  let a = state(lines("ab"), cursor(3, 1))
  a = run(a, commands.toggleMark(s.mark("strong")))
  assert.deepEqual(a.selection, cursor(3, 1))
  a = run(a, commands.setBlockType("heading"))
  a = run(a, commands.setNodeAttr(0, "level", 4))
  a = run(a, commands.wrapIn("blockquote"))
  a = run(a, commands.lift)
  assert.equal(a.doc.child(0).attrs.level, 4)
  let b = run(state(lines("ab"), cursor(2)), commands.enter)
  assert.ok(b.doc.eq(lines("a", "b")))
  assert.ok(run(b, commands.backspace).doc.eq(lines("ab")))
  assert.ok(run(state(b.doc, cursor(2)), commands.deleteForward).doc.eq(lines("ab")))
})
test("list wrap, sink, lift, split, empty exit and code newline", () => {
  const list = run(state(lines("a", "b"), cursor(1, 5)), commands.wrapInList("bullet_list"))
  assert.equal(list.doc.child(0).childCount, 2)
  const deeper = run(state(list.doc, cursor(8)), commands.sinkListItem("list_item"))
  assert.ok(run(deeper, commands.liftListItem("list_item")).doc.eq(list.doc))
  const one = run(state(lines("")), commands.wrapInList("bullet_list"))
  assert.ok(run(one, commands.enter).doc.eq(lines("")))
  const split = run(state(list.doc, cursor(4)), commands.splitListItem("list_item"))
  assert.equal(split.doc.child(0).childCount, 3)
  const code = run(state(lines("x")), commands.setBlockType("code_block"))
  assert.equal(run(code, commands.enter).doc.child(0).child(0).text, "\nx")
})
test("grapheme deletion across marks and table isolation", () => {
  const doc = s.doc([s.node("paragraph", {}, [s.text("X👩", [s.mark("strong")]), s.text("‍💻Y")])])
  const a = run(state(doc, cursor(7)), commands.backspace)
  assert.equal(
    a.doc.textBetween(0, a.doc.contentSize, "", () => ""),
    "XY",
  )
  const cell = s.node("table_cell"),
    row = s.node("table_row", {}, [cell, cell])
  const table = s.node("table", {}, [row])
  assert.throws(() => s.node("table", {}, [row, s.node("table_row", {}, [cell])]))
  assert.equal(commands.backspace(state(s.doc([table]), cursor(5))), false)
})
test("history threshold, grouping, branch and remote remap", () => {
  function type(a, text, time, origin = "typing", pos) {
    return a.next(a.tr({ origin, time }).insertText(text, pos))
  }
  const ab = type(type(state(lines("")), "a", 0), "b", 499)
  assert.equal(ab.undoDepth, 1)
  assert.ok(run(ab, commands.undo).doc.eq(lines("")))
  const abc = type(ab, "c", 999)
  assert.equal(abc.undoDepth, 2)
  const undo = run(abc, commands.undo)
  assert.ok(run(undo, commands.redo).doc.eq(abc.doc))
  assert.equal(type(undo, "d", 1000).redoDepth, 0)
  for (const pos of [1, 2, 3]) {
    const remote = type(ab, "远", 1500, "remote", pos)
    const back = run(remote, commands.undo)
    assert.ok(back.doc.eq(lines("远")))
    assert.ok(run(back, commands.redo).doc.eq(remote.doc))
  }
})
test("asymmetric open boundaries retain both containers and undo reverse selection", () => {
  const quote = t => s.node("blockquote", {}, [p(t)])
  for (const left of [true, false]) {
    const doc = s.doc(left ? [quote("ab"), p("xy")] : [p("ab"), quote("xy")])
    const selection = cursor(left ? 8 : 7, left ? 3 : 2)
    const before = state(doc, selection)
    const tr = before.tr({ time: 0, origin: "typing" }).insertText("江")
    assert.ok(tr.doc.eq(s.doc(left ? [quote("a江"), p("y")] : [p("a江"), quote("y")])))
    assert.deepEqual(tr.selection, cursor(left ? 4 : 3))
    const back = run(before.next(tr), commands.undo)
    assert.ok(back.doc.eq(doc))
    assert.deepEqual(back.selection, selection)
  }
  const cell = s.node("table_cell"),
    row = s.node("table_row", {}, [cell, cell])
  const table = s.doc([s.node("table", {}, [row])])
  assert.throws(
    () => state(table, cursor(3, 5)).tr({ time: 0, origin: "typing" }).insertText("x"),
    /isolating/,
  )
})
test("retained widgets follow successive maps and stay removed across refresh", async () => {
  const { Decorations } = await import("../../src/core/decorations.ts")
  const d = new Decorations()
  const w = { type: "widget", key: "x", pos: 2, side: 1 }
  let a = state(lines("ab"))
  assert.deepEqual(d.update([w]), [w])
  for (let i = 1; i <= 2; i++) {
    const tr = a.tr({ time: i, origin: "typing" }).insertText("x", 1)
    a = a.next(tr)
    assert.equal(d.update([w], tr.mapping)[0].pos, 2 + i)
  }
  assert.equal(d.update([w])[0].pos, 4)
  const tr = a.tr({ time: 3, origin: "typing" }).delete(3, 5)
  assert.deepEqual(d.update([w], tr.mapping), [])
  assert.deepEqual(d.update([w]), [])
  assert.equal(d.update([{ ...w }])[0].pos, 2)
})
test("nonuniform raw mark steps invert exactly and mapping rejects invalid coordinates", () => {
  const mark = s.mark("strong")
  const doc = s.doc([s.node("paragraph", {}, [s.text("a", [mark]), s.text("b")])])
  for (const type of ["addMark", "removeMark"]) {
    const step = { type, mark, from: 1, to: 3 }
    assert.ok(apply(apply(doc, step), invert(doc, step)).eq(doc))
  }
  const m = state(doc).tr({ origin: "typing", time: 0 }).insertText("xyz").mapping
  assert.equal(m.map(4, 1), 7)
  for (const pos of [-1, 5, NaN, 1.5]) assert.throws(() => m.map(pos, 1), /mapping position/)
})
test("history replays the concrete slice of a structural join", () => {
  const before = state(lines("ab", "cd"), cursor(5))
  const joined = run(before, commands.backspace)
  assert.equal(joined.history.undo[0].steps[0].structure, false)
  const restored = run(joined, commands.undo)
  assert.ok(restored.doc.eq(before.doc))
  assert.equal(restored.history.redo[0].steps[0].structure, false)
})

test("remote insertion preserves offsets inside restored cross-block slices", () => {
  const doc = lines("标题", "甲左右👩‍💻")
  let current = state(doc, cursor(7, 2))
  const paste = current.tr({ origin: "paste", time: 500 }).insertText("粘贴😀")
  current = current.next(paste)
  const pasted = current.doc
  current = current.next(current.tr({ origin: "command", time: 600 }).replace(2, 6, doc.slice(2, 7)))
  assert(current.doc.eq(doc))
  current = current.next(current.tr({ origin: "command", time: 700 }).step(paste.steps[0]))
  current = current.next(current.tr({ origin: "remote", time: 800 }).insertText("远", 1))
  assert.equal(current.undoDepth, 3)
  for (const expected of [doc, pasted, doc]) {
    current = run(current, commands.undo)
    assert(current.doc.eq(state(expected).tr({ origin: "remote", time: 800 }).insertText("远", 1).doc))
  }
  assert.deepEqual(current.selection, cursor(8, 3))
  for (const expected of [pasted, doc, pasted]) {
    current = run(current, commands.redo)
    assert(current.doc.eq(state(expected).tr({ origin: "remote", time: 800 }).insertText("远", 1).doc))
  }
})
test("an insertion from elsewhere leaves every step of the local history", () => {
  const doc = s.doc([s.node("heading", { level: 2 }, [s.text("标题")]), p("甲左右👩‍💻")])
  let now = new EditorState(s, doc, () => 1000, { type: "text", anchor: 7, head: 2 })
  const paste = now.tr({ origin: "paste", time: 500, closeHistory: true }).insertText("粘贴😀")
  now = now.next(paste)
  now = now.next(now.tr({ origin: "command", time: 600 }).replace(2, 6, doc.slice(2, 7)))
  assert.ok(now.doc.eq(doc))
  now = now.next(now.tr({ origin: "command", time: 700 }).step(paste.steps[0]))
  assert.equal(now.undoDepth, 3)
  now = now.next(now.tr({ origin: "remote", time: 1000, addToHistory: false }).insertText("远", 1))
  assert.equal(now.undoDepth, 3)
})
