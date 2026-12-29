import { test } from "node:test"
import assert from "node:assert/strict"
import { editor, open, settle, window } from "./page.mjs"

const schema = editor.schema({
  nodes: [
    { name: "doc", content: "block+" },
    { name: "paragraph", group: "block", content: "inline*" },
    { name: "text", group: "inline" },
  ],
  marks: [{ name: "strong" }, { name: "em" }],
})
const p = (...content) => schema.node("paragraph", {}, content)
const strong = text => schema.text(text, [schema.mark("strong")])

function transfer(dom, type, data = {}, files = []) {
  const event = new window.Event(type, { bubbles: true, cancelable: true })
  const board = { types: Object.keys(data), files, getData: k => data[k] ?? "", setData: (k, v) => (data[k] = v) }
  Object.assign(event, { clipboardData: board, dataTransfer: board, clientX: 0, clientY: 0 })
  dom.dispatchEvent(event)
  return event
}

test("clipboard and drag events in an embedded control belong to the control", () => {
  const doc = schema.doc([p(schema.text("abc"))]), selection = { type: "all" }
  return open(schema, doc, selection, async ({ view, dom, inputs }) => {
    const control = dom.appendChild(document.createElement("div"))
    view.control(control)
    const input = control.appendChild(document.createElement("input"))
    input.value = "mine"
    input.select()
    for (const type of ["cut", "copy", "paste", "dragstart", "dragover", "drop"]) {
      const data = { "text/plain": "mine" }
      const event = transfer(input, type, data)
      assert.equal(event.defaultPrevented, false, type)
      assert.deepEqual(data, { "text/plain": "mine" })
      assert.equal(view.state.doc, doc)
      assert.deepEqual(view.state.selection, selection)
    }
    assert.deepEqual(inputs, [])
  })
})

test("a file paste belongs to the selection at the event, even after another paragraph is selected", () => {
  const doc = schema.doc([p(schema.text("abc")), p(schema.text("def"))])
  return open(schema, doc, { type: "text", anchor: 1, head: 4 }, async ({ view, dom, text }) => {
    const file = Promise.withResolvers()
    transfer(dom, "paste", { "text/plain": "P" }, [{ arrayBuffer: () => file.promise }])
    assert.ok(view.select({ type: "text", anchor: 6, head: 9 }))
    await settle()
    file.resolve(new ArrayBuffer(1))
    await settle()
    assert.equal(text(), "P|def")
    assert.deepEqual(view.state.selection, { type: "text", anchor: 4, head: 7 })
  })
})

test("file pastes keep their order with text and a failed read refuses only its own paste", () => {
  return open(schema, schema.doc([p(schema.text("ab"))]), { type: "text", anchor: 2, head: 2 }, async ({ view, dom, text }) => {
    let refused = 0
    view.options.clipboard = { describe: data => data, refused: () => refused++ }
    const first = Promise.withResolvers(), second = Promise.withResolvers()
    transfer(dom, "paste", { "text/plain": "P" }, [{ arrayBuffer: () => first.promise }])
    transfer(dom, "paste", { "text/plain": "Q" }, [{ arrayBuffer: () => second.promise }])
    transfer(dom, "paste", { "text/plain": "R" })
    assert.equal(text(), "ab")
    second.reject(new Error("unreadable"))
    await settle()
    assert.equal(refused, 1)
    first.resolve(new ArrayBuffer(1))
    await settle()
    assert.equal(text(), "aPRb")
  })
})

test("a file drop follows its hit through an edit while the file is being read", t => {
  return open(schema, schema.doc([p(schema.text("ab"))]), { type: "text", anchor: 1, head: 1 }, async ({ view, dom, text }) => {
    const file = Promise.withResolvers()
    const hit = document.caretPositionFromPoint
    t.after(() => { document.caretPositionFromPoint = hit })
    document.caretPositionFromPoint = () => ({ offsetNode: dom.querySelector("[data-leaf]").firstChild, offset: 1 })
    transfer(dom, "drop", { "text/plain": "P" }, [{ arrayBuffer: () => file.promise }])
    assert.ok(view.dispatch(view.state.tr({ origin: "remote", time: 2 }).insertText("!", 1)))
    await settle()
    file.resolve(new ArrayBuffer(1))
    await settle()
    assert.equal(text(), "!aPb")
  })
})

