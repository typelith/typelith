import { test } from "node:test"
import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { schema } from "../src/core/model.ts"
import { EditorSession } from "../src/core/session.ts"
import { composer } from "../src/api/compose.ts"

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === "@lapisui/core") return { shortCircuit: true, url: new URL("./memory-surface.mjs", import.meta.url).href }
    return next(name, context)
  },
})
const x = await import("../src/extensions/index.ts")
hooks.deregister()
const kit = composer(schema)([
  x.paragraphExtension(), x.headingExtension(), x.marksExtension(), x.listExtension(), x.taskListExtension(), x.toggleListExtension(),
  x.blockquoteExtension(), x.calloutExtension(), x.codeBlockExtension(), x.tableExtension(), x.horizontalRuleExtension(),
])
class Headless extends EditorSession {
  constructor(doc) {
    super({ schema: kit.schema, doc, now: () => 0, plugins: kit.plugins })
    this.init()
  }
  changed() {}
  finishComposition() { return true }
  focus() {}
  hasFocus() { return false }
  coordsAtPos() { return { left: 0, right: 0, top: 0, bottom: 0 } }
  nodeRect() { return null }
  posAtCoords() { return null }
  scrollIntoView() {}
  refresh() {}
}
const text = t => (t ? { content: [{ type: "text", text: t }] } : {})
const p = t => ({ type: "paragraph", ...text(t) })
const item = (t, ...rest) => ({ type: "list_item", content: [p(t), ...rest] })
const ul = (...content) => ({ type: "bullet_list", content })
const ol = (...content) => ({ type: "ordered_list", attrs: { order: 1 }, content })
const quote = (...content) => ({ type: "blockquote", content })
const hr = { type: "horizontal_rule" }
const view = (...content) => new Headless(kit.schema.parse({ type: "doc", content }))
// "p:a", "ul(li:a,li:b(p:c))"
function show(n) {
  const names = { paragraph: "p", heading: "h", bullet_list: "ul", ordered_list: "ol", task_list: "tl", list_item: "li",
    task_item: "ti", toggle_list: "fl", toggle_item: "fi", blockquote: "q", horizontal_rule: "hr", code_block: "code", table: "table", table_row: "tr", table_cell: "td" }
  const kids = []
  for (let i = 0; i < n.childCount; i++) kids.push(n.child(i))
  if (n.type === "doc") return kids.map(show).join(" ")
  const name = names[n.type] + (n.type === "toggle_item" ? (n.attrs.open ? "+" : "-") : "")
  if (n.spec.content === "inline*" || n.spec.code) return name + ":" + n.textBetween(0, n.contentSize, "", () => "⏎")
  if (["list_item", "task_item", "toggle_item", "blockquote"].includes(n.type) && kids[0].type === "paragraph")
    return name + ":" + kids[0].textBetween(0, kids[0].contentSize, "", () => "⏎") + (kids.length > 1 ? "(" + kids.slice(1).map(show).join(" ") + ")" : "")
  return name + (kids.length ? "(" + kids.map(show).join(" ") + ")" : "")
}
const at = (v, label) => {
  const b = x.blocksOf(v.state.doc).find(b => {
    const start = x.firstText(b)
    return start !== null && v.state.doc.resolve(start).parent.textBetween(0, v.state.doc.resolve(start).parent.contentSize, "", () => "") === label
  })
  assert.ok(b, label)
  return b.pos
}
function run(v, result, expected) {
  assert.ok(result)
  const before = v.state.doc
  assert.ok(v.dispatch(result.tr))
  assert.equal(show(v.state.doc), expected)
  kit.schema.parse(v.state.doc.toJSON())
  assert.ok(v.run(v.state.commands.undo))
  assert.ok(v.state.doc.eq(before), "one undo restores the document")
  assert.ok(v.run(v.state.commands.redo))
  return result.positions.map(pos => {
    const start = x.firstText(x.blockAt(v.state.doc, pos))
    return start === null ? "" : v.state.doc.resolve(start).parent.textBetween(0, v.state.doc.resolve(start).parent.contentSize, "", () => "")
  })
}

test("blocks are lines a reader sees, not lists or first paragraphs", () => {
  const v = view(p("a"), ul(item("b", ul(item("c")), p("d")), item("e")), quote(p("f"), p("g")), hr, p("h"))
  const seen = x.blocksOf(v.state.doc).map(b => b.node.type + b.level)
  assert.deepEqual(seen, ["paragraph0", "list_item0", "list_item1", "paragraph1", "list_item0", "blockquote0", "paragraph1", "horizontal_rule0", "paragraph0"])
  v.state.doc.nodesBetween(0, v.state.doc.contentSize, (n, pos) => {
    if (n.text !== null) for (const p of [pos, pos + n.nodeSize]) {
      const start = x.firstText(x.blockAt(v.state.doc, p))
      assert.equal(v.state.doc.resolve(start).parent.child(0).text, n.text)
    }
    return true
  })
})

