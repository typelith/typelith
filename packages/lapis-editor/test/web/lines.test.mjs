import { test } from "node:test"
import assert from "node:assert/strict"
import { editor, open, settle, window } from "./page.mjs"

const schema = editor.schema({ nodes: [
  { name: "doc", content: "block+" },
  { name: "code_block", group: "block", content: "text*", code: true },
  { name: "text", group: "inline" },
], marks: [] })
const doc = schema.doc([schema.node("code_block", {}, [schema.text("abc\ndef\nghi")])])

// The lines of a page without a layout are the lines of the text.
window.Selection.prototype.modify = function (alter, direction) {
  const { focusNode: node, focusOffset: at } = this, text = node.data
  const end = text.indexOf("\n", at)
  this.extend(node, direction === "forward" ? (end < 0 ? text.length : end) : text.lastIndexOf("\n", at - 1) + 1)
}

// Chrome 158 has these target ranges, though what it deletes by itself ends with the line.
for (const [name, inputType, at, range, want, caret] of [
  ["to its end", "deleteSoftLineForward", 6, [5, 9], "abc\nd\nghi", 6],
  ["to the end of the paragraph", "deleteHardLineForward", 6, [5, 9], "abc\nd\nghi", 6],
  ["to its start", "deleteSoftLineBackward", 7, [4, 6], "abc\nf\nghi", 5],
  ["to the start of the paragraph", "deleteHardLineBackward", 7, [2, 6], "abc\nf\nghi", 5],
  ["from its end, which takes the line break", "deleteSoftLineForward", 8, [7, 11], "abc\ndefghi", 8],
]) test("a line is deleted " + name, () => open(schema, doc, { type: "text", anchor: at, head: at }, async ({ view, dom, text }) => {
  const node = document.getSelection().anchorNode
  const e = new window.InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true })
  e.getTargetRanges = () => [{ startContainer: node, startOffset: range[0], endContainer: node, endOffset: range[1] }]
  dom.dispatchEvent(e)
  await settle()
  assert.ok(e.defaultPrevented)
  assert.equal(text(), want)
  assert.deepEqual(view.state.selection, { type: "text", anchor: caret, head: caret })
}))

test("a caret that the browser moved is not set again, as that can take it to the next line", () =>
  open(schema, doc, { type: "text", anchor: 1, head: 1 }, async ({ view }) => {
    const s = document.getSelection(), set = s.setBaseAndExtent
    let count = 0
    s.setBaseAndExtent = function (...args) { count++; set.apply(this, args) }
    s.collapse(s.anchorNode, 5)
    await settle()
    assert.deepEqual(view.state.selection, { type: "text", anchor: 6, head: 6 })
    assert.equal(count, 0)
    view.dispatch(view.state.tr({ origin: "command", time: 1 }).setSelection({ type: "text", anchor: 2, head: 2 }))
    await settle()
    assert.equal(s.anchorOffset, 1)
    assert.equal(count, 1)
  }))

test("the focus does not scroll: a document taller than the page would take what is above it out of view", () =>
  open(schema, doc, { type: "text", anchor: 1, head: 1 }, async ({ view, dom }) => {
    const seen = []
    dom.focus = options => { seen.push(options?.preventScroll) }
    view.focus()
    assert.deepEqual(seen, [true])
  }))