test("new HTML beats cached text and a web copy keeps its own slice", () => {
  return open(schema, schema.doc([p(strong("X"))]), { type: "text", anchor: 1, head: 2 }, async ({ view, dom }) => {
    const received = [], own = {}
    view.options.clipboard = { describe: data => data, receive(data) {
      received.push(data)
      if (data.slice) return data
      return { ...data, slice: { openStart: 0, openEnd: 0, content: [schema.text("X", [schema.mark("em")]).toJSON()] } }
    } }
    transfer(dom, "copy", own)
    transfer(dom, "paste", { "text/plain": "X", "text/html": "<em>X</em>" })
    assert.equal(received.length, 1)
    assert.equal(received[0].html, "<em>X</em>")
    assert.equal(view.state.doc.child(0).child(0).marks[0].type, "em")
    await settle()
    transfer(dom, "paste", own)
    assert.ok(received[1].slice)
    assert.equal(view.state.doc.child(0).child(1).marks[0].type, "strong")
  })
})

// ED-17: a selection over several leaves is what the text of an input method replaces.
for (const [name, blocks, anchor, head, want] of [
  ["one leaf", [p(schema.text("abcd"))], 2, 4, "a你d"],
  ["two styles", [p(schema.text("ab"), strong("cd"))], 2, 4, "a你d"],
  ["two styles, selected backwards", [p(schema.text("ab"), strong("cd"))], 4, 2, "a你d"],
  ["two paragraphs", [p(schema.text("ab")), p(schema.text("cd"))], 2, 6, "a你d"],
]) test("a composition over " + name, () => {
  const doc = schema.doc(blocks), selection = { type: "text", anchor, head }
  return open(schema, doc, selection, async ({ view, inputs, dom, text }) => {
    const html = dom.innerHTML, before = text()
    const ime = (type, data) => dom.dispatchEvent(new window.CompositionEvent(type, { bubbles: true, data }))
    // As a browser: the selection goes, and the preedit is in its place.
    const compose = async data => {
      ime("compositionstart", "")
      ime("compositionupdate", data)
      const range = document.getSelection().getRangeAt(0)
      range.deleteContents()
      range.insertNode(document.createTextNode(data))
      await settle()
      assert.equal(text(), before, "a preedit is not in the document")
    }
    assert.equal(document.getSelection().isCollapsed, false, "the selection is in the page")

    await compose("ni")
    ime("compositionend", "")
    await settle()
    assert.equal(text(), before, "cancelled")
    assert.equal(dom.innerHTML, html)
    assert.deepEqual(view.state.selection, selection)
    assert.deepEqual(inputs, [])

    await compose("ni")
    ime("compositionend", "你")
    await settle()
    assert.equal(text(), want)
    assert.equal(dom.textContent, want)
    assert.deepEqual(inputs, [["text", "你"]], "one edit")
    assert.deepEqual(view.state.selection, { type: "text", anchor: 3, head: 3 })
    assert.ok(view.run(editor.commands.undo))
    assert.ok(view.state.doc.eq(doc))
    assert.deepEqual(view.state.selection, selection)
  })
})

test("a cut from a menu takes the text away only when the clipboard has it", t => {
  const saved = Object.getOwnPropertyDescriptor(navigator, "clipboard")
  t.after(() => saved ? Object.defineProperty(navigator, "clipboard", saved) : Reflect.deleteProperty(navigator, "clipboard"))
  return open(schema, schema.doc([p(schema.text("abcd"))]), { type: "text", anchor: 2, head: 4 }, async ({ view, text }) => {
    for (const [clipboard, want] of [
      [undefined, "abcd"], [{ writeText: () => Promise.reject(new Error("denied")) }, "abcd"], [{ writeText: async () => {} }, "ad"],
    ]) {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard })
      assert.ok(view.press("x"))
      await settle()
      assert.equal(text(), want)
    }
  })
})

test("running formatting commands while composing on web auto-commits the active composition", () => {
  return open(schema, schema.doc([p()]), { type: "text", anchor: 1, head: 1 }, async ({ view, dom, text }) => {
    const ime = (type, data) => dom.dispatchEvent(new window.CompositionEvent(type, { bubbles: true, data }))
    ime("compositionstart", "")
    ime("compositionupdate", "hello")
    const range = document.getSelection().getRangeAt(0)
    range.insertNode(document.createTextNode("hello"))
    await settle()
    assert.equal(view.composing, true)
    assert.equal(text(), "")
    assert.ok(view.run(editor.commands.toggleMark(schema.mark("strong"))))
    await settle()
    assert.equal(view.composing, false)
    assert.equal(text(), "hello")
    assert.deepEqual(view.state.storedMarks, [{ type: "strong" }])
  })
})