test("dragged blocks keep their lists, split them and join them again", () => {
  let v = view(p("a"), ul(item("b"), item("c")), p("d"))
  assert.deepEqual(run(v, x.moveBlocks(v.state, [at(v, "a")], at(v, "b"), "after"), "ul(li:b) p:a ul(li:c) p:d"), ["a"])
  assert.deepEqual(run(v, x.moveBlocks(v.state, [at(v, "a")], at(v, "d"), "after"), "ul(li:b li:c) p:d p:a"), ["a"])
  assert.deepEqual(run(v, x.moveBlocks(v.state, [at(v, "b"), at(v, "c")], at(v, "a"), "after"), "p:d p:a ul(li:b li:c)"), ["b", "c"])
  assert.deepEqual(run(v, x.moveBlocks(v.state, [at(v, "c")], at(v, "b"), "child"), "p:d p:a ul(li:b(ul(li:c)))"), ["c"])
  assert.deepEqual(run(v, x.moveBlocks(v.state, [at(v, "d")], at(v, "b"), "child"), "p:a ul(li:b(ul(li:c) p:d))"), ["d"])
  assert.deepEqual(run(v, x.moveBlocks(v.state, [at(v, "c")], at(v, "a"), "before"), "ul(li:c) p:a ul(li:b(p:d))"), ["c"])
  v = view(ul(item("b", p("c"))), p("d"))
  assert.equal(x.moveBlocks(v.state, [at(v, "b")], at(v, "c"), "after"), null, "not into itself")
  assert.equal(x.moveBlocks(v.state, [at(v, "d")], at(v, "b"), "after"), null, "already there")
  v = view(ul(item("b")), ol(item("c")))
  run(v, x.moveBlocks(v.state, [at(v, "c")], at(v, "b"), "before"), "ol(li:c) ul(li:b)")
})

test("delete, duplicate, insert, shift and nest", () => {
  let v = view(p("a"), ul(item("b"), item("c")))
  run(v, x.duplicateBlocks(v.state, [at(v, "b"), at(v, "c")]), "p:a ul(li:b li:c li:b li:c)")
  run(v, x.deleteBlocks(v.state, x.blocksOf(v.state.doc).map(b => b.pos)), "p:")
  v = view(p("a"), ul(item("b"), item("c")), p("d"))
  run(v, x.deleteBlocks(v.state, [at(v, "b"), at(v, "c")]), "p:a p:d")
  assert.equal(v.state.selection.head, 2, "caret returns to the previous block")
  v = view(ul(item("b"), item("c")))
  run(v, x.insertBlock(v.state, at(v, "b"), "after"), "ul(li:b) p: ul(li:c)")
  v = view(p("a"), ul(item("b", ul(item("c"))), item("d")), p("e"))
  run(v, x.shiftBlocks(v.state, [at(v, "a")], 1), "ul(li:b(ul(li:c))) p:a ul(li:d) p:e")
  run(v, x.shiftBlocks(v.state, [at(v, "a")], -1), "p:a ul(li:b(ul(li:c)) li:d) p:e")
  run(v, x.nestBlocks(v.state, [at(v, "d")], 1), "p:a ul(li:b(ul(li:c li:d))) p:e")
  run(v, x.nestBlocks(v.state, [at(v, "d")], -1), "p:a ul(li:b(ul(li:c)) li:d) p:e")
  assert.equal(x.nestBlocks(v.state, [at(v, "a")], 1), null)
  assert.equal(x.shiftBlocks(v.state, [at(v, "a")], -1), null)
})

test("turning blocks into another kind keeps text, nesting and the caret", () => {
  const v = view(p("a"), ul(item("b", p("c"))), p("d"))
  const pos = at(v, "d")
  v.select({ type: "text", anchor: pos + 2, head: pos + 2 })
  run(v, x.convertBlocks(v.state, [pos], "bullet_list"), "p:a ul(li:b(p:c) li:d)")
  assert.equal(v.state.doc.resolve(v.state.selection.head).parentOffset, 1)
  assert.deepEqual(run(v, x.convertBlocks(v.state, [at(v, "a"), at(v, "d")], "task_list"), "tl(ti:a) ul(li:b(p:c)) tl(ti:d)"), ["a", "d"])
  run(v, x.convertBlocks(v.state, [at(v, "b")], "heading", { level: 2 }), "tl(ti:a) h:b p:c tl(ti:d)")
  run(v, x.convertBlocks(v.state, [at(v, "b")], "blockquote"), "tl(ti:a) q:b p:c tl(ti:d)")
  run(v, x.convertBlocks(v.state, [at(v, "b")], "code_block"), "tl(ti:a) code:b p:c tl(ti:d)")
  run(v, x.convertBlocks(v.state, [at(v, "b")], "paragraph"), "tl(ti:a) p:b p:c tl(ti:d)")
  run(v, x.convertBlocks(v.state, x.blocksOf(v.state.doc).map(b => b.pos), "ordered_list"), "ol(li:a li:b li:c li:d)")
})

test("ordered list conversion, joining and copying respect numbering", () => {
  const v = view(ol(item("a"), item("b")), { ...ol(item("c")), attrs: { style: "alpha" } })
  run(v, x.convertBlocks(v.state, [at(v, "b")], "ordered_list", { style: "roman" }), "ol(li:a) ol(li:b) ol(li:c)")
  const lists = x.sliceBlocks(v.state.doc, x.blocksOf(v.state.doc).map(b => b.pos))
  assert.deepEqual(lists.map(n => n.attrs.style), [undefined, "roman", "alpha"])
})

test("turning blocks into code keeps what code cannot hold after it", () => {
  const spec = { nodes: [...kit.schema.spec.nodes, { name: "image", group: "inline", atom: true, attrs: { src: { kind: "string" } } },
    { name: "math", group: "block", atom: true, attrs: { source: { kind: "string" } } }], marks: kit.schema.spec.marks }
  const own = schema(spec), img = src => ({ type: "image", attrs: { src } }), math = { type: "math", attrs: { source: "x^2" } }
  const turn = (content, positions) => {
    const doc = own.parse({ type: "doc", content })
    const s = new EditorSession({ schema: own, doc, now: () => 0, plugins: [] }).state
    const r = x.convertBlocks(s, positions ?? [x.blocksOf(doc)[0].pos], "code_block")
    return r && r.tr.doc.toJSON().content
  }
  const t = value => ({ type: "text", text: value })
  assert.deepEqual(turn([{ type: "paragraph", content: [t("a"), { type: "hard_break" }, t("b")] }]).map(n => [n.type, n.content[0].text]), [["code_block", "a\nb"]])
  const mixed = turn([{ type: "paragraph", content: [t("one"), img("1.png"), t(" two"), img("2.png")] }, p("after")])
  assert.deepEqual(mixed.map(n => n.type), ["code_block", "paragraph", "paragraph"])
  assert.equal(mixed[0].content[0].text, "one two")
  assert.deepEqual(mixed[1].content.map(n => n.attrs.src), ["1.png", "2.png"])
  // Nested blocks follow in their order, a formula with its source.
  const fold = turn([{ type: "toggle_list", content: [{ type: "toggle_item", content: [p("head"), math, p("in")] }] }])
  assert.deepEqual(fold.map(n => n.type), ["code_block", "math", "paragraph"])
  assert.equal(fold[1].attrs.source, "x^2")
  // Nothing in it is text: it stays as it is, also among others.
  assert.equal(turn([{ type: "paragraph", content: [img("1.png")] }]), null)
  assert.deepEqual(turn([p("a"), math, { type: "paragraph", content: [img("1.png")] }, p("b")], [0, 3, 4, 7]).map(n => n.type),
    ["code_block", "math", "paragraph", "code_block"])
})

test("random block edits keep a valid document, all text and exact undo", () => {
  let seed = 7
  const pick = n => (seed = (seed * 48271) % 2147483647) % n
  const letters = d => [...d.textBetween(0, d.contentSize, "", () => "")].sort().join("")
  const v = view(p("a"), ul(item("b", ul(item("c"), item("d"))), item("e")), quote(p("f"), p("g")), ol(item("h"), item("i")), p("j"))
  const all = letters(v.state.doc)
  let done = 0
  for (let i = 0; i < 600; i++) {
    const list = x.blocksOf(v.state.doc), a = list[pick(list.length)].pos, b = list[pick(list.length)].pos
    const kinds = ["paragraph", "bullet_list", "ordered_list", "task_list", "blockquote"]
    const result = [
      () => x.moveBlocks(v.state, [a, list[pick(list.length)].pos], b, ["before", "after", "child"][pick(3)]),
      () => x.shiftBlocks(v.state, [a], pick(2) ? 1 : -1),
      () => x.nestBlocks(v.state, [a], pick(2) ? 1 : -1),
      () => x.convertBlocks(v.state, [a], kinds[pick(5)]),
    ][pick(4)]()
    if (!result) continue
    done++
    const before = v.state.doc
    assert.ok(v.dispatch(result.tr))
    assert.equal(letters(v.state.doc), all)
    for (const pos of result.positions) assert.ok(x.blocksOf(v.state.doc).some(b => b.pos === pos))
    v.run(v.state.commands.undo)
    assert.ok(v.state.doc.eq(before))
    v.run(v.state.commands.redo)
  }
  assert.ok(done > 300)
})

const type = (v, s) => {
  for (const c of s) {
    const { anchor, head } = v.state.selection
    assert.ok(v.handle({ type: "text", from: Math.min(anchor, head), to: Math.max(anchor, head), text: c, committedIME: false }))
  }
}
test("typed shortcuts convert at once and one undo gives back the characters", () => {
  for (const [typed, expected] of [["# ", "h:"], ["- ", "ul(li:)"], ["1. ", "ol(li:)"], ["[] ", "tl(ti:)"], ["+ ", "ul(li:)"], ["a. ", "ol(li:)"], ["i. ", "ol(li:)"], ["\" ", "q:"], ["```", "code:"], ["---", "hr p:"]]) {
    const v = view(p(""))
    type(v, typed)
    assert.equal(show(v.state.doc), expected)
    v.run(v.state.commands.undo)
    assert.equal(show(v.state.doc), "p:" + typed)
  }
  for (const typed of ["> ", ">> "]) {
    const v = view(p(""))
    type(v, typed)
    assert.equal(v.state.doc.child(0).type, "toggle_list")
    v.run(v.state.commands.undo)
    assert.equal(show(v.state.doc), "p:" + typed)
  }
  for (const [typed, mark, plain] of [["去**粗**", "strong", "去粗"], ["*斜*", "em", "斜"], ["`码`", "code", "码"], ["~~删~~", "strike", "删"], ["去~删~", "strike", "去删"]]) {
    const v = view(p(""))
    type(v, typed)
    assert.equal(show(v.state.doc), "p:" + plain)
    const line = v.state.doc.child(0)
    assert.equal(line.child(line.childCount - 1).marks[0].type, mark)
    type(v, "后")
    assert.equal(line.childCount + 1, v.state.doc.child(0).childCount, "typing goes on without the mark")
    v.run(v.state.commands.undo)
    v.run(v.state.commands.undo)
    assert.equal(show(v.state.doc), "p:" + typed)
  }
  const v = view(p(""))
  type(v, "2 * 3 * 4 ** 5")
  assert.equal(show(v.state.doc), "p:2 * 3 * 4 ** 5")
  for (const typed of ["3~5 天，7~8 天", "约~5 天，约~8 天", "a~b~", "https://a.cn/~li/~", "\u201c ", "\u300c ", "文> ", "文\" ", "b. ", "ia. "]) {
    const w = view(p(""))
    type(w, typed)
    assert.equal(show(w.state.doc).replace(/[”」]$/u, ""), "p:" + typed, "left as typed, but for the closing quote")
  }
})

const cell = (t, attrs = {}) => ({ type: "table_cell", attrs: { width: 0, head: false, ...attrs }, ...text(t) })
const table = (...rows) => ({ type: "table", content: rows.map(r => ({ type: "table_row", content: r.map(c => typeof c === "string" ? cell(c) : c) })) })
test("a frame and its first nested block each have a position, only the inner block owns the line", () => {
  const v = view(quote(quote(p("a"), p("b")), p("c")), p("d"))
  const doc = v.state.doc
  assert.deepEqual(x.blocksOf(doc).map(b => [b.pos, b.level, b.parent, x.firstText(b)]),
    [[0, 0, -1, null], [1, 1, 0, 3], [5, 2, 1, 6], [9, 1, 0, 10], [13, 0, -1, 14]])
  for (const b of x.blocksOf(doc)) assert.equal(x.blockAt(doc, b.pos), b)
  assert.equal(x.blockAt(doc, 3).pos, 1)
  assert.deepEqual(x.blockSelection(doc, [0, 1, 5]).blocks, [0])
  assert.deepEqual(x.blockSelection(doc, [1, 5]).blocks, [1])
  assert.equal(x.canConvert(doc.nodeAt(0), false), false)
  run(v, x.duplicateBlocks(v.state, [1]), "q(q:a(p:b) q:a(p:b) p:c) p:d")
  run(v, x.moveBlocks(v.state, [1], at(v, "d"), "after"), "q(q:a(p:b) p:c) p:d q:a(p:b)")
  const h = view(quote(quote(p("a"), p("b")), p("c")))
  h.select({ type: "text", anchor: 4, head: 4 })
  assert.deepEqual(run(h, x.convertBlocks(h.state, [1], "heading", { level: 2 }), "q(h:a p:b p:c)"), ["a"])
  for (const first of [hr, table(["KEEP"])]) {
    const w = view(quote(first, p("after")))
    assert.equal(x.blockAt(w.state.doc, 1).node.type, first.type)
    assert.equal(x.firstText(x.blockAt(w.state.doc, 0)), null)
    assert.deepEqual(x.sliceBlocks(w.state.doc, [1]), [w.state.doc.nodeAt(1).toJSON()])
    if (first.type === "table") assert.equal(x.blockAt(w.state.doc, 4).pos, 1)
  }
  const above = view(quote(table(["KEEP"]), p("after")))
  run(above, x.placeBlock(above.state, 1, 1, "heading", { level: 2 }, undefined, "before"), "q(h: table(tr(td:KEEP)) p:after)")
  const list = view(quote(ul(item("KEEP"))))
  run(list, x.placeBlock(list.state, 2, 2, "table", undefined, [table([""])], "before"), "q(table(tr(td:)) ul(li:KEEP))")
})

test("table insertion at every empty paragraph preserves text in all trees of depth ≤ 3 and width ≤ 2", () => {
  const { schema } = kit
  const leaves = ["", "KEEP"].map(t => schema.fromJSON(p(t)))
  function* children(nodes) {
    for (const a of nodes) {
      yield [a]
      for (const b of nodes) yield [a, b]
    }
  }
  // Depth starts at zero for the document. Lists have a required item level.
  function blocks(depth) {
    if (depth === 1) return leaves
    const out = [...leaves]
    for (const kids of children(blocks(depth - 1))) {
      out.push(schema.node("blockquote", {}, kids), schema.node("callout", {}, kids))
    }
    if (depth >= 3) {
      const items = []
      for (const head of leaves) {
        items.push(schema.node("list_item", {}, [head]))
        for (const tail of blocks(depth - 2)) items.push(schema.node("list_item", {}, [head, tail]))
      }
      for (const kids of children(items)) out.push(schema.node("bullet_list", {}, kids))
    }
    return out
  }
  const grid = [table([""])]
  const words = doc => doc.textBetween(0, doc.contentSize, "", () => "")
  for (const kids of children(blocks(3))) {
    const doc = schema.doc(kids), before = words(doc)
    const state = new EditorSession({ schema, doc, now: () => 0 }).state
    doc.nodesBetween(0, doc.contentSize, (node, pos) => {
      if (node.type === "paragraph" && !node.contentSize) {
        const result = x.placeBlock(state, pos + 1, pos + 1, "table", undefined, grid)
        assert.ok(result)
        assert.equal(result.tr.doc.nodeAt(result.positions[0]).type, "table")
        assert.equal(words(result.tr.doc), before)
      }
      return true
    })
  }
})

test("undoing a row added by Tab keeps remote typing in the original row", () => {
  const v = view(table(["A"]))
  assert.ok(v.select({ type: "text", anchor: 4, head: 4 }))
  assert.ok(v.handle({ type: "key", key: "Tab", code: "Tab", modifiers: [] }))
  assert.equal(show(v.state.doc), "table(tr(td:A) tr(td:))")
  assert.ok(v.dispatch(v.state.tr({ origin: "remote", time: 1 }).insertText("!", 4, 4)))
  assert.ok(v.run(v.state.commands.undo))
  assert.equal(show(v.state.doc), "table(tr(td:A!))")
})
test("clearing a row keeps mixed heading cells in the other row", () => {
  const v = view(table(["A", cell("B", { head: true })], ["C", "D"]))
  const first = v.state.doc.child(0).child(0)
  assert.ok(v.run(x.clearCells({ table: 0, top: 1, bottom: 1, left: 0, right: 1 })))
  assert.equal(show(v.state.doc), "table(tr(td:A td:B) tr(td: td:))")
  assert.ok(v.state.doc.child(0).child(0).eq(first))
})
test("moving a rule into a cell cannot discard the rule", () => {
  const v = view(table(["a"]), hr)
  assert.ok(v.select({ type: "node", anchor: v.state.doc.child(0).nodeSize }))
  const before = v.state
  assert.equal(v.moveSelection(3), false)
  assert.equal(v.state, before)
})
test("rows and columns: insert, move, duplicate, clear, delete", () => {
  const v = view(table([cell("a", { head: true, width: 90 }), cell("b", { head: true })], [cell("c", { width: 90 }), "d"]))
  const step = (command, expected) => {
    const before = v.state.doc
    assert.ok(v.run(command))
    assert.equal(show(v.state.doc), expected)
    v.run(v.state.commands.undo)
    assert.ok(v.state.doc.eq(before))
    v.run(v.state.commands.redo)
  }
  step(x.growCells(0, 1, 1), "table(tr(td:a td:b td:) tr(td:c td:d td:) tr(td: td: td:))")
  step(x.growCells(0, -1, -1), "table(tr(td:a td:b) tr(td:c td:d))")
  step(x.insertCells(0, "row", 2), "table(tr(td:a td:b) tr(td:c td:d) tr(td: td:))")
  assert.deepEqual(v.state.doc.child(0).child(2).child(0).attrs, { width: 90, head: false })
  step(x.insertCells(0, "column", 1), "table(tr(td:a td: td:b) tr(td:c td: td:d) tr(td: td: td:))")
  assert.equal(v.state.doc.child(0).child(0).child(1).attrs.head, true)
  step(x.moveCells(0, "column", 0, 2), "table(tr(td: td:b td:a) tr(td: td:d td:c) tr(td: td: td:))")
  step(x.moveCells(0, "row", 0, 1), "table(tr(td: td:d td:c) tr(td: td:b td:a) tr(td: td: td:))")
  assert.equal(v.state.doc.child(0).child(0).child(0).attrs.head, true, "the heading row stays on top")
  assert.equal(v.state.doc.child(0).child(1).child(0).attrs.head, false)
  step(x.duplicateCells(0, "row", 0), "table(tr(td: td:d td:c) tr(td: td:d td:c) tr(td: td:b td:a) tr(td: td: td:))")
  step(x.deleteCells(0, "row", 3), "table(tr(td: td:d td:c) tr(td: td:d td:c) tr(td: td:b td:a))")
  step(x.clearCells({ table: 0, top: 0, bottom: 1, left: 1, right: 1 }), "table(tr(td: td: td:c) tr(td: td: td:c) tr(td: td:b td:a))")
  step(x.deleteCells(0, "column", 0, 3), "p:")
})
test("the headings of a table are two switches of their own", () => {
  const letters = "abcdefghi"
  const grid = (rows, columns, on) => table(...Array.from({ length: rows }, (_, i) => Array.from({ length: columns }, (_, j) => cell(letters[i * columns + j], { head: on(i, j) }))))
  const look = v => { const t = v.state.doc.child(0); return Array.from({ length: t.childCount }, (_, i) => Array.from({ length: t.child(i).childCount }, (_, j) => t.child(i).child(j).attrs.head ? "#" : ".").join("")).join("/") }
  const is = (v, row, column, cells, saved = {}) => {
    assert.deepEqual(x.headings(v.state.doc.child(0)), { row, column })
    assert.equal(look(v), cells)
    assert.deepEqual({ ...v.state.doc.child(0).attrs }, saved)
  }
  const both = { headRow: true, headColumn: true }
  // On and off in each order. The other one stays, and nothing is saved on the table.
  const v = view(grid(3, 3, () => false))
  v.run(x.setHeading(0, "row", true)); is(v, true, false, "###/.../...")
  v.run(x.setHeading(0, "column", true)); is(v, true, true, "###/#../#..")
  v.run(x.setHeading(0, "row", false)); is(v, false, true, "#../#../#..")
  v.run(x.setHeading(0, "row", true)); v.run(x.setHeading(0, "column", false)); is(v, true, false, "###/.../...")
  assert.equal(v.run(x.setHeading(0, "row", true)), false)
  // Down to one row, or one column, or one cell, and back.
  for (const [axis, line] of [["row", "###"], ["column", "#/#/#"]]) {
    const v = view(grid(3, 3, (i, j) => !i || !j)), steps = [v.state.doc]
    const go = command => { assert.ok(v.run(command)); steps.push(v.state.doc) }
    go(x.deleteCells(0, axis, 1, 2)); is(v, true, true, line, both)
    go(x.insertCells(0, axis, 1, 2)); is(v, true, true, "###/#../#..")
    go(x.deleteCells(0, axis, 0, 2)); is(v, true, true, line, both)
    go(x.deleteCells(0, axis === "row" ? "column" : "row", 1, 2)); is(v, true, true, "#", both)
    go(x.insertCells(0, "row", 0)); go(x.insertCells(0, "column", 0)); is(v, true, true, "##/#.")
    for (const doc of steps.slice(0, -1).reverse()) { v.run(v.state.commands.undo); assert.ok(v.state.doc.eq(doc)) }
    for (const doc of steps.slice(1)) { v.run(v.state.commands.redo); assert.ok(v.state.doc.eq(doc)); assert.deepEqual(x.headings(doc.child(0)), { row: true, column: true }) }
  }
  // One row: what the cells cannot tell is saved, and undone with them.
  const one = view(grid(1, 3, () => false)), plain = one.state.doc
  one.run(x.setHeading(0, "column", true)); is(one, false, true, "#..")
  one.run(x.setHeading(0, "row", true)); is(one, true, true, "###", both)
  one.run(one.state.commands.undo); is(one, false, true, "#..")
  one.run(one.state.commands.redo); is(one, true, true, "###", both)
  one.run(x.setHeading(0, "column", false)); is(one, true, false, "###")
  one.run(x.setHeading(0, "row", false)); assert.ok(one.state.doc.eq(plain))
  // A rectangle of it has the headings that are in it.
  const whole = view(grid(3, 3, (i, j) => !i || !j)).state.doc
  assert.deepEqual(x.sliceCells(whole, { table: 0, top: 0, bottom: 0, left: 0, right: 2 }).attrs, both)
  assert.deepEqual(x.sliceCells(whole, { table: 0, top: 1, bottom: 1, left: 0, right: 2 }).attrs ?? {}, {})
})
test("a pasted block becomes text with line breaks inside a cell", () => {
  const v = view(table(["", "z"]))
  v.select({ type: "text", anchor: 3, head: 3 })
  const strong = { type: "text", text: "粗", marks: [{ type: "strong" }] }
  const slice = { openStart: 0, openEnd: 0, content: [{ type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "题" }] },
    ul({ type: "list_item", content: [{ type: "paragraph", content: [strong] }] }, item("二")), table(["甲", "乙"])] }
  assert.ok(v.handle({ type: "paste", at: 3, data: { text: "", files: [], slice } }))
  assert.equal(show(v.state.doc), "table(tr(td:题⏎粗⏎二⏎甲⏎乙 td:z))")
  assert.equal(v.state.doc.child(0).child(0).child(0).child(2).marks[0].type, "strong")
})
test("malformed clipboard rows cannot replace a cell", () => {
  const v = view(table(["keep"]))
  v.select({ type: "text", anchor: 3, head: 3 })
  for (const row of [{ type: "table_row", ...text("bad") }, null]) {
    const slice = { openStart: 0, openEnd: 0, content: [{ type: "table", content: [row] }] }
    assert.equal(v.handle({ type: "paste", at: 3, data: { text: "", files: [], slice } }), false)
    assert.equal(show(v.state.doc), "table(tr(td:keep))")
  }
})

test("text copied out of a cell goes in at the caret, and what is in the cell stays", () => {
  const v = view(table(["abc", "z"])), at = x.cellStart(v.state.doc, 0, 0, 0)
  const paste = (from, to, caret) => {
    const slice = v.state.doc.slice(from, to, true)
    v.select({ type: "text", anchor: caret, head: caret })
    assert.ok(v.handle({ type: "paste", at: caret, data: { text: "", files: [], slice } }))
  }
  paste(at + 1, at + 2, at + 3)
  assert.equal(show(v.state.doc), "table(tr(td:abcb td:z))")
  // All the text of a cell is text, too.
  paste(at, at + 4, x.cellStart(v.state.doc, 0, 0, 1))
  assert.equal(show(v.state.doc), "table(tr(td:abcb td:abcbz))")
})
test("a selection across cells is a rectangle", () => {
  const v = view(table(["a", "b"], ["c", "d"]))
  const from = x.cellStart(v.state.doc, 0, 1, 0), to = x.cellStart(v.state.doc, 0, 0, 1)
  v.select({ type: "text", anchor: from, head: to })
  assert.deepEqual(x.cellRange(v.state), { table: 0, top: 0, bottom: 1, left: 0, right: 1 })
  assert.ok(v.dispatch(x.markCells(v.state, x.cellRange(v.state), kit.schema.mark("strong"), true)))
  assert.equal(v.state.doc.child(0).child(1).child(1).child(0).marks[0].type, "strong")
})
test("a chosen block replaces an empty line or follows a line with text", () => {
  const place = (v, label, typed, ...args) => {
    const start = x.firstText(x.blockAt(v.state.doc, at(v, label + typed))) + label.length
    return x.placeBlock(v.state, start, start + typed.length, ...args)
  }
  let v = view(p("a"), ul(item("/h", ul(item("c"))), item("d")))
  run(v, place(v, "", "/h", "heading", { level: 1 }), "p:a h: ul(li:c li:d)")
  v = view(p("a/u"), ul(item("b")))
  run(v, place(v, "a", "/u", "bullet_list"), "p:a ul(li: li:b)")
  v = view(ul(item("a/t"), item("b")))
  const grid = [table(["", ""])]
  run(v, place(v, "a", "/t", "table", undefined, grid), "ul(li:a) table(tr(td: td:)) ul(li:b)")
  assert.equal(v.state.doc.resolve(v.state.selection.head).parent.type, "table_cell")
  v = view(quote(p("a"), p("/t")))
  run(v, place(v, "", "/t", "", undefined, [hr, p("")]), "q:a(hr p:)")
  // A block that was only the query is one replacement; one with text of its own keeps that text for peers.
  const steps = (doc, label, typed) => place(view(...doc), label, typed, "heading", { level: 1 }).tr.steps.length
  assert.equal(steps([p("甲"), p("/h"), p("乙")], "", "/h"), 1)
  assert.ok(steps([p("a/h"), p("乙")], "a", "/h") > 1)
})

const fold = (open, t, ...rest) => ({ type: "toggle_item", attrs: { open }, content: [p(t), ...rest] })
const folds = (...content) => ({ type: "toggle_list", content })
test("Enter in a fold title: inside when open, a sibling when closed, out when empty", () => {
  const { toggleEnter } = x
  const press = (v, pos) => {
    v.dispatch(v.state.tr({ origin: "command", time: 0 }).setSelection({ type: "text", anchor: pos, head: pos }))
    const before = v.state.doc
    assert.ok(v.run(toggleEnter))
    kit.schema.parse(v.state.doc.toJSON())
    const out = [show(v.state.doc), v.state.selection.head]
    v.run(v.state.commands.undo)
    assert.ok(v.state.doc.eq(before), "one undo")
    return out
  }
  const open = view(folds(fold(true, "ab", p("c"))))
  assert.deepEqual(press(open, 4), ["fl(fi+:a(p:b p:c))", 6])
  assert.deepEqual(press(open, 5), ["fl(fi+:ab(p: p:c))", 7])
  assert.deepEqual(press(open, 3), ["fl(fi+:(p:ab p:c))", 5])
  const closed = view(folds(fold(false, "ab", p("c"))))
  assert.deepEqual(press(closed, 5), ["fl(fi-:ab(p:c) fi-:)", 12])
  assert.deepEqual(press(closed, 4), ["fl(fi-:a(p:c) fi-:b)", 11])
  const inner = view(folds(fold(true, "a", p("bc"), p("d"))))
  assert.deepEqual(press(inner, 7), ["fl(fi+:a(p:b p:c p:d))", 9])
  assert.deepEqual(press(inner, 8), ["fl(fi+:a(p:bc p: p:d))", 10])
  assert.equal(press(view(folds(fold(true, "a", { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "bc" }] }))), 8)[0], "fl(fi+:a(h:bc p:))")
  assert.equal(press(view(folds(fold(true, "a", ul(item("b"))))), 9)[0], "fl(fi+:a(ul(li:b li:)))")
  assert.equal(press(view(folds(fold(true, ""))), 3)[0], "p:")
  assert.deepEqual(press(view(folds(fold(true, "a", p("b"), p(""))), p("z")), 9), ["fl(fi+:a(p:b)) p: p:z", 11])
  assert.deepEqual(press(view(folds(fold(true, "a", p("")), fold(true, "z"))), 6), ["fl(fi+:a) p: fl(fi+:z)", 8])
})
test("folding is not an undo step and never strands the caret", () => {
  const v = view(folds(fold(true, "ab", p("cd"))), p("e"))
  v.dispatch(v.state.tr({ origin: "command", time: 0 }).insertText("x", 8))
  assert.equal(show(v.state.doc), "fl(fi+:ab(p:cxd)) p:e")
  v.dispatch(v.state.tr({ origin: "command", time: 0 }).setSelection({ type: "text", anchor: 8, head: 8 }))
  assert.ok(v.run(x.switchToggle))
  assert.deepEqual([show(v.state.doc), v.state.selection.head], ["fl(fi-:ab(p:cxd)) p:e", 5])
  assert.equal(v.run(x.setToggle(1, false)), false)
  assert.ok(v.run(v.state.commands.undo))
  assert.equal(show(v.state.doc), "fl(fi-:ab(p:cd)) p:e")
})
test("many copied blocks are each read once, not the whole document or list for each", () => {
  const { doc } = view(ul(item("a"), item("b"), item("c")), p("d"), p("e")).state
  const [list, d] = [0, 1].map(i => doc.child(i)), second = 1 + list.child(0).nodeSize
  const at = [1, second, list.nodeSize, list.nodeSize + d.nodeSize]
  const proto = Object.getPrototypeOf(doc), { toJSON } = proto, read = []
  proto.toJSON = function () {
    read.push(this.type)
    return toJSON.call(this)
  }
  try {
    assert.deepEqual(x.sliceBlocks(doc, at), [ul(item("a"), item("b")), p("d"), p("e")])
  } finally {
    proto.toJSON = toJSON
  }
  assert.ok(!read.includes("doc") && !read.includes("bullet_list"), read.join())
})

test("a writer moving the selection during cut can only take away what it copied", async () => {
  for (const result of [Promise.resolve(true), undefined, false]) {
    const v = view(p("AB"))
    let copied
    assert.ok(v.select({ type: "text", anchor: 1, head: 2 }))
    assert.ok(v.handle({ type: "cut", write(data) {
      copied = data.text
      assert.ok(v.select({ type: "text", anchor: 2, head: 3 }))
      return result
    } }))
    await Promise.resolve()
    assert.equal(copied, "A")
    assert.equal(show(v.state.doc), result === false ? "p:AB" : "p:B")
  }
})

test("a cut takes nothing away before the clipboard has it", async () => {
  const start = () => {
    const v = view(p("甲乙丙"), p("丁"))
    v.select({ type: "text", anchor: 2, head: 3 })
    let done
    assert.ok(v.handle({ type: "cut", write: () => new Promise((yes, no) => (done = { yes, no })) }))
    assert.equal(show(v.state.doc), "p:甲乙丙 p:丁")
    return { v, end: async (how, value) => { done[how](value); await new Promise(r => setTimeout(r, 0)); return show(v.state.doc) } }
  }
  let c = start()
  assert.equal(await c.end("yes", true), "p:甲丙 p:丁")
  assert.ok(c.v.run(c.v.state.commands.undo))
  assert.equal(show(c.v.state.doc), "p:甲乙丙 p:丁")
  assert.equal(await start().end("yes", false), "p:甲乙丙 p:丁")
  assert.equal(await start().end("no", new Error("gone")), "p:甲乙丙 p:丁")
  // Written before it, and the caret elsewhere: the same text goes, and the caret stays.
  c = start()
  c.v.dispatch(c.v.state.tr({ origin: "typing", time: 0 }).insertText("新", 1, 1))
  c.v.select({ type: "text", anchor: 7, head: 7 })
  assert.equal(await c.end("yes", true), "p:新甲丙 p:丁")
  assert.equal(c.v.state.selection.head, 6)
  // Another text is there now.
  c = start()
  c.v.dispatch(c.v.state.tr({ origin: "typing", time: 0 }).insertText("改", 2, 3))
  assert.equal(await c.end("yes", true), "p:甲改丙 p:丁")
  c = start()
  assert.ok(c.v.dispatch(c.v.state.tr({ origin: "command", time: 1 }).addMark(2, 3, { type: "strong" })))
  assert.equal(await c.end("yes", true), "p:甲乙丙 p:丁")
  const heading = view({ type: "heading", attrs: { level: 1 }, ...text("title") }, p("tail"))
  assert.ok(heading.select({ type: "node", anchor: 0 }))
  let resolve
  assert.ok(heading.handle({ type: "cut", write: () => new Promise(done => { resolve = done }) }))
  assert.ok(heading.run(heading.state.commands.setNodeAttr(0, "level", 2)))
  resolve(true)
  await Promise.resolve()
  assert.equal(heading.state.doc.child(0).attrs.level, 2)
  // A preedit is going on: when it is over.
  c = start()
  c.v.composition(true)
  assert.equal(await c.end("yes", true), "p:甲乙丙 p:丁")
  c.v.composition(false)
  c.v.settle()
  assert.equal(show(c.v.state.doc), "p:甲丙 p:丁")
})

test("selected blocks go along with what changes around them, and with an undo", () => {
  const v = view(p("甲"), p("乙"), ul(item("丙"), item("丁")))
  const pick = (...names) => v.select(x.blockSelection(v.state.doc, names.map(n => at(v, n))))
  const now = () => (v.state.selection.blocks ?? []).map(pos => show(v.state.doc.nodeAt(pos)))
  assert.ok(pick("乙", "丁"))
  assert.deepEqual(now(), ["p:乙", "li:丁"])
  assert.equal(x.adjoining(v.state.doc, v.state.selection.blocks), false)
  v.dispatch(v.state.tr({ origin: "remote", time: 0 }).replace(0, 0, { content: [p("新")], openStart: 0, openEnd: 0 }))
  assert.deepEqual(now(), ["p:乙", "li:丁"])
  assert.ok(v.handle({ type: "key", key: "Backspace", modifiers: [] }))
  assert.equal(show(v.state.doc), "p:新 p:甲 ul(li:丙)")
  assert.deepEqual(now(), [])
  assert.ok(v.run(v.state.commands.undo))
  assert.deepEqual(now(), ["p:乙", "li:丁"])
  assert.ok(pick("甲", "乙", "丙", "丁"))
  assert.ok(x.adjoining(v.state.doc, v.state.selection.blocks))
  v.dispatch(v.state.tr({ origin: "remote", time: 0 }).delete(at(v, "乙"), at(v, "乙") + 3))
  assert.deepEqual(now(), ["p:甲", "li:丙", "li:丁"])
})

test("Mod-k links a selection only when all of it is one address", async () => {
  const { markKeys } = await import("../src/extensions/shortcuts.ts")
  const p = text => kit.schema.node("paragraph", {}, [kit.schema.text(text)])
  for (const [blocks, linked] of [[["http://a.cn/x"], true], [["http://a.cn 的说明"], false], [["http://a.cn", "下一段"], false]]) {
    const editor = new Headless(kit.schema.doc(blocks.map(p))), end = editor.state.doc.contentSize - 1
    editor.dispatch(editor.state.tr({ origin: "command", time: 0 }).setSelection({ type: "text", anchor: 1, head: end }))
    assert.equal(markKeys["Mod-k"](editor.state, tr => editor.dispatch(tr)), linked, blocks.join("|"))
  }
})

const cpu = run => {
  const from = process.cpuUsage()
  run()
  const { user, system } = process.cpuUsage(from)
  return (user + system) / 1000
}

test("a change that moves nothing leaves a long history alone", () => {
  const p = text => kit.schema.node("paragraph", {}, text ? [kit.schema.text(text)] : [])
  const editor = new Headless(kit.schema.doc([p(""), p("尾")]))
  for (let i = 0; i < 6000; i++) editor.dispatch(editor.state.tr({ origin: "command", time: i, closeHistory: true }).insertText("字", 1))
  const marked = editor.state.tr({ origin: "command", time: 0, addToHistory: false }).addMark(1, 3, kit.schema.mark("strong"))
  const depth = editor.state.undoDepth
  const took = cpu(() => editor.dispatch(marked))
  assert.ok(took < 500, took + "ms")
  assert.equal(editor.state.undoDepth, depth)
})
