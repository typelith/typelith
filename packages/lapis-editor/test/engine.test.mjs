import * as ts from "../../../tools/lib/typescript.mjs"
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { schema } from "../src/core/model.ts"
import { cursor } from "../src/core/transform.ts"
import { intent, key } from "../src/core/input.ts"
import { commands } from "../src/core/commands.ts"

// Give the real DocView deterministic refs without a display or native process.
const hooks = registerHooks({
  load(url, context, next) {
    if (!url.endsWith("/signals/core.ts")) return next(url, context)
    const source = ts.transpile(readFileSync(new URL(url), "utf8"), { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext }).outputText
    return { format: "module", shortCircuit: true, source }
  },
  resolve(name, context, next) {
    if (name === "@lapisui/core" || name === "@lapisui/core/bridge" || name === "@lapisui/core/edit-surface")
      return { shortCircuit: true, url: new URL("./memory-surface.mjs", import.meta.url).href }
    if (name === "@lapisui/core/signals")
      return { shortCircuit: true, url: new URL("../../lapis/src/signals/core.ts", import.meta.url).href }
    return next(name, context)
  },
})
const { MountedEditorView } = await import("../src/core/view.ts")
const suite = await import("@lapisui/editor/extensions")
const { composeExtensions, nativePlatform } = await import("../src/native/index.ts")
const { HeightIndex } = await import("../src/core/virtual.ts")
const { signal, effect, scope } = await import("../../lapis/src/signals/core.ts")
hooks.deregister()
const s = schema({
  nodes: [
    { name: "doc", content: "block+" },
    { name: "paragraph", content: "inline*", group: "block" },
    { name: "text", group: "inline" },
  ],
  marks: [{ name: "strong" }],
})
const p = text => s.node("paragraph", {}, text ? [s.text(text)] : [])
const create = (blocks, head, options) => new MountedEditorView({
  schema: s, doc: s.doc(blocks), selection: cursor(head), now: () => 1, ...options,
}, () => {}, nativePlatform)
const value = v => v.state.doc.textBetween(0, v.state.doc.contentSize, "\n", () => "")
const edit = (leaf, from, insert, seq, composition = 0) => ({ leaf, from, to: from, insert, seq, composition })
const batch = (leaf, offset, mutations, intents = []) => {
  const point = { leaf, offset }
  return { rev: 1, selection: { anchor: point, head: point }, composing: null, mutations, intents }
}
const enter = { kind: "key", key: "Enter", code: "Enter", mods: 0, seq: 2 }

test("pending pastes follow the original selection and never overwrite intervening typing or a refused destination", () => {
  let deliver, refused = 0, reject = false
  const clipboard = { read: (_, done) => { deliver = () => done({ text: "P", files: [] }) }, refused: () => refused++ }
  const plugins = [{ key: "filter", filterTransaction: change => !reject || change.meta.origin !== "command" }]
  const v = create([p("abcd"), p("one"), p("two")], 2, { clipboard, plugins })
  v.select(cursor(4, 2))
  v.pastes.start(true)
  assert.ok(v.handle({ type: "text", from: 2, to: 4, text: "X" }))
  deliver()
  assert.equal(value(v), "aXPd\none\ntwo")
  v.select(suite.blockSelection(v.state.doc, [6, 11]))
  v.pastes.start(false)
  assert.ok(v.dispatch(v.state.tr({ origin: "remote", time: 2 }).insertText("!", 1, 1)))
  deliver()
  assert.equal(value(v), "!aXPd\nP")
  v.select(cursor(1))
  v.pastes.start(true)
  v.select(cursor(2, 4))
  reject = true
  deliver()
  assert.equal(refused, 1)
  assert.equal(value(v), "!aXPd\nP")
  assert.deepEqual(v.state.selection, cursor(2, 4))
})

test("a paste cannot replace new typing inside the original selection", () => {
  let deliver, refused = 0
  const clipboard = { read: (_, done) => { deliver = done }, refused: () => refused++ }
  const v = create([p("abcde")], 2, { clipboard })
  assert.ok(v.select(cursor(2, 5)))
  assert.ok(v.pastes.start(true))
  assert.ok(v.select(cursor(3)))
  type(v, "X")
  deliver({ text: "P", files: [] })
  assert.equal(value(v), "abXcde")
  assert.equal(refused, 1)
  assert.deepEqual(v.state.selection, cursor(4))
})

function delayedPaste() {
  const reads = []
  let refused = 0
  const clipboard = { read: (_, done) => reads.push(text => done({ text, files: [] })), refused: () => refused++ }
  const v = create([p("abc")], 1, { clipboard })
  return { v, reads, result: () => [value(v), refused] }
}

test("typing in a selected block while paste waits keeps the edit and refuses the paste", () => {
  const { v, reads, result } = delayedPaste()
  assert.ok(v.select(suite.blockSelection(v.state.doc, [0])))
  v.pastes.start(false)
  assert.ok(v.select(cursor(2)))
  type(v, "X")
  reads[0]("P")
  assert.deepEqual(result(), ["aXbc", 1])
})

test("paste over everything cannot overwrite a remote edit or follow a partial local edit", () => {
  for (const origin of ["remote", "typing"]) {
    const { v, reads, result } = delayedPaste()
    assert.ok(v.select({ type: "all" }))
    v.pastes.start(false)
    assert.ok(v.dispatch(v.state.tr({ origin, time: 2 }).insertText("X", 2)))
    reads[0]("P")
    assert.deepEqual(result(), ["aXbc", 1], origin)
  }
})

test("what is typed while a paste over everything waits is kept", () => {
  const { v, reads, result } = delayedPaste()
  assert.ok(v.select({ type: "all" }))
  v.pastes.start(false)
  assert.ok(v.dispatch(v.state.tr({ origin: "typing", time: 2 }).insertText("X")))
  reads[0]("P")
  assert.deepEqual(result(), ["XP", 0])
})

test("a remote replacement or a change of marks loses a pending selection", () => {
  for (const change of [tr => tr.insertText("X", 2, 3), tr => tr.addMark(2, 3, { type: "strong" })]) {
    const { v, reads, result } = delayedPaste()
    v.select(cursor(2, 3))
    v.pastes.start(false)
    assert.ok(v.dispatch(change(v.state.tr({ origin: "remote", time: 2 }))))
    const before = v.state.doc
    reads[0]("P")
    assert.equal(v.state.doc, before)
    assert.equal(result()[1], 1)
  }
})

test("remote typing before and at either edge leaves the pending selection intact", () => {
  const { v, reads, result } = delayedPaste()
  v.select(cursor(3, 2))
  v.pastes.start(false)
  assert.ok(v.dispatch(v.state.tr({ origin: "remote", time: 2 }).insertText("!", 1).insertText("[", 3).insertText("]", 5)))
  reads[0]("P")
  assert.deepEqual(result(), ["!a[P]c", 0])
})

test("two pastes over one selection follow request order even when the second arrives first", () => {
  const { v, reads, result } = delayedPaste()
  v.select(cursor(2, 3))
  v.pastes.start(false)
  v.pastes.start(false)
  reads[1]("Q")
  assert.equal(value(v), "abc")
  reads[0]("P")
  assert.deepEqual(result(), ["aPQc", 0])
})

test("outside steps do not slice the 10,000 blocks held by a cut and a paste again", () => {
  const v = create(Array.from({ length: 10002 }, () => p("x")), 1, { viewport: 600, clipboard: { read() {} } })
  v.select(cursor(4, v.state.doc.contentSize - 4))
  const proto = Object.getPrototypeOf(v.state.doc), slice = proto.slice
  let copies = 0
  proto.slice = function (from, to, parents) {
    if (parents) copies++
    return slice.call(this, from, to, parents)
  }
  try {
    v.pastes.start(false)
    assert.ok(v.handle({ type: "cut", write: () => new Promise(() => {}) }))
    const registered = copies
    for (let i = 0; i < 5; i++)
      assert.ok(v.dispatch(v.state.tr({ origin: "remote", time: i }).insertText("!", 1)))
    assert.equal(copies, registered)
  } finally {
    proto.slice = slice
    v.destroy()
  }
})

test("a false host write cannot acknowledge a cut or populate the plain-text cache", () => {
  for (const clipboard of [undefined, { describe: data => data, write: (data, plain) => plain(data.text) }]) {
    const v = create([p("abc")], 1, { clipboard })
    assert.ok(v.select(cursor(1, 2)))
    v.host.writeText = () => false
    assert.ok(v.copy(true))
    assert.equal(value(v), "abc")
    assert.equal(v.clipboard, null)
  }
})

test("file-only paste passes the supplied files to receive without another read", () => {
  const files = [{ name: "image.png", mime: "image/png", bytes: new Uint8Array([1]) }]
  let received
  const clipboard = {
    read: () => assert.fail("unexpected clipboard read"),
    receive(data) { received = data.files; return null },
  }
  const v = create([p("")], 1, { clipboard })
  assert.ok(intent(v, { kind: "paste", items: [], files }))
  assert.deepEqual(received, files)
})

test("nodeClass preserves the leaf, block counter and boundary points", () => {
  const v = create([p("abc")], 4, { nodeClass: n => n.type })
  const { leaf } = v.docView.pointAtPos(4)
  v.host.emit(batch(leaf, 4, [edit(leaf, 3, "X")]))
  assert.equal(value(v), "abcX")
  assert.equal(v.stats.blocks, 1)
  assert.deepEqual(v.docView.pointAtPos(-1), { leaf, offset: 0 })
  assert.deepEqual(v.docView.pointAtPos(999), { leaf, offset: 4 })
})

test("retired ID accepts a second mutation until the successful retry", () => {
  const v = create([p("a")], 2, { nodeClass: n => String(n.contentSize) })
  const { leaf } = v.docView.pointAtPos(2)
  v.host.emit(batch(leaf, 2, [edit(leaf, 1, "b")]))
  assert.notEqual(v.docView.pointAtPos(2).leaf, leaf)
  const attempts = []
  v.host.commit = rev => (attempts.push(rev), rev === 2)
  v.host.flush = () => v.host.emit({ ...batch(leaf, 3, [edit(leaf, 2, "c")]), rev: 2 })
  v.sync()
  assert.deepEqual(attempts, [1, 2])
  assert.equal(value(v), "abc")
  assert.throws(() => v.docView.leafAt(leaf), /Detached/)
})

test("sequenced Enter precedes X, including a preceding mutation run", () => {
  for (const prefix of ["abc", "ab"]) {
    const v = create([p(prefix)], prefix.length + 1)
    const { leaf } = v.docView.pointAtPos(1)
    const mutations = prefix === "ab" ? [edit(leaf, 2, "c", 1)] : []
    v.host.emit(batch(leaf, 4, [...mutations, edit(leaf, 3, "X", 3)], [enter]))
    assert.equal(value(v), "abc\nX")
    assert.deepEqual(v.state.selection, cursor(7))
  }
})

test("soft line deletion crosses marks and word deletion stops at the caret", () => {
  const marked = s.node("paragraph", {}, [s.text("a"), s.text("bc", [s.mark("strong")]), s.text("de")])
  const v = create([marked], 5)
  assert.ok(intent(v, { kind: "beforeinput", inputType: "deleteSoftLineBackward", range: [v.docView.pointAtPos(1), v.docView.pointAtPos(5)] }))
  assert.equal(value(v), "e")
  for (const [direction, expected] of [["Backward", "lo"], ["Forward", "hel"]]) {
    const w = create([p("hello")], 4)
    assert.ok(intent(w, { kind: "beforeinput", inputType: "deleteWord" + direction }))
    assert.equal(value(w), expected)
  }
})

const change = (v, inputType, from, to, data) =>
  ({ kind: "beforeinput", inputType, range: [v.docView.pointAtPos(from), v.docView.pointAtPos(to)], ...(data === undefined ? {} : { data }) })
const emit = (v, ...intents) => {
  const { anchor, head } = v.state.selection
  v.host.emit({ ...batch(0, 0, [], intents.map((i, seq) => ({ ...i, seq }))),
    selection: { anchor: v.docView.pointAtPos(anchor), head: v.docView.pointAtPos(head) } })
}

test("a replacement changes its own range, whatever is selected", () => {
  const bold = [s.mark("strong")]
  const styled = s.node("paragraph", {}, [s.text("t"), s.text("eh", bold), s.text(" cat")])
  for (const block of [p("teh cat"), styled])
    for (const selection of [cursor(5, 8), cursor(8, 5), cursor(8)])
      for (const [data, want] of [["the", "the cat"], ["", " cat"], ["“", "“ cat"]]) {
        const v = create([block], 1, { selection })
        emit(v, change(v, "insertReplacementText", 1, 4, data))
        assert.equal(value(v), want)
        assert.deepEqual(v.state.selection, cursor(1 + data.length), "the caret is where the text went")
        assert.ok(v.run(commands.undo))
        assert.equal(value(v), "teh cat")
        assert.deepEqual(v.state.selection, selection)
      }
})

test("typed text that is empty deletes the selection, in one step", () => {
  const v = create([p("abc")], 1, { selection: cursor(2, 3) })
  emit(v, { kind: "beforeinput", inputType: "insertText", data: "", range: [v.docView.pointAtPos(2), v.docView.pointAtPos(3)] })
  assert.equal(value(v), "ac")
  assert.deepEqual(v.state.selection, cursor(2))
  assert.ok(v.run(commands.undo))
  assert.equal(value(v), "abc")
  assert.equal(v.run(commands.undo), false, "nothing else to take back")
})

test("the text on both sides of the caret goes in one batch, over the end of a block", () => {
  const v = create([p("ab"), p("cd")], 5)
  emit(v, change(v, "deleteSurroundingText", 5, 6), change(v, "deleteSurroundingText", 2, 5))
  assert.equal(value(v), "ad")
  assert.deepEqual(v.state.selection, cursor(2))
})

test("text that is deleted beside a selection leaves it, for the word that comes next", () => {
  for (const selection of [cursor(2, 6), cursor(6, 2), cursor(6)]) {
    const v = create([p("ab"), p("cd"), p("ef")], 1, { selection })
    emit(v, change(v, "deleteSurroundingText", 6, 10), change(v, "deleteSurroundingText", 1, 2))
    assert.equal(value(v), "b\ncf")
    assert.deepEqual(v.state.selection, cursor(selection.anchor - 1, selection.head - 1))
    if (selection.anchor !== selection.head) {
      emit(v, { kind: "beforeinput", inputType: "insertText", data: "X" })
      assert.equal(value(v), "Xf")
    }
  }
})

test("a replacement after typed text follows its word, and one whose place is gone is refused", () => {
  const typed = data => ({ kind: "beforeinput", inputType: "insertText", data })
  let v = create([p("teh")], 4)
  emit(v, typed(" "), change(v, "insertReplacementText", 1, 4, "the"))
  assert.equal(value(v), "the ")
  v = create([p("a"), p("teh")], 2)
  emit(v, enter, change(v, "insertReplacementText", 4, 7, "the"))
  assert.equal(value(v), "a\n\nthe")
  // The word is deleted by the edit before it.
  v = create([p("teh cat")], 1, { selection: cursor(1, 5) })
  emit(v, typed("x"), change(v, "insertReplacementText", 1, 4, "the"))
  assert.equal(value(v), "xcat")
  // A leaf that is not in the document, a leaf that is shorter, and no range at all.
  const { leaf } = v.docView.pointAtPos(1)
  emit(v, change(v, "insertReplacementText", 2, 5))
  assert.equal(value(v), "xcat", "a replacement that came without its text")
  for (const range of [[{ leaf: 9999, offset: 0 }, { leaf: 9999, offset: 1 }], [{ leaf, offset: 2 }, { leaf, offset: 40 }], undefined])
    for (const inputType of ["insertReplacementText", "deleteSurroundingText", "deleteSoftLineBackward", "deleteHardLineForward"]) {
      emit(v, { kind: "beforeinput", inputType, data: "no", range })
      assert.equal(value(v), "xcat")
    }
})

test("a line deletion takes the line it was given and not the lines beside it", () => {
  const code = create([p("abc\ndef\nghi")], 7)
  emit(code, change(code, "deleteSoftLineBackward", 5, 7))
  assert.equal(value(code), "abc\nf\nghi")
  emit(code, change(code, "deleteHardLineForward", 5, 6))
  assert.equal(value(code), "abc\n\nghi")
  // The caret is at that end of the line already: as Backspace and Delete there.
  emit(code, change(code, "deleteSoftLineBackward", 5, 5))
  assert.equal(value(code), "abc\nghi")
  // What was typed just before belongs to the line.
  const typed = create([p("abc\ndef")], 7)
  emit(typed, { kind: "beforeinput", inputType: "insertText", data: "x" }, change(typed, "deleteSoftLineBackward", 5, 7))
  assert.equal(value(typed), "abc\nf")
  // Only the end of the block before it.
  const blocks = create([p("ab"), p("cd")], 5)
  emit(blocks, change(blocks, "deleteHardLineBackward", 3, 5))
  assert.equal(value(blocks), "abcd")
  assert.deepEqual(blocks.state.selection, cursor(3))
})

test("later insertion shifts the first step into final block coordinates", () => {
  const v = create([p("a"), p("b"), p("c")], 1)
  const tr = v.state.tr({ origin: "typing", time: 1 })
  assert.ok(v.dispatch(tr.insertText("!", 8).insertText("long prefix", 1)))
  const last = v.docView.blocks.peek()[2]
  assert.equal(last.leaves[0].text.peek(), "c!")
  assert.equal(v.stats.examined, 5)
})

test("preedit follows plain input on another leaf and commits a moved caret", () => {
  const v = create([p("a"), p("b")], 2)
  const a = v.docView.pointAtPos(1).leaf, b = v.docView.pointAtPos(4).leaf
  v.host.emit({ ...batch(b, 2, [edit(a, 1, "!", 1), edit(b, 1, "字", 2, 1)]),
    composing: { leaf: b, from: 1, to: 2 } })
  assert.equal(value(v), "a!\nb")
  v.host.emit({ ...batch(a, 0, []), rev: 2 })
  assert.equal(value(v), "a!\nb字")
  assert.deepEqual(v.state.selection, cursor(1))
})

test("equivalent decorations retain their leaves across an earlier edit", () => {
  const v = create([p("a"), p("abc")], 2, { plugins: [{
    key: "highlight", decorations: state => {
      const from = state.doc.child(0).nodeSize + 1
      return [{ type: "inline", from, to: from + 1, className: "bold" }]
    },
  }] })
  const before = v.docView.pointAtPos(4)
  v.host.emit(batch(v.docView.pointAtPos(1).leaf, 2, [edit(v.docView.pointAtPos(1).leaf, 1, "!")]))
  assert.deepEqual(v.docView.pointAtPos(5), before)
  assert.equal(v.stats.blocks, 2)
})

test("explicit replacement range, history publication and distinct shortcut modifiers", () => {
  const seen = []
  const v = create([p("hello")], 1, { plugins: [{
    key: "keys", handleInput: (_, input) => { if (input.type === "key") seen.push(input.modifiers) },
  }] })
  const range = [v.docView.pointAtPos(2), v.docView.pointAtPos(5)]
  assert.ok(intent(v, { kind: "beforeinput", inputType: "insertCompositionText", range, data: "i" }))
  assert.equal(value(v), "hio")
  assert.deepEqual(v.host.history, [true, false])
  assert.ok(v.run(commands.undo))
  assert.equal(key(v, "y", "KeyY", 9), false)
  assert.deepEqual(v.host.history, [false, true])
  key(v, "q", "KeyQ", 2)
  assert.deepEqual(seen, [["Shift", "Mod", "Meta"], ["Mod", "Control"]])
  // A layout without Latin letters: the shortcut is that of the key, as in the browser.
  key(v, "я", "KeyZ", 3)
  assert.equal(value(v), "hio", "Ctrl+Shift+Z redoes")
  key(v, "я", "KeyZ", 2)
  assert.equal(value(v), "hello", "Ctrl+Z undoes")
  assert.equal(key(v, "я", "KeyZ", 0), false, "without Ctrl it is a letter")
})

test("legacy batches apply mutations before intents", () => {
  const v = create([p("a")], 2)
  const { leaf } = v.docView.pointAtPos(1)
  v.host.emit(batch(leaf, 2, [edit(leaf, 1, "b")], [{ ...enter, seq: undefined }]))
  assert.equal(value(v), "ab\n")
})

test("commit retries are bounded and rejected selections stay unsent", () => {
  const v = create([p("a")], 2)
  let commits = 0, flushes = 0
  v.host.commit = () => { commits++; return false }
  v.host.flush = () => { flushes++; v.sync() }
  v.sync()
  assert.deepEqual([commits, flushes], [3, 2])
  v.host.commit = () => true
  v.host.setSelection = () => false
  v.sync()
  assert.equal(v.sent, null)
  v.host.setSelection = () => true
  v.sync()
  assert.deepEqual(v.sent.head, v.docView.pointAtPos(2))
})

test("a commit waits for text that the batch has not put in its element yet", () => {
  const v = create([p("ab")], 3)
  const { leaf } = v.docView.pointAtPos(1)
  const block = v.docView.blocks.peek()[0]
  const text = block.children.peek()[0].children[0].children
  assert.equal(text(), "ab")
  v.mounted = true
  let commits = 0
  v.host.commit = () => { commits++; return true }
  v.host.scrollIntoView = () => {}
  assert.ok(v.dispatch(v.state.tr({ origin: "undo", time: 0 }).insertText("cd", 3)))
  v.sync()
  assert.equal(commits, 0)
  assert.equal(text(), "abcd")
  v.sync()
  assert.equal(commits, 1)
  assert.deepEqual(v.sent.head, { leaf, offset: 4 })
})

test("scrolling to a place that is about to be drawn anew waits for the new leaf", () => {
  let lit = false
  const v = create([p("one word")], 6, { plugins: [{ key: "found", decorations: () => lit ? [{ type: "inline", from: 5, to: 9, className: "lit" }] : [] }] })
  v.mounted = true
  v.sync()
  const calls = []
  v.host.scrollIntoView = point => calls.push(point)
  v.dispatch(v.state.tr({ origin: "command", time: 0 }).setSelection(cursor(7)))
  v.sync()
  lit = true
  v.refresh()
  v.scrollIntoView()
  v.sync()
  assert.equal(calls.length, 1)
  assert.ok(v.docView.shows(calls[0].leaf))
  assert.deepEqual(calls[0], v.docView.pointAtPos(7))
})

test("mounted view uses root origin before layout and scrolls after input", () => {
  const v = create([p("a")], 2)
  const { leaf } = v.docView.pointAtPos(1)
  v.mounted = true
  assert.deepEqual(v.coordsAtPos(0), { left: 3, top: 4, right: 3, bottom: 4 })
  const calls = []
  v.host.scrollIntoView = point => calls.push(point)
  v.host.emit(batch(leaf, 2, [edit(leaf, 1, "b")]))
  v.sync()
  assert.deepEqual(calls, [{ leaf, offset: 2 }])
  // A shorter window follows the caret only if it was on screen.
  v.host.hasFocus = () => true
  v.host.caretRect = () => ({ x: 0, y: 500, width: 0, height: 20 })
  const resized = (...sizes) => { calls.length = 1; for (const [top, height] of sizes) v.setViewport(top, height); v.sync(); return calls.length - 1 }
  assert.equal(resized([0, 600], [0, 400]), 1)
  assert.equal(resized([600, 600], [600, 400]), 0)
  assert.equal(resized([0, 700]), 0)
  calls.length = 1
  // Any edit that moves the caret brings it into view; one that does not leaves the page still.
  const quiet = origin => v.dispatch(v.state.tr({ origin, time: 0 }).addMark(1, 2, s.mark("strong")))
  quiet("command")
  v.sync()
  assert.equal(calls.length, 1)
  const tr = v.state.tr({ origin: "command", time: 0 }).insertText("c", 3, 3)
  v.dispatch(tr.setSelection(cursor(4)))
  v.sync()
  assert.equal(calls.length, 2)
  calls.length = 1
  v.bindKey("k", 8, true)
  v.host.bindKey = (...args) => calls.push(args)
  v.bindKey("k", 8, true)
  assert.deepEqual(calls[1], ["k", 8, true])
})

test("mounting many leaves at once does not look at all of them for each", () => {
  const count = 600, v = create(Array.from({ length: count }, (_, i) => p("text " + i)), 1)
  const leaves = v.docView.blocks.peek().flatMap(b => b.leaves)
  let read = 0
  for (const leaf of leaves) {
    let id = 0
    Object.defineProperty(leaf, "id", { get: () => (read++, id), set: value => { id = value } })
  }
  v.mounted = true
  v.dirty = false
  leaves.forEach((leaf, i) => {
    assert.equal(v.dirty, false, "all " + count + " have to be there, and " + i + " are")
    leaf.child.ref({})
  })
  assert.equal(v.dirty, true)
  assert.ok(read < count * 10, read + " reads for " + count + " leaves")
})

test("10k variable blocks preserve old paths and offsets through inserts and replacements", () => {
  const nodes = Array.from({ length: 10000 }, (_, i) => p(String(i)))
  const doc = s.doc(nodes)
  const offsets = [0]
  for (const n of nodes) offsets.push(offsets.at(-1) + n.nodeSize)
  let seed = 73
  for (let k = 0; k < 1500; k++) {
    seed = (seed * 48271) % 2147483647
    const i = seed % nodes.length
    assert.equal(doc.child(i), nodes[i])
    assert.equal(doc.offset(i), offsets[i])
    assert.equal(doc.locate(offsets[i]), i)
    assert.equal(doc.locate(offsets[i + 1] - 1), i)
  }
  assert.equal(doc.locate(doc.contentSize), nodes.length)
  const v = create(nodes.slice(0, 1), 1, { doc })
  const tr = v.state.tr({ origin: "typing", time: 2 })
  tr.insertText("!", offsets[4096] + 1)
  assert.equal(tr.doc.child(4096).child(0).text, "!4096")
  assert.equal(tr.doc.offset(9999), offsets[9999] + 1)
  assert.equal(doc.child(4096).child(0).text, "4096")
  assert.equal(tr.doc.root.branches[0], doc.root.branches[0])
  const saved = tr.doc.child(4096)
  tr.replace(offsets[32], offsets[33], { content: [p("new").toJSON()], openStart: 0, openEnd: 0 })
  assert.equal(tr.doc.child(4096), saved)
  assert.equal(tr.doc.child(32).child(0).text, "new")
  assert.equal(tr.doc.child(9999), doc.child(9999))
  assert.equal(tr.doc.offset(9999), offsets[9999] + 2)
  v.destroy()
})

const standard = Object.entries(suite).filter(([name]) => name.endsWith("Extension")).map(([, make]) => make())
const bundle = composeExtensions([suite.paragraphExtension(), ...standard])
const model = bundle.schema
const para = () => model.node("paragraph")
function mount(node = para(), pos = 1, options = bundle) {
  return new MountedEditorView({ ...options, doc: options.schema.doc([node]), selection: cursor(pos), now: () => 12 }, () => {}, nativePlatform)
}
function type(v, text) {
  const from = v.state.selection.head
  assert.ok(v.handle({ type: "text", from, to: from, text, committedIME: false }))
}
function button(v, pos) {
  const root = v.docView.partAt(v.docView.blocks.peek()[0], pos).custom.instance.root
  assert.ok(root.children[1])
  return root.children[0]
}

test("standard rules, incremental task typing and interactive content slots", () => {
  for (const [input, name] of [["# ", "heading"], ["###### ", "heading"], ["\" ", "blockquote"], ["> ", "toggle_list"], ["+ ", "bullet_list"],
    ["- ", "bullet_list"], ["* ", "bullet_list"], ["1. ", "ordered_list"], ["---", "horizontal_rule"],
    ["```", "code_block"]]) {
    const v = mount()
    for (const c of input) type(v, c)
    const n = v.state.doc.child(0)
    assert.equal(n.type, name)
    if (name === "heading") {
      assert.equal(n.attrs.level, input.length - 1)
      assert.ok(key(v, "Enter", "Enter", 0))
      assert.equal(v.state.doc.child(1).type, "paragraph")
    }
    if (name === "code_block") {
      type(v, "# ")
      assert.equal(value(v), "# ")
    }
  }
  for (const input of [["- [ ] "], [..."- [x] "]]) {
    const v = mount()
    for (const c of input) type(v, c)
    assert.equal(v.state.doc.child(0).type, "task_list")
    const box = button(v, 1)
    const checked = input.length > 1
    assert.equal(box.children, checked ? "[✓]" : "[ ]")
    box.onClick()
    assert.equal(v.state.doc.child(0).child(0).attrs.checked, !checked)
  }
  const v = mount(model.node("callout", {}, [para()]), 2)
  for (const kind of ["tip", "warning", "note"]) {
    button(v, 0).onClick()
    assert.equal(v.state.doc.child(0).attrs.kind, kind)
  }
})

test("table and list navigation with extensions and plain fallback", () => {
  for (const options of [bundle, { schema: model }]) {
    const cell = model.node("table_cell")
    const v = mount(model.node("table", {}, [model.node("table_row", {}, [cell, cell])]), 3, options)
    assert.ok(key(v, "Tab", "Tab", 0))
    assert.equal(v.state.selection.head, 5)
    assert.ok(key(v, "Tab", "Tab", 0))
    assert.equal(v.state.doc.child(0).childCount, 2)
    assert.equal(v.state.selection.head, 9)
    assert.ok(key(v, "Tab", "Tab", 1))
    assert.equal(v.state.selection.head, 5)
    const item = model.node("list_item", {}, [para()])
    const list = mount(model.node("bullet_list", {}, [item, item]), 7, options)
    assert.ok(key(list, "Tab", "Tab", 0))
    assert.equal(list.state.doc.child(0).child(0).child(1).type, "bullet_list")
  }
  const t = mount(
    model.node("table", {}, [
      model.node("table_row", {}, [
        model.node("table_cell", {}, [model.text("A1")]),
        model.node("table_cell", {}, [model.text("B1")]),
      ]),
    ]),
    5,
    bundle,
  )
  assert.ok(key(t, "Enter", "Enter", 0))
  type(t, "A2")
  assert.equal(t.state.doc.child(0).child(0).child(0).child(1).type, "hard_break")
  assert.equal(t.state.doc.child(0).child(0).child(0).child(2).text, "A2")
  assert.ok(t.run(suite.insertTableColumn("after")))
  assert.equal(t.state.doc.child(0).child(0).childCount, 3)
  type(t, "M1")
  assert.equal(t.state.doc.child(0).child(0).child(1).textBetween(0, 2, "", () => ""), "M1")
  assert.ok(t.run(suite.insertTableRow("after")))
  assert.equal(t.state.doc.child(0).childCount, 2)
  assert.equal(t.state.doc.child(0).child(1).childCount, 3)
  type(t, "M2")
  assert.equal(t.state.doc.child(0).child(1).child(1).textBetween(0, 2, "", () => ""), "M2")
  assert.ok(t.run(suite.insertTableRow("before")))
  assert.equal(t.state.doc.child(0).childCount, 3)
  assert.ok(t.run(suite.deleteTableRow))
  assert.equal(t.state.doc.child(0).childCount, 2)
  assert.ok(t.run(suite.insertTableColumn("before")))
  assert.equal(t.state.doc.child(0).child(0).childCount, 4)
  assert.ok(t.run(suite.deleteTableColumn))
  assert.equal(t.state.doc.child(0).child(0).childCount, 3)
  const oneCol = mount(model.node("table", {}, [model.node("table_row", {}, [model.node("table_cell")])]), 3, bundle)
  assert.ok(oneCol.run(suite.deleteTableColumn))
  assert.equal(oneCol.state.doc.child(0).type, "paragraph")
  const oneRow = mount(model.node("table", {}, [model.node("table_row", {}, [model.node("table_cell")])]), 3, bundle)
  assert.ok(oneRow.run(suite.deleteTableRow))
  assert.equal(oneRow.state.doc.child(0).type, "paragraph")
})

test("priority, deduplication, normalized chords and guarded invalid commands", () => {
  const calls = []
  const ext = priority => ({ name: "x", priority, keymap: { "Mod-b": () => { calls.push(priority); return true } } })
  const options = composeExtensions([suite.paragraphExtension(), ext(0), ext(8)])
  const v = mount(options.schema.node("paragraph"), 1, options)
  assert.ok(key(v, "B", "KeyB", 8))
  assert.deepEqual(calls, [8])
  const before = v.state
  assert.equal(v.run(state => state.tr({ origin: "command", time: 1 }).delete(0, 2)), false)
  assert.equal(v.state, before)
})

test("height boundaries and virtual projection across 2k blocks", () => {
  const heights = new HeightIndex(3)
  ;[12, 22, 9].forEach((h, i) => heights.update(i, h))
  assert.equal(heights.prefixSum(2), 34)
  assert.equal(heights.indexAtOffset(34), 2)
  heights.update(0, 15)
  assert.equal(heights.totalHeight(), 46)
  assert.equal(heights.indexAtOffset(34), 1)
  const v = create(Array.from({ length: 2000 }, () => p("abc")), 1)
  const tree = v.docView
  v.setViewport(0, 600)
  assert.ok(tree.ids.size < 50)
  const caret = tree.pointAtPos(1), next = tree.pointAtPos(6)
  v.setViewport(25000, 600)
  assert.ok(tree.winStart > 500 && tree.ids.size < 60)
  assert.ok(!tree.ids.has(next.leaf))
  assert.ok(tree.ids.has(caret.leaf), "the caret keeps its paragraph")
  assert.ok(v.run(commands.selectAll))
  const all = tree.toSurface(v.state.selection)
  assert.equal(tree.posAtPoint(all.anchor), tree.winStart * 5 + 1)
  assert.equal(tree.posAtPoint(all.head), tree.winEnd * 5 - 1)
  assert.deepEqual(tree.toSurface(cursor(9999, 1)), { anchor: all.head, head: all.anchor })
  const shown = tree.winStart
  assert.ok(v.select(cursor(9001)))
  assert.equal(tree.winStart, shown, "nothing scrolls, so the page keeps what it shows")
  assert.ok(tree.ids.has(tree.pointAtPos(9001).leaf))
  assert.ok(tree.reveal(9001) && !tree.reveal(9001))
  assert.ok(tree.winStart <= 1800 && tree.winEnd > 1800)
  assert.equal(tree.posAtPoint(tree.toSurface(v.state.selection).head), 9001)
  v.setComposition(true)
  v.setViewport(0, 600)
  assert.ok(tree.winEnd > 1800)
  v.setComposition(false)
  v.setViewport(0, 0)
  assert.equal(tree.ids.size, 2000)
  v.setViewport(0, 600)
  assert.ok(v.select(cursor(1)))
  const tr = v.state.tr({ origin: "command", time: 3 })
  tr.replace(0, 0, { content: [p("xyz").toJSON()], openStart: 0, openEnd: 0 })
  assert.ok(v.dispatch(tr))
  for (const block of tree.blocks.peek()) assert.equal(block.node, v.state.doc.child(block.index))
  assert.equal(tree.retired.size, 0)
})

test("custom block defaults, lifecycle ordering, veto and class composition", () => {
  const events = []
  const hook = (name, priority) => ({
    name, priority, nodeClass: () => name, slashItems: [{ id: name, label: name, execute: () => true }],
    plugin: {
      key: name,
      init() { events.push("init " + name) },
      composition(_, active) { events.push(String(active) + " " + name) },
      filterTransaction(change) { return change.meta.origin !== "proposal" },
      applied() { events.push("apply " + name) },
      destroy() { events.push("destroy " + name) },
    },
  })
  const opts = composeExtensions([hook("low", 0), hook("high", 10), {
    name: "custom", nodes: [{ name: "body", group: "block", content: "inline*" }],
  }])
  const v = mount(opts.schema.node("body"), 1, opts)
  assert.equal(opts.nodeClass(v.state.doc.child(0)), "high low")
  assert.deepEqual(opts.slashItems.map(item => item.id), ["high", "low"])
  v.setComposition(true)
  v.setComposition(false)
  assert.equal(v.dispatch(v.state.tr({ origin: "proposal", time: 1 }).insertText("X")), false)
  assert.ok(v.run(commands.selectAll))
  assert.ok(v.dispatch(v.state.tr({ origin: "typing", time: 2 }).insertText("ok")))
  assert.equal(v.state.doc.child(0).type, "body")
  assert.equal(value(v), "ok")
  v.destroy()
  assert.deepEqual(events, ["init", "true", "false", "apply", "apply", "destroy"].flatMap(k => [k + " high", k + " low"]))
})

test("adjacent text coalesces across a chunk edge without changing the old document", () => {
  const nodes = Array.from({ length: 70 }, (_, i) => s.text("x", i % 2 ? [s.mark("strong")] : []))
  const block = s.node("paragraph", {}, nodes)
  const next = block.withChild(31, s.text("y"))
  assert.equal(next.childCount, 68)
  assert.equal(next.child(30).text, "xyx")
  assert.equal(block.child(31).text, "x")
  assert.equal(next.child(31), block.child(33))
  assert.throws(() => block.withChild(31, p("bad")), RangeError)
})

test("empty structural blocks exit safely with or without extensions", () => {
  for (const options of [bundle, { schema: model }]) {
    for (const t of ["callout", "blockquote"]) {
      const v = mount(model.node(t, {}, [para()]), 2, options)
      assert.ok(key(v, "Enter", "Enter", 0))
      assert.equal(v.state.doc.child(0).type, "paragraph")
    }
    const row = model.node("table_row", {}, [model.node("table_cell")])
    for (const node of [model.node("table", {}, [row]), model.node("code_block")]) {
      const v = mount(node, node.spec.code ? 1 : 3, options)
      assert.ok(key(v, "Backspace", "Backspace", 0))
      assert.equal(v.state.doc.child(0).type, "paragraph")
    }
    const filledRow = model.node("table_row", {}, [model.node("table_cell", {}, [model.text("格")])])
    const mixed = new MountedEditorView({
      ...options,
      doc: model.doc([model.node("table", {}, [filledRow]), model.node("horizontal_rule"), model.node("paragraph", {}, [model.text("尾")])]),
      selection: cursor(3),
      now: () => 12,
    }, () => {}, nativePlatform)
    assert.ok(mixed.run(commands.selectAll))
    const proj = mixed.docView.toSurface(mixed.state.selection)
    assert.ok(intent(mixed, { kind: "beforeinput", inputType: "deleteContentBackward", range: [proj.anchor, proj.head] }))
    assert.equal(mixed.state.doc.childCount, 1)
    assert.equal(mixed.state.doc.child(0).type, "paragraph")
    assert.equal(mixed.state.doc.child(0).contentSize, 0)
  }
})

test("a composition goes to the caret, also when its paragraph is scrolled out of the rendered window", () => {
  const texts = v => Array.from({ length: v.state.doc.childCount }, (_, i) => v.state.doc.child(i).textBetween(0, v.state.doc.child(i).contentSize, "", () => ""))
  const v = create(Array.from({ length: 200 }, (_, i) => p("p" + i)), 1)
  // The surface of the caret and its text, as the host sees it.
  const compose = (text, seq = 0) => {
    const at = v.docView.toSurface(v.state.selection).head
    v.host.emit(batch(at.leaf, at.offset + text.length, [edit(at.leaf, at.offset, text, seq, 1)]))
  }
  v.setViewport(0, 600)
  const caret = i => v.state.doc.offset(i) + v.state.doc.child(i).nodeSize - 1
  for (const [line, top] of [[0, 5000], [0, 99999], [199, 0], [100, 0], [100, 99999], [5, 0]]) {
    assert.ok(v.select(cursor(caret(line))))
    const want = texts(v)
    want[line] += "字"
    v.setViewport(top, 600)
    assert.ok(v.docView.blocks.peek().length < 80, "still a window")
    compose("字")
    assert.deepEqual(texts(v), want, "line " + line + " seen from " + top)
  }
  // A selection keeps both of its ends.
  assert.ok(v.select(cursor(v.state.doc.offset(3) + 1, caret(150))))
  v.setViewport(3000, 600)
  const { anchor, head } = v.docView.toSurface(v.state.selection)
  assert.equal(v.docView.posAtPoint(anchor), v.state.selection.anchor)
  assert.equal(v.docView.posAtPoint(head), v.state.selection.head)
  v.destroy()
})

test("a composition shows itself while it goes on: what is around it is rendered before, and each of its keys brings it into view", () => {
  const v = create(Array.from({ length: 200 }, (_, i) => p("p" + i)), 1), calls = []
  v.mounted = true
  v.host.scrollIntoView = point => calls.push(point)
  v.setViewport(0, 600)
  assert.ok(v.select(cursor(v.state.doc.offset(20) + 4)))
  v.sync()
  const drawn = i => v.docView.blocks.peek().some(b => b.index === i)
  for (const top of [900, 6000]) {
    calls.length = 0
    v.setViewport(top, 600)
    const at = v.docView.toSurface(v.state.selection).head
    const marked = (text, to) => ({ ...batch(at.leaf, at.offset + to, [edit(at.leaf, at.offset + to - 1, text, to, 1)]), composing: { leaf: at.leaf, from: at.offset, to: at.offset + to } })
    v.host.emit(marked("n", 1))
    v.sync()
    assert.deepEqual(calls, [{ leaf: at.leaf, offset: at.offset + 1 }])
    for (let i = 10; i < 30; i++) assert.ok(drawn(i), `block ${i} next to the composition, seen from ${top}`)
    v.setViewport(300, 600)
    v.host.emit(marked("i", 2))
    v.sync()
    assert.deepEqual(calls[1], { leaf: at.leaf, offset: at.offset + 2 })
    // The answer without a key of its own, such as a moved mark, leaves the page still.
    v.host.emit({ ...marked("", 2), mutations: [] })
    v.sync()
    assert.equal(calls.length, 2)
    v.host.emit({ ...batch(at.leaf, at.offset, [edit(at.leaf, at.offset, "", 3, 1, at.offset + 2)]), composing: null })
    v.sync()
    assert.equal(v.composing, false)
  }
  v.destroy()
})

// What a block renders: every node with its place, classes and text, and that its element shows exactly its items.
function rendered(v) {
  const leaf = l => [l.offset, l.length, l.atom ? "atom" : l.text.peek(), l.mounted ? "widget" : "", [l.names ?? []].flat(9).filter(Boolean).join(" ")]
  const part = p => {
    const container = p.node.spec.content && !p.node.isText && p.items.some(i => i.items)
    if (container && !p.custom) assert.deepEqual(p.slot.peek(), p.items.map(i => i.child))
    if (p.custom && p.node.spec.content) assert.deepEqual(p.custom.content.peek(), p.items.map(i => i.child))
    if (p.custom) assert.equal(p.custom.part, p)
    return [p.node.type, p.pos, p.node.nodeSize, [p.names].flat(9).filter(Boolean).join(" "), p.items.map(i => (i.items ? part(i) : leaf(i)))]
  }
  return v.docView.blocks.peek().map(b => {
    const flat = p => p.items.flatMap(i => (i.items ? flat(i) : [i]))
    const inner = flat(b.root)
    assert.deepEqual(b.leaves.filter(l => inner.includes(l)), inner)
    return part(b.root)
  })
}
const li = text => model.node("list_item", {}, [model.node("paragraph", {}, text ? [model.text(text)] : [])])
const marker = {
  key: "marker",
  decorations(state) {
    const out = []
    let n = 0
    state.doc.nodesBetween(0, state.doc.contentSize, (node, pos) => {
      if (node.type === "list_item") {
        out.push({ type: "widget", pos: pos + 1, side: -1, key: "m" + n++, render: () => null })
        if (n % 3 === 0) out.push({ type: "node", from: pos, to: pos + node.nodeSize, className: "third" })
      }
      return true
    })
    return out
  },
}

test("typing in a list item keeps the elements of every other item", () => {
  for (const count of [3, 300]) {
    const items = Array.from({ length: count }, (_, i) => li("item " + i))
    const at = items[0].nodeSize + 3
    const v = mount(model.node("bullet_list", {}, items), at, { ...bundle, plugins: [marker] })
    const root = v.docView.blocks.peek()[0].root
    const before = root.items.map(i => i.child), leaves = v.stats.leaves
    for (const c of "abcd") type(v, c)
    assert.deepEqual(rendered(v), rendered(mount(v.state.doc.child(0), at, { ...bundle, plugins: [marker] })))
    assert.equal(v.docView.blocks.peek()[0].root, root)
    root.items.forEach((item, i) => assert.equal(item.child, before[i]))
    assert.equal(v.stats.leaves - leaves, 4, "one leaf per letter, whatever the length of the list")
  }
})

// Every kind of container, with node views (tasks, callouts), widgets, decorated nodes and nesting.
const text = t => model.node("paragraph", {}, t ? [model.text(t)] : [])
const list = (type, items) => model.node(type, {}, items)
const cell = t => model.node("table_cell", {}, t ? [model.text(t)] : [])

const grid = rows => model.node("table", {}, rows.map(row => model.node("table_row", {}, row.map(cell))))
function gridData(rows = [["LEFT", "RIGHT"]]) {
  const table = grid(rows).toJSON()
  return { text: suite.tableText(table), files: [], slice: { content: [table], openStart: 0, openEnd: 0 } }
}
function waitingGrid(rows = [["", ""]], prefix = []) {
  const reads = []
  let refused = 0
  const clipboard = { read: (_, done) => reads.push(done), refused: () => refused++ }
  const doc = model.doc([...prefix, grid(rows)])
  const at = (r, c) => suite.cellStart(v.state.doc, v.state.doc.offset(prefix.length), r, c)
  const v = new MountedEditorView({ ...bundle, doc, clipboard, selection: cursor(doc.offset(prefix.length) + 3), now: () => 1 }, () => {}, nativePlatform)
  const result = () => [suite.tableText(v.state.doc.child(prefix.length).toJSON()), refused]
  return { v, at, reads, result }
}

test("a delayed grid keeps new typing in the second cell, reports refusal and lets the next paste through", () => {
  for (const queued of [false, true]) {
    const { v, at, reads, result } = waitingGrid()
    v.pastes.start(false)
    assert.ok(v.select(cursor(at(0, 1))))
    type(v, "X")
    const before = v.state.doc
    if (!queued) {
      reads[0](gridData())
      assert.deepEqual(result(), ["\tX", 1])
      assert.equal(v.state.doc, before)
    }
    v.pastes.start(false)
    reads[1]({ text: "!", files: [] })
    if (queued) reads[0](gridData())
    assert.deepEqual(result(), ["\tX!", 1])
    assert.deepEqual(v.state.selection, cursor(at(0, 1) + 2))
    assert.ok(v.run(commands.undo))
    assert.ok(v.state.doc.eq(before))
  }
})

test("a delayed grid protects a remote edit even beyond the selected rectangle", () => {
  for (const rectangle of [false, true]) {
    const { v, at, reads, result } = waitingGrid([["", ""], ["", ""]])
    if (rectangle) assert.ok(v.select(cursor(at(1, 0), at(0, 0))))
    v.pastes.start(false)
    assert.ok(v.dispatch(v.state.tr({ origin: "remote", time: 2 }).insertText("X", at(1, 1))))
    const before = v.state.doc
    reads[0](gridData([["a", "b"], ["c", "d"]]))
    assert.equal(v.state.doc, before)
    assert.deepEqual(result(), ["\t\n\tX", 1])
  }
})

test("a delayed grid leaves edits outside its footprint alone", () => {
  const { v, at, reads, result } = waitingGrid([["", ""], ["", ""]], [text("p"), grid([["q"]])])
  v.pastes.start(false)
  assert.ok(v.select(cursor(at(1, 0))))
  type(v, "X")
  const other = suite.cellStart(v.state.doc, v.state.doc.offset(1), 0, 0)
  assert.ok(v.dispatch(v.state.tr({ origin: "remote", time: 2 }).insertText("Y", other).insertText("Z", 1)))
  reads[0](gridData())
  assert.deepEqual(result(), ["LEFT\tRIGHT\nX\t", 0])
  assert.ok(v.state.doc.child(0).eq(text("Zp")))
  assert.ok(v.state.doc.child(1).eq(grid([["Yq"]])))
})

test("a delayed grid refuses a changed table layout, including an empty row inserted above", () => {
  for (const command of [suite.insertCells(0, "row", 0), suite.deleteCells(0, "column", 1),
    suite.moveCells(0, "row", 0, 1), suite.moveCells(0, "column", 0, 1)]) {
    const { v, reads, result } = waitingGrid([["", ""], ["", ""]])
    v.pastes.start(false)
    assert.ok(v.run(command))
    const before = v.state.doc
    reads[0](gridData())
    assert.equal(v.state.doc, before)
    assert.equal(result()[1], 1)
  }
})

test("a delayed grid can add its own rows and columns", () => {
  const { v, reads, result } = waitingGrid([["a"]])
  v.pastes.start(false)
  assert.ok(v.dispatch(v.state.tr({ origin: "remote", time: 2 }).insertText("a", 3, 4)))
  reads[0](gridData([["A", "B"], ["C", "D"]]))
  assert.deepEqual(result(), ["A\tB\nC\tD", 0])
})

test("a delayed text paste still inserts beside new typing in the same cell", () => {
  const { v, reads, result } = waitingGrid()
  v.pastes.start(false)
  type(v, "X")
  reads[0]({ text: "P", files: [] })
  assert.deepEqual(result(), ["PX\t", 0])
})

test("an earlier paste in a covered cell counts as an edit unless both requests had the same target", () => {
  for (const same of [false, true]) {
    const { v, at, reads, result } = waitingGrid()
    if (!same) assert.ok(v.select(cursor(at(0, 1))))
    v.pastes.start(false)
    assert.ok(v.select(cursor(at(0, 0))))
    v.pastes.start(false)
    reads[1](gridData())
    assert.deepEqual(result(), ["\t", 0])
    reads[0]({ text: "P", files: [] })
    assert.deepEqual(result(), same ? ["LEFT\tRIGHT", 0] : ["\tP", 1])
  }
})

test("two requests at one caret still protect other edits made before the first answer", () => {
  for (const row of [0, 1]) {
    const { v, at, reads, result } = waitingGrid([["", ""], ["", ""]])
    v.pastes.start(false)
    v.pastes.start(false)
    assert.ok(v.dispatch(v.state.tr({ origin: "remote", time: 2 }).insertText("X", at(row, 1))))
    reads[0]({ text: "P", files: [] })
    reads[1](gridData())
    assert.deepEqual(result(), row ? ["LEFT\tRIGHT\n\tX", 0] : ["P\tX\n\t", 1])
  }
})

test("a pending paste or cut cannot acquire a neighbouring rule", async () => {
  let deliver, finish
  const rule = model.node("horizontal_rule")
  const clipboard = { read: (_, done) => { deliver = done } }
  const v = new MountedEditorView({ ...bundle, doc: model.doc([text("a"), rule, text("z")]), clipboard, now: () => 1 }, () => {}, nativePlatform)
  assert.ok(v.select(suite.blockSelection(v.state.doc, [0])))
  assert.ok(v.pastes.start(false))
  type(v, "X")
  const before = v.state.doc
  deliver({ text: "P", files: [], slice: { content: [text("P").toJSON()], openStart: 0, openEnd: 0 } })
  assert.equal(v.state.doc, before)
  assert.equal(v.state.doc.child(1).type, "horizontal_rule")

  const cut = new MountedEditorView({ ...bundle, doc: model.doc([rule, rule]), selection: { type: "node", anchor: 0 }, now: () => 1 }, () => {}, nativePlatform)
  assert.ok(cut.handle({ type: "cut", write: () => new Promise(done => { finish = done }) }))
  assert.ok(cut.dispatch(cut.state.tr({ origin: "remote", time: 2 }).delete(0, 1)))
  finish(true)
  await Promise.resolve()
  assert.ok(cut.state.doc.eq(model.doc([rule])))
})
const documents = {
  list: () => list("bullet_list", [li("one"), li(""), model.node("list_item", {}, [para(), list("ordered_list", [li("x"), li("yy"), li("")])]), li("four")]),
  "three levels": () => list("bullet_list", [li("a"), model.node("list_item", {}, [text("b"),
    list("bullet_list", [li("c"), model.node("list_item", {}, [text("d"), list("bullet_list", [li("e"), li("f")])])])]), li("g")]),
  tasks: () => list("task_list", [["one", false], ["", true], ["three", false]].map(([t, checked]) => model.node("task_item", { checked }, [text(t)]))),
  toggles: () => list("toggle_list", [["one", true], ["two", false], ["", true]].map(([t, open]) => model.node("toggle_item", { open }, [text(t), text("in"), list("bullet_list", [li("x")])]))),
  callout: () => model.node("callout", {}, [text("in"), list("task_list", [model.node("task_item", {}, [text("t")])]), text("")]),
  table: () => model.node("table", {}, Array.from({ length: 4 }, (_, r) => model.node("table_row", {}, Array.from({ length: 3 }, (_, c) => cell(r % 2 ? "" : "c" + r + c))))),
  runs: () => model.node("callout", {}, [model.node("paragraph", {}, [model.text("ab"), model.text("cd", [model.mark("strong")]), model.node("hard_break"),
    model.node("hard_break"), model.text("ef", [model.mark("em")]), model.node("hard_break")]), model.node("paragraph", {}, [model.node("hard_break"), model.text("g")])]),
  quote: () => model.node("blockquote", {}, [text("q"), list("bullet_list", [li("r"), li("s")]), text("t")]),
}

test("typing in a paragraph of many runs keeps the elements of all of them", () => {
  const doc = model.doc([model.node("paragraph", {}, Array.from({ length: 60 }, (_, i) => i % 2 ? model.node("hard_break") : model.text("t" + i, i % 4 ? [model.mark("strong")] : [])))])
  const make = doc => new MountedEditorView({ ...bundle, doc, selection: cursor(2), now: () => 1 }, () => {}, nativePlatform)
  const v = make(doc)
  const root = v.docView.blocks.peek()[0].root, before = root.items.slice()
  for (const letter of ["a", "b"]) type(v, letter)
  assert.equal(root, v.docView.blocks.peek()[0].root)
  assert.ok(root.items.every((item, i) => item === before[i]))
  assert.equal(root.items[0].text.peek(), "tab0")
  assert.deepEqual(rendered(v), rendered(make(v.state.doc)))
})

// A paragraph, a cell, an item, a quote and a fold that hold line breaks, a formula and marks; decorations that cover them whole.
const chips = composeExtensions([suite.paragraphExtension(), ...standard, { name: "chip", nodes: [{ name: "chip", group: "inline", atom: true, attrs: { n: { kind: "number", default: 0 } } }],
  nodeViews: { chip: () => ({ root: null, update: () => true }) } }])
const inline = () => [chips.schema.text("ab"), chips.schema.node("hard_break"), chips.schema.text("cd", [chips.schema.mark("strong")]), chips.schema.node("chip", { n: 1 }), chips.schema.node("hard_break")]
const holders = {
  paragraph: () => chips.schema.node("paragraph", {}, inline()),
  heading: () => chips.schema.node("heading", {}, inline()),
  item: () => chips.schema.node("bullet_list", {}, [chips.schema.node("list_item", {}, [chips.schema.node("paragraph", {}, inline())]), chips.schema.node("list_item", {}, [chips.schema.node("paragraph")])]),
  task: () => chips.schema.node("task_list", {}, [chips.schema.node("task_item", {}, [chips.schema.node("paragraph", {}, inline())])]),
  fold: () => chips.schema.node("toggle_list", {}, [chips.schema.node("toggle_item", {}, [chips.schema.node("paragraph", {}, inline()), chips.schema.node("paragraph", {}, inline())])]),
  quote: () => chips.schema.node("blockquote", {}, [chips.schema.node("paragraph", {}, inline()), chips.schema.node("paragraph")]),
  table: () => chips.schema.node("table", {}, Array.from({ length: 2 }, () => chips.schema.node("table_row", {}, [chips.schema.node("table_cell", {}, inline()), chips.schema.node("table_cell")]))),
}
/** Marks all of every row, item and block, as the first row of a table, a find and a selection of blocks do. */
const covers = {
  key: "covers",
  decorations(state) {
    const out = []
    state.doc.nodesBetween(0, state.doc.contentSize, (node, pos) => {
      if (["table_row", "list_item", "paragraph"].includes(node.type)) out.push({ type: "node", from: pos, to: pos + node.nodeSize, className: "row" })
      if (node.type === "hard_break" && pos % 2) out.push({ type: "inline", from: pos - 1, to: pos + 2, className: "found" })
      return true
    })
    return out
  },
}
const flat = doc => doc.textBetween(0, doc.contentSize, "|", n => (n.type === "hard_break" ? "⏎" : "*"))
const open = (doc, head, plugins, errors) => new MountedEditorView({ ...chips, plugins, doc, selection: cursor(head), now: () => 1, onError: e => errors.push(e) }, () => {}, nativePlatform)

test("line breaks, formulas and marks edited at random render what a new view of them does", () => {
  // The gate runs the same edits every time; the daily run gives a seed of its own, which a failure names.
  const first = Number(process.env.LAPIS_EDITOR_SEED ?? 5), rounds = Number(process.env.LAPIS_EDITOR_ROUNDS ?? 20)
  let seed = first
  const rnd = n => (seed = (seed * 48271) % 2147483647) % n
  for (const plugins of [[], [covers]]) for (const [name, make] of Object.entries(holders)) for (let round = 0; round < rounds; round++) {
    const errors = []
    const v = open(chips.schema.doc([chips.schema.node("paragraph"), make()]), 1, plugins, errors)
    for (let step = 0; step < 30; step++) {
      const texts = []
      v.state.doc.nodesBetween(0, v.state.doc.contentSize, (n, pos) => {
        if (n.spec.content === "inline*") texts.push([pos + 1, pos + 1 + n.contentSize])
        return true
      })
      const [from, to] = texts[rnd(texts.length)], a = from + rnd(to - from + 1)
      v.select(cursor(a, rnd(4) ? a : from + rnd(to - from + 1)))
      const what = rnd(9)
      if (what < 3) {
        // As the host reports it: a letter in the element the caret is shown in. The document alone says where it belongs.
        v.select(cursor(a))
        const letter = "abc"[what], at = v.docView.toSurface(v.state.selection).head
        const want = v.state.tr({ origin: "typing", time: 1 }).insertText(letter).doc
        v.host.emit(batch(at.leaf, at.offset + 1, [edit(at.leaf, at.offset, letter, 0)]))
        assert.equal(flat(v.state.doc), flat(want), "seed " + first + ", " + name + ", round " + round + ", step " + step)
      } else if (what === 3) v.run(commands.insertNode(chips.schema.node("hard_break")))
      else if (what === 4) v.run(commands.insertNode(chips.schema.node("chip", { n: step })))
      else if (what === 5) v.run(commands.toggleMark("strong"))
      else if (what === 6) v.run(commands.undo)
      else key(v, ...[["Enter", "Enter", 0], ["Backspace", "Backspace", 0]][what - 7])
      const at = "seed " + first + ", " + name + ", round " + round + ", step " + step
      // Kept parts and a rendering from nothing, also of the document as it is saved and read again.
      const saved = chips.schema.parse(JSON.parse(JSON.stringify(v.state.doc.toJSON())))
      assert.deepEqual(rendered(v), rendered(open(saved, 1, plugins, errors)), at)
      assert.deepEqual(errors, [], at)
    }
  }
})

/** Types as the host reports it: into the element the caret is shown in. */
function letters(v, text) {
  for (const c of text) {
    const at = v.docView.toSurface(v.state.selection).head
    v.host.emit(batch(at.leaf, at.offset + 1, [edit(at.leaf, at.offset, c, 0)]))
  }
}

test("line breaks in the first row of a table stay in their cell, once each", () => {
  const cell = () => chips.schema.node("table_cell"), row = () => chips.schema.node("table_row", {}, [cell(), cell(), cell()])
  const cells = v => {
    const out = []
    v.state.doc.nodesBetween(0, v.state.doc.contentSize, n => (n.type !== "table_cell" || out.push(flat(n)), true))
    return out
  }
  const run = (...steps) => {
    const errors = [], v = open(chips.schema.doc([chips.schema.node("table", {}, [row(), row()])]), 3, [...(chips.plugins ?? []), covers], errors)
    for (const s of steps) typeof s === "string" ? letters(v, s) : typeof s === "function" ? s(v) : key(v, s[0], s[0], s[1] ?? 0)
    assert.deepEqual(errors, [])
    assert.deepEqual(rendered(v), rendered(open(chips.schema.parse(v.state.doc.toJSON()), 3, [covers], errors)))
    return cells(v)
  }
  const left = v => v.select(cursor(v.state.selection.head - 1))
  assert.deepEqual(run(["Tab"], "b1", ["Enter", 1], "b2"), ["", "b1⏎b2", "", "", "", ""])
  assert.deepEqual(run(["Tab"], "b1", ["Enter"], v => v.select(cursor(v.state.selection.head)), "b2"), ["", "b1⏎b2", "", "", "", ""])
  assert.deepEqual(run("one", ["Enter"], "two", ["Tab"], "Hello", left, left, left, ["Enter"], "zz"), ["one⏎two", "He⏎zzllo", "", "", "", ""])
})

test("a change that was made is made once, whoever fails afterwards", () => {
  const errors = []
  const plugin = { key: "after", applied() { throw new RangeError("child index") } }
  for (const [mods, make] of [[1, holders.paragraph], [0, holders.table], [1, holders.table]]) {
    const v = open(chips.schema.doc([chips.schema.node("paragraph"), make()]), make === holders.table ? 5 : 3, [...(chips.plugins ?? []), plugin], errors)
    const before = flat(v.state.doc)
    assert.ok(key(v, "Enter", "Enter", mods))
    assert.equal(flat(v.state.doc).length, before.length + 1, "one line break")
  }
  assert.equal(errors.length, 3)
})

test("what follows a signal that a plugin sets sees the document as it is drawn now", () => {
  // A bar beside the selection: it measures as soon as the plugin tells it where the caret is.
  const errors = [], seen = [], caret = signal(-1)
  const plugin = { key: "bar", applied(_, state) { caret.value = state.selection.head } }
  const v = create([p("a"), p("b"), p("c")], 1, { plugins: [plugin], onError: error => errors.push(error.message) })
  const bar = scope()
  bar.run(() => effect(() => {
    if (caret.value < 0) return
    const { leaf, offset } = v.docView.pointAtPos(caret.value)
    seen.push([v.docView.shows(leaf), v.docView.leafAt(leaf).text.peek(), offset])
  }))
  assert.ok(v.dispatch(v.state.tr({ origin: "command", time: 1 }).insertText("longer", 2, 7).setSelection(cursor(8))))
  assert.equal(value(v), "alongerc")
  assert.deepEqual(errors, [])
  assert.deepEqual(seen, [[true, "alongerc", 7]])
  bar.dispose()
})

test("a block that cannot be drawn does not take the others with it", () => {
  const errors = [], bad = new Set(["boom"])
  const plugin = { key: "bad", decorations: state => {
    const out = []
    state.doc.nodesBetween(0, state.doc.contentSize, (n, pos) => {
      if (bad.has(n.text)) out.push({ type: "widget", pos, side: -1, key: "w" + pos, render: () => { throw new Error("boom") } })
      return true
    })
    return out
  } }
  const paragraph = t => chips.schema.node("paragraph", {}, [chips.schema.text(t)])
  const doc = chips.schema.doc([paragraph("one"), paragraph("boom"), paragraph("three")])
  const v = open(doc, 1, [plugin], errors)
  const [one, broken, three] = v.docView.blocks.peek()
  assert.ok(errors.length > 0)
  assert.equal(broken.root, undefined)
  assert.deepEqual(broken.leaves.map(l => [l.offset, l.length, l.atom]), [[0, 6, true]])
  type(v, "x")
  assert.equal(one.root.items[0].text.peek(), "xone")
  assert.equal(three.root.items[0].text.peek(), "three")
  assert.ok(v.state.doc.child(1).eq(doc.child(1)), "its content stays")
  // It can be selected and copied whole, and keys do not reach it.
  assert.ok(v.select({ type: "node", anchor: v.state.doc.offset(1) }))
  assert.deepEqual(v.docView.toSurface(v.state.selection), { node: broken.leaves[0].id })
  let copied
  assert.ok(v.handle({ type: "copy", write: data => { copied = data } }))
  assert.equal(copied.text, "boom")
  assert.deepEqual(copied.slice.content, [doc.child(1).toJSON()])
  const kept = v.state.doc
  for (const k of ["Backspace", "Delete", "Enter"]) key(v, k, k, 0)
  type(v, "y")
  assert.equal(v.state.doc, kept)
  for (const [at, k] of [[kept.offset(2) + 1, "Backspace"], [kept.offset(1) - 1, "Delete"]]) {
    v.select(cursor(at))
    key(v, k, k, 0)
    assert.equal(v.state.doc, kept, k)
    assert.deepEqual(v.state.selection, { type: "node", anchor: kept.offset(1) })
  }
  // It is drawn again when it can be.
  bad.clear()
  v.select(cursor(v.state.doc.offset(2) - 1))
  type(v, "!")
  assert.equal(v.docView.blocks.peek()[1].root.items[0].text.peek(), "boom!")
  assert.deepEqual(rendered(v), rendered(open(v.state.doc, 1, [plugin], errors)))
  // Alone in its document, and a plugin that fails altogether.
  bad.add("boom")
  const alone = open(chips.schema.doc([paragraph("boom")]), 1, [plugin, { key: "worse", decorations() { throw new Error("worse") } }], errors)
  assert.ok("node" in alone.docView.toSurface(alone.state.selection))
})

test("containers edited at random render what a new view of them does", () => {
  let seed = 11
  const rnd = n => (seed = (seed * 48271) % 2147483647) % n
  for (const [name, make] of Object.entries(documents)) for (let round = 0; round < 25; round++) {
    const doc = model.doc([text("before"), make(), text("after")])
    const v = new MountedEditorView({ ...bundle, plugins: [marker], doc, selection: cursor(1), now: () => 1 }, () => {}, nativePlatform)
    for (let step = 0; step < 30; step++) {
      const doc = v.state.doc, texts = [], tasks = []
      doc.nodesBetween(0, doc.contentSize, (n, pos) => {
        if (n.type === "paragraph" || n.type === "table_cell") texts.push([pos + 1, pos + 1 + n.contentSize])
        if (n.type === "task_item") tasks.push([pos, n])
        return true
      })
      const [from, to] = texts[rnd(texts.length)]
      v.select(cursor(from + rnd(to - from + 1)))
      const what = rnd(8)
      if (what < 3) type(v, "abc"[what])
      else if (what === 7) {
        if (tasks.length) {
          const [pos, n] = tasks[rnd(tasks.length)]
          v.run(commands.setNodeAttr(pos, "checked", !n.attrs.checked))
        }
      } else if (what === 3 && rnd(2)) v.run(commands.toggleMark("strong"))
      else key(v, ...[["Enter", "Enter", 0], ["Backspace", "Backspace", 0], ["Tab", "Tab", 0], ["Tab", "Tab", 1]][what - 3])
      if (rnd(9) === 0) v.refresh()
      const fresh = new MountedEditorView({ ...bundle, plugins: [marker], doc: v.state.doc, selection: v.state.selection, now: () => 1 }, () => {}, nativePlatform)
      assert.deepEqual(rendered(v), rendered(fresh), name + ", round " + round + ", step " + step)
      assert.deepEqual(v.docView.blocks.peek().flatMap(b => b.leaves.map(l => l.offset)), fresh.docView.blocks.peek().flatMap(b => b.leaves.map(l => l.offset)))
    }
  }
})

test("deletions by word and line stop at a line break", () => {
  const br = () => chips.schema.node("hard_break")
  const doc = () => chips.schema.doc([chips.schema.node("paragraph", {}, [chips.schema.text("one two"), br(), chips.schema.text("three four")])])
  const after = (pos, inputType, ...line) => {
    const v = open(doc(), pos, [], [])
    const range = line.length ? { range: line.map(at => v.docView.pointAtPos(at)) } : {}
    assert.ok(intent(v, { kind: "beforeinput", inputType, ...range }))
    return flat(v.state.doc)
  }
  assert.equal(after(14, "deleteSoftLineBackward", 9, 14), "one two⏎ four")
  assert.equal(after(9, "deleteSoftLineBackward", 9, 9), "one twothree four")
  assert.equal(after(5, "deleteSoftLineForward", 5, 8), "one ⏎three four")
  assert.equal(after(8, "deleteSoftLineForward", 8, 8), "one twothree four")
  assert.equal(after(14, "deleteWordBackward"), "one two⏎ four")
  assert.equal(after(9, "deleteContentBackward"), "one twothree four")
  assert.equal(after(8, "deleteContentForward"), "one twothree four")
})

test("moves to the ends reach all of a long document, not what is rendered of it", () => {
  const n = 300, last = "line " + (n - 1)
  const blocks = Array.from({ length: n }, (_, i) => chips.schema.node("paragraph", {}, [chips.schema.text("line " + i)]))
  const v = open(chips.schema.doc(blocks), 1, [], [])
  v.setViewport(0, 600)
  assert.ok(v.docView.blocks.peek().length < 100)
  const shown = () => v.docView.blocks.peek().map(b => b.node.textBetween(0, b.node.contentSize, "", () => ""))
  const end = v.state.doc.contentSize - 1
  assert.ok(key(v, "End", "End", 2))
  assert.deepEqual(v.state.selection, cursor(end))
  assert.ok(shown().includes(last))
  assert.ok(v.docView.toSurface(v.state.selection))
  assert.ok(key(v, "Home", "Home", 2))
  assert.deepEqual(v.state.selection, cursor(1))
  v.select(cursor(8 + 3))
  assert.ok(key(v, "End", "End", 3))
  assert.deepEqual(v.state.selection, cursor(11, end))
  let copied
  assert.ok(v.handle({ type: "copy", write: data => { copied = data } }))
  assert.equal(copied.text.split("\n\n").length, n - 1)
  assert.ok(key(v, "Home", "Home", 3))
  assert.deepEqual(v.state.selection, cursor(11, 1))
  assert.ok(key(v, "End", "End", 3))
  assert.ok(key(v, "Backspace", "Backspace", 0))
  assert.equal(v.state.doc.childCount, 2)
  // An atom at the end is selected by itself, and is not part of a text selection.
  const rule = open(chips.schema.doc([blocks[0], blocks[1], chips.schema.node("horizontal_rule")]), 3, [], [])
  assert.ok(key(rule, "End", "End", 3))
  assert.deepEqual(rule.state.selection, cursor(3, rule.state.doc.offset(2) - 1))
  assert.ok(key(rule, "End", "End", 2))
  assert.equal(rule.state.selection.type, "node")
})

test("Tab moves a block under the one before it, Shift+Tab moves it back, and neither is a character", () => {
  const s = chips.schema
  const p = text => s.node("paragraph", {}, text ? [s.text(text)] : [])
  const li = (...content) => s.node("list_item", {}, content)
  const ul = (...content) => s.node("bullet_list", {}, content)
  const quote = (...content) => s.node("blockquote", {}, content)
  const shape = n => n.type === "text" ? n.text : { paragraph: "p", bullet_list: "ul", list_item: "li", blockquote: "q", code_block: "code" }[n.type] +
    "(" + Array.from({ length: n.childCount }, (_, i) => shape(n.child(i))).join(",") + ")"
  const all = v => Array.from({ length: v.state.doc.childCount }, (_, i) => shape(v.state.doc.child(i))).join(" ")
  const at = (doc, text) => {
    for (let i = 1; i < doc.contentSize; i++) {
      const p = doc.resolve(i)
      if (p.parent.type === "paragraph" && p.parentOffset + text.length <= p.parent.contentSize && doc.textBetween(i, i + text.length, "", () => "") === text) return i
    }
    assert.fail(text)
  }
  const go = (docs, text, ...steps) => {
    const doc = s.doc(docs), v = open(doc, at(doc, text) + 1, [], [])
    const before = all(v)
    for (const [back, want] of steps) {
      if (back === "undo") assert.ok(v.run(commands.undo))
      else assert.ok(key(v, "Tab", "Tab", back ? 1 : 0))
      assert.equal(all(v), want ?? before)
      if (v.state.selection.type === "text") assert.equal(v.state.selection.head, at(v.state.doc, text) + 1, "the caret stays in its text")
    }
  }
  // Nothing to go under.
  go([p("one"), p("two")], "two", [false], [true])
  go([p("one")], "one", [false], [true])
  go([ul(li(p("a")))], "a", [false])
  // Under the last item, and back.
  go([ul(li(p("a")), li(p("b"))), p("x"), p("y")], "x", [false, "ul(li(p(a)),li(p(b),p(x))) p(y)"], [true], [true])
  // Out of the middle: what follows it in the item comes along, the other items stay a list.
  go([ul(li(p("a"), p("x"), p("y")), li(p("b")))], "x", [true, "ul(li(p(a))) p(x) p(y) ul(li(p(b)))"], ["undo"])
  // One level at a time.
  go([ul(li(p("a"), ul(li(p("b"), p("x")))))], "x", [true, "ul(li(p(a),ul(li(p(b))),p(x)))"], [true, "ul(li(p(a),ul(li(p(b))))) p(x)"], [false, "ul(li(p(a),ul(li(p(b))),p(x)))"],
    [false, "ul(li(p(a),ul(li(p(b),p(x)))))"])
  go([quote(p("a")), p("x")], "x", [false, "q(p(a),p(x))"], [true])
  // A platform that types the key as text.
  const v = open(s.doc([p("one")]), 2, [], [])
  assert.ok(intent(v, { kind: "beforeinput", inputType: "insertText", data: "\t" }, false))
  assert.equal(all(v), "p(one)")
})

test("two compositions with caret moves between them commit the same text, however they are batched", () => {
  const word = (at, comp, leaf) => [
    { from: at, to: at, insert: "你", comp, leaf }, { from: at, to: at + 1, insert: "你好", comp, leaf },
    { from: at, to: at + 2, insert: "妳号", comp, leaf }, { from: at, to: at + 2, insert: "你好", comp, leaf, end: true },
  ]
  // Typed on the second line, then in the middle of the first one.
  const steps = [...word(0, 1, 1), { select: 0, leaf: 1 }, { select: 2, leaf: 0 }, { select: 1, leaf: 0 }, ...word(1, 2, 0)]
  for (let cuts = 0; cuts < 1 << (steps.length - 1); cuts++) {
    const breaks = chips.schema
    const errors = []
    const v = open(breaks.doc([breaks.node("paragraph", {}, [breaks.text("一二"), breaks.node("hard_break")])]), 4, chips.plugins, errors)
    const leafOf = i => v.docView.pointAtPos(i ? 4 : 1).leaf
    let run = [], rev = 0, seq = 0
    steps.forEach((step, i) => {
      if (step.insert !== undefined) { run.push(step); rev++ }
      if (!(cuts >> i & 1) && i + 1 < steps.length) return
      const offset = step.select ?? step.from + step.insert.length, point = { leaf: leafOf(step.leaf), offset }
      v.host.emit({
        rev, selection: { anchor: point, head: point }, intents: [],
        composing: step.insert !== undefined && !step.end ? { leaf: leafOf(step.leaf), from: step.from, to: offset } : null,
        mutations: run.map(m => ({ leaf: leafOf(m.leaf), from: m.from, to: m.to, insert: m.insert, composition: m.comp, seq: seq++ })),
      })
      run = []
    })
    assert.deepEqual(errors, [], "cuts " + cuts.toString(2))
    assert.equal(v.state.doc.textBetween(0, v.state.doc.contentSize, "|", () => "/"), "一你好二/你好", "cuts " + cuts.toString(2))
    assert.deepEqual(v.state.selection, cursor(4))
  }
})

test("a drag that was not polled yet survives a sync that nothing in the document caused", () => {
  const v = create([p("abc"), p("def")], 1)
  const { leaf } = v.docView.pointAtPos(1)
  let native = null
  const sent = []
  v.host.setSelection = (_, at) => { sent.push(at.head.offset); native = null; return true }
  v.host.flush = () => {
    const at = native
    native = null
    if (at !== null) v.host.emit({ ...batch(leaf, at, []), rev: 0 })
  }
  v.sync()
  native = 2
  v.sync()
  assert.equal(v.state.selection.head, 3)
  // The program moves it after the drag: the program wins.
  native = 3
  v.dispatch(v.state.tr({ origin: "command", time: 0 }).setSelection(cursor(6)))
  v.sync()
  assert.equal(v.state.selection.head, 6)
  assert.deepEqual(sent, [0, 2, 0])
})

test("typing polls and commits once for each batch", () => {
  const v = create([p("abc")], 4)
  let commits = 0, polls = 0
  v.host.commit = () => { commits++; return true }
  v.host.flush = () => { polls++ }
  for (let i = 0; i < 20; i++) {
    const { leaf, offset } = v.docView.pointAtPos(4 + i)
    v.host.emit({ ...batch(leaf, offset + 1, [edit(leaf, offset, "x")]), rev: i + 1 })
    v.sync()
  }
  assert.deepEqual([commits, polls], [20, 20])
  assert.equal(value(v), "abc" + "x".repeat(20))
})

// What the host sends for a preedit over a selection of several leaves: the word in the first one, and the rest of the
// selection out of the others (`composition` 8) until the word is typed or cancelled.
function across(v) {
  const { anchor, head } = v.docView.toSurface(v.state.selection)
  const back = v.state.selection.head < v.state.selection.anchor
  const [a, b] = back ? [head, anchor] : [anchor, head]
  const leaves = v.docView.blocks.peek().flatMap(x => x.leaves).filter(l => !l.atom)
  const i = leaves.findIndex(l => l.id === a.leaf), j = leaves.findIndex(l => l.id === b.leaf)
  const own = leaves[i].text.peek().slice(a.offset, i === j ? b.offset : undefined)
  const apart = leaves.slice(i + 1, j + 1).map(l => ({ leaf: l.id, text: l.text.peek().slice(0, l.id === b.leaf ? b.offset : undefined) }))
  let shown = own.length
  const mutation = (leaf, from, to, insert, composition) => ({ leaf, from, to, insert, composition })
  const at = n => ({ leaf: a.leaf, offset: a.offset + n })
  const write = (text, bits) => {
    const m = mutation(a.leaf, a.offset, a.offset + shown, text, bits)
    shown = text.length
    return m
  }
  return {
    leaves: [leaves[i], ...leaves.slice(i + 1, j + 1)],
    start: text => [write("", 3), ...apart.map(p => mutation(p.leaf, 0, p.text.length, "", 10)), write(text, 2)],
    update: text => [write(text, 2)],
    commit: text => [write(text, 4)],
    cancel: () => [...apart.map(p => mutation(p.leaf, 0, 0, p.text, 10)).reverse(), write(own, 6)],
    send(mutations, composing, selection = { anchor: at(shown), head: at(shown) }) {
      v.host.emit({ rev: (v.sentRev = (v.sentRev ?? 1) + 1), mutations, intents: [], selection, composing: composing ? { leaf: a.leaf, from: a.offset, to: a.offset + shown } : null })
    },
    selection: { anchor, head },
  }
}
test("a preedit over several leaves changes the document once, when its word is typed", () => {
  const s2 = schema({
    nodes: [
      { name: "doc", content: "block+" },
      { name: "paragraph", content: "inline*", group: "block" },
      { name: "text", group: "inline" },
    ],
    marks: [{ name: "strong" }],
  })
  const bold = s2.node("paragraph", {}, [s2.text("一二"), s2.text("三四", [{ type: "strong" }]), s2.text("五六")])
  const plain = t => s2.node("paragraph", {}, [s2.text(t)])
  const found = { key: "find", decorations: () => [{ type: "inline", from: 2, to: 4, className: "hit" }] }
  const cases = [
    ["bold", [bold], 2, 6, "一你好六", {}],
    ["from the end of a leaf", [bold], 3, 6, "一二你好六", {}],
    ["paragraphs", [plain("一二三"), plain("中"), plain("四五六")], 2, 10, "一你好五六", {}],
    ["a found word", [plain("一二三四五")], 3, 5, "一二你好五", { plugins: [found] }],
  ]
  for (const [name, blocks, from, to, want, options] of cases)
    for (const [anchor, head] of [[from, to], [to, from]])
      for (const together of [false, true]) {
        const label = name + " " + anchor + ">" + head + (together ? " in one batch" : "")
        const v = new MountedEditorView({ schema: s2, doc: s2.doc(blocks), selection: cursor(anchor, head), now: () => 1, ...options }, () => {}, nativePlatform)
        const before = v.state, was = value(v)
        const word = end => {
          const w = across(v)
          assert.ok(w.leaves.length > 1, label)
          const texts = w.leaves.map(l => l.text.peek())
          let run = []
          const step = (edits, composing, selection) => {
            run.push(...edits)
            if (together && composing) return
            w.send(run, composing, selection)
            run = []
            if (!composing) return
            assert.equal(v.state, before, label)
          }
          step(w.start("n"), true)
          if (!together) assert.ok(w.leaves[0].text.peek().endsWith("n"), label)
          step(w.update("ni hao"), true)
          if (end) return step(w.commit(end), false)
          step(w.cancel(), false, w.selection)
          assert.deepEqual(w.leaves.map(l => l.text.peek()), texts, label)
        }
        word("")
        assert.equal(v.state.doc, before.doc, label)
        assert.equal(v.state.undoDepth, 0, label)
        assert.deepEqual(v.state.selection, cursor(anchor, head), label)
        word("你好")
        assert.equal(value(v), want, label)
        assert.equal(v.state.undoDepth, 1, label)
        assert.deepEqual(v.state.selection, cursor(from + 2), label)
        assert.ok(v.run(commands.undo), label)
        assert.equal(value(v), was, label)
        assert.deepEqual(v.state.selection, cursor(anchor, head), label)
      }
})

test("a preedit over cells of a table does what typing there does, and only when its word is typed", () => {
  const texts = v => {
    const out = []
    v.state.doc.nodesBetween(0, v.state.doc.contentSize, n => (n.type === "table_cell" && out.push(n.textBetween(0, n.contentSize, "", () => "")), true))
    return out
  }
  const table = () => model.node("table", {}, [model.node("table_row", {}, [cell("甲乙"), cell("丙丁")])])
  const open = back => {
    const v = mount(table(), 3, bundle)
    const at = []
    v.state.doc.nodesBetween(0, v.state.doc.contentSize, (n, pos) => (n.text !== null && at.push(pos), true))
    assert.ok(v.select(back ? cursor(at[1] + 1, at[0] + 1) : cursor(at[0] + 1, at[1] + 1)))
    return v
  }
  for (const back of [false, true]) {
    const typed = open(back)
    typed.handle({ type: "text", ...(([from, to]) => ({ from, to }))([typed.state.selection.anchor, typed.state.selection.head].sort((a, b) => a - b)), text: "你", committedIME: true })
    const v = open(back), before = v.state, w = across(v), shown = w.leaves.map(l => l.text.peek())
    w.send(w.start("ni"), true)
    assert.equal(v.state, before)
    w.send(w.commit("你"), false)
    assert.deepEqual(texts(v), texts(typed))
    assert.equal(v.state.undoDepth, typed.state.undoDepth)
    // Where typing is refused the cells show their text again.
    if (v.state === before) assert.deepEqual(w.leaves.map(l => l.text.peek()), shown)
  }
})

test("a preedit over a cell rectangle leaves the caret after the committed word", () => {
  const row = model.node("table_row", {}, [cell("abc"), cell("def")])
  const v = mount(model.node("table", {}, [row]), 3)
  assert.ok(v.select(cursor(5, 9)))
  const w = across(v)
  w.send(w.start("ni"), true)
  w.send(w.commit("你"), false)
  assert.deepEqual(v.state.selection, cursor(4))
  type(v, "!")
  assert.equal(v.state.doc.child(0).child(0).child(0).child(0).text, "你!")
})

test("leaving a document during a preedit over several leaves types the word once", () => {
  const v = create([p("一二"), p("三四"), p("五")], 1)
  assert.ok(v.select(cursor(6, 2)))
  const w = across(v), before = v.state
  w.send(w.start("ni"), true)
  assert.equal(v.state, before)
  v.host.composition = { commit: () => w.send(w.commit("ni"), false) }
  assert.ok(v.finishComposition())
  assert.equal(value(v), "一ni四\n五")
  assert.equal(v.state.undoDepth, 1)
  assert.ok(v.run(commands.undo))
  assert.equal(value(v), "一二\n三四\n五")
  assert.deepEqual(v.state.selection, cursor(6, 2))
})

test("nothing changes the document under a preedit over several leaves, and cancelling it loses nothing", () => {
  const v = create([p("一二"), p("三四"), p("五")], 1)
  v.dispatch(v.state.tr({ origin: "typing", time: 1 }).insertText("零", 1, 1))
  assert.ok(v.select(cursor(8, 3)))
  const before = v.state, w = across(v), texts = w.leaves.map(l => l.text.peek())
  w.send(w.start("ni"), true)
  // Undo, a program and another author.
  assert.ok(!v.run(commands.undo))
  for (const origin of ["command", "remote"]) assert.ok(!v.dispatch(v.state.tr({ origin, time: 2 }).insertText("X", 1, 1)))
  v.setViewport(500, 600)
  v.refresh()
  assert.equal(v.state, before)
  w.send(w.cancel(), false, w.selection)
  assert.equal(v.state.doc, before.doc)
  assert.deepEqual(v.state.selection, cursor(8, 3))
  assert.deepEqual(across(v).leaves.map(l => l.text.peek()), texts)
  assert.ok(v.run(commands.undo))
  assert.equal(value(v), "一二\n三四\n五")
})

test("a preedit over code, a folded block and lists does what typing there does", () => {
  const m = model
  const para = t => m.node("paragraph", {}, [m.text(t)])
  const docs = {
    code: [para("一二"), m.node("code_block", {}, [m.text("let a\nlet b")]), para("三四")],
    "code to text": [m.node("code_block", {}, [m.text("let a\nlet b")]), para("三四")],
    list: [m.node("bullet_list", {}, [m.node("list_item", {}, [para("甲乙")]), m.node("list_item", {}, [para("丙丁")])]), para("三四")],
    quote: [para("一二"), m.node("blockquote", {}, [para("引用"), para("再引")])],
    fold: [para("一二"), m.node("toggle_list", {}, [m.node("toggle_item", { open: false }, [para("题目"), para("里面")])]), para("三四")],
  }
  for (const [name, blocks] of Object.entries(docs)) for (const back of [false, true]) {
    const open = () => {
      const v = new MountedEditorView({ ...bundle, doc: m.doc(blocks), selection: cursor(name === "list" ? 3 : 1), now: () => 1 }, () => {}, nativePlatform)
      const at = []
      v.state.doc.nodesBetween(0, v.state.doc.contentSize, (n, pos) => (n.text !== null && at.push(pos), true))
      const a = at[0] + 1, b = at[at.length - 1] + 1
      assert.ok(v.select(back ? cursor(b, a) : cursor(a, b)), name)
      return [v, a, b]
    }
    const [typed, a, b] = open()
    const done = typed.handle({ type: "text", from: a, to: b, text: "你", committedIME: true })
    const [v] = open(), before = v.state, w = across(v), texts = w.leaves.map(l => l.text.peek())
    w.send(w.start("ni"), true)
    assert.equal(v.state, before, name)
    w.send(w.cancel(), false, w.selection)
    assert.equal(v.state.doc, before.doc, name)
    assert.deepEqual(w.leaves.map(l => l.text.peek()), texts, name)
    w.send(w.start("ni"), true)
    w.send(w.commit("你"), false)
    assert.deepEqual(v.state.doc.toJSON(), typed.state.doc.toJSON(), name)
    assert.equal(v.state.undoDepth, typed.state.undoDepth, name)
    if (done) {
      assert.deepEqual(v.state.selection, typed.state.selection, name)
      assert.ok(v.run(commands.undo), name)
      assert.ok(v.state.doc.eq(before.doc), name)
      assert.deepEqual(v.state.selection, before.selection, name)
    } else assert.deepEqual(w.leaves.map(l => l.text.peek()), texts, name)
  }
})

test("the first rendering is one page around the selection when the app says how high the page is", () => {
  const open = (count, options) => create(Array.from({ length: count }, () => p("abc")), 1, options)
  const shown = v => v.docView.blocks.peek().map(b => b.index)
  const start = open(2000, { viewport: 600, selection: cursor(1) })
  assert.equal(shown(start)[0], 0)
  assert.ok(shown(start).length < 60)
  // Around a caret kept from last time, not from the start.
  const at = 5 * 1500 + 2, resumed = open(2000, { viewport: 600, selection: cursor(at) })
  assert.ok(shown(resumed).includes(1500) && !shown(resumed).includes(0) && shown(resumed).length < 60)
  assert.equal(resumed.docView.posAtPoint(resumed.docView.pointAtPos(at)), at)
  // A page higher than was said (a portrait 4K window) is filled as soon as it is reported.
  resumed.setViewport(resumed.docView.scrollTop, 3840)
  const rows = shown(resumed)
  assert.ok(rows.length > 3840 / 44 && rows.every((n, i) => n === rows[0] + i))
  // Without a height, and in a short document, everything is there to be read, measured or exported.
  assert.equal(shown(open(2000)).length, 2000)
  assert.equal(shown(open(79, { viewport: 600, selection: cursor(1) })).length, 79)
  assert.equal(shown(open(2000, { viewport: 600, selection: { type: "all" } }))[0], 0)
})

test("a leaf that is gone can be named until the surface has the page without it", async () => {
  const { batch: together } = await import("../../lapis/src/signals/core.ts")
  const v = create([p("one"), p("two"), p("three")], 8)
  const { leaf } = v.docView.pointAtPos(8)
  v.mounted = true
  v.host.scrollIntoView = () => {}
  let commits = 0
  v.host.commit = () => { commits++; return true }
  // In an event the surface commits before the page has let the block go.
  together(() => {
    assert.ok(v.dispatch(v.state.tr({ origin: "command", time: 1 }).delete(5, 10)))
    v.sync()
  })
  // The pointer moves on: what the surface has under it is the leaf that went away.
  v.host.hitTest = () => ({ leaf, offset: 1 })
  assert.equal(v.posAtCoords(0, 0), 7)
  assert.equal(value(v), "one\nthree")
  await null
  assert.ok(commits > 1, "it is asked again when the event is over")
  assert.throws(() => v.docView.leafAt(leaf), /Detached/)
})

test("predictive IME composition auto-finishes on user commands and selection while keeping background transactions blocked", () => {
  const toggleBold = commands.toggleMark(s.mark("strong"))
  const v = create([p("")], 1)
  const { leaf } = v.docView.pointAtPos(1)
  let pendingText = "hello"
  v.host.composition = {
    commit: () => {
      if (!v.composing) return
      const pt = { leaf, offset: pendingText.length }
      v.host.emit({
        rev: 2,
        selection: { anchor: pt, head: pt },
        composing: null,
        mutations: [{ leaf, from: 0, to: pendingText.length, insert: pendingText, composition: 4 }],
        intents: [],
      })
    },
  }
  const pt = { leaf, offset: pendingText.length }
  v.host.emit({
    rev: 1,
    selection: { anchor: pt, head: pt },
    composing: { leaf, from: 0, to: pendingText.length },
    mutations: [{ leaf, from: 0, to: 0, insert: pendingText, composition: 3 }],
    intents: [],
  })
  assert.equal(v.composing, true)
  assert.equal(value(v), "")
  // Background / remote transactions do not interrupt active IME composition.
  assert.equal(v.dispatch(v.state.tr({ origin: "remote", time: 2 }).insertText("!", 1)), false)
  assert.equal(v.composing, true)
  // User command auto-finishes predictive composition and applies formatting cleanly.
  assert.ok(v.run(toggleBold))
  assert.equal(v.composing, false)
  assert.equal(value(v), "hello")
  assert.deepEqual(v.state.storedMarks, [{ type: "strong" }])
  type(v, "!")
  assert.equal(value(v), "hello!")
  assert.deepEqual(v.state.doc.child(0).child(1).marks, [{ type: "strong" }])
  // Auto-finish on select() during predictive composition.
  const w = create([p("ab "), p("tail")], 4)
  const wLeaf = w.docView.pointAtPos(4).leaf
  w.host.composition = {
    commit: () => {
      const end = { leaf: wLeaf, offset: 7 }
      w.host.emit({
        rev: 2,
        selection: { anchor: end, head: end },
        composing: null,
        mutations: [{ leaf: wLeaf, from: 3, to: 7, insert: "word", composition: 4 }],
        intents: [],
      })
    },
  }
  w.host.emit({
    rev: 1,
    selection: { anchor: { leaf: wLeaf, offset: 7 }, head: { leaf: wLeaf, offset: 7 } },
    composing: { leaf: wLeaf, from: 3, to: 7 },
    mutations: [{ leaf: wLeaf, from: 3, to: 3, insert: "word", composition: 3 }],
    intents: [],
  })
  assert.equal(w.composing, true)
  assert.ok(w.select(cursor(4, 8)))
  assert.equal(w.composing, false)
  assert.equal(value(w), "ab word\ntail")
  assert.ok(w.run(toggleBold))
  assert.deepEqual(w.state.doc.child(0).child(1).marks, [{ type: "strong" }])
})

test("Echo handles composition batches spanning adjacent formatted leaves without apart bits or RangeError", () => {
  const bold = [s.mark("strong")]
  const make = () =>
    new MountedEditorView(
      {
        schema: s,
        doc: s.doc([s.node("paragraph", {}, [s.text("plain"), s.text("bold", bold)])]),
        selection: cursor(6),
        now: () => 1,
      },
      () => {},
      nativePlatform,
    )
  // 1) Single-batch multi-leaf preedit + cancel restores both originals cleanly.
  const v = make()
  const before = v.state
  const l1 = v.docView.pointAtPos(2).leaf,
    l2 = v.docView.pointAtPos(8).leaf
  assert.notEqual(l1, l2)
  v.host.emit({
    rev: 1,
    selection: { anchor: { leaf: l2, offset: 2 }, head: { leaf: l2, offset: 2 } },
    composing: { leaf: l1, from: 3, to: 5 },
    mutations: [
      { leaf: l1, from: 3, to: 5, insert: "IN", composition: 2 },
      { leaf: l2, from: 0, to: 2, insert: "BO", composition: 2 },
    ],
    intents: [],
  })
  assert.equal(v.composing, true)
  assert.equal(v.docView.leafAt(l1).text.peek(), "plaIN")
  assert.equal(v.docView.leafAt(l2).text.peek(), "BOld")
  assert.equal(v.state, before)
  v.host.emit({
    rev: 2,
    selection: { anchor: { leaf: l1, offset: 5 }, head: { leaf: l1, offset: 5 } },
    composing: null,
    mutations: [
      { leaf: l1, from: 3, to: 5, insert: "in", composition: 4 },
      { leaf: l2, from: 0, to: 2, insert: "bo", composition: 4 },
    ],
    intents: [],
  })
  assert.equal(v.composing, false)
  assert.equal(v.docView.leafAt(l1).text.peek(), "plain")
  assert.equal(v.docView.leafAt(l2).text.peek(), "bold")
  assert.equal(v.state.doc, before.doc)
  assert.equal(v.state.undoDepth, 0)

  // 2) Multi-batch setComposingRegion / deleteSurroundingText across leaves + commit in one transaction.
  v.host.emit({
    rev: 3,
    selection: { anchor: { leaf: l1, offset: 5 }, head: { leaf: l1, offset: 5 } },
    composing: { leaf: l1, from: 3, to: 5 },
    mutations: [{ leaf: l1, from: 3, to: 5, insert: "IN", composition: 3 }],
    intents: [],
  })
  v.host.emit({
    rev: 4,
    selection: { anchor: { leaf: l2, offset: 3 }, head: { leaf: l2, offset: 3 } },
    composing: { leaf: l2, from: 0, to: 3 },
    mutations: [{ leaf: l2, from: 0, to: 2, insert: "BOL", composition: 2 }],
    intents: [],
  })
  assert.equal(v.docView.leafAt(l1).text.peek(), "plaIN")
  assert.equal(v.docView.leafAt(l2).text.peek(), "BOLld")
  v.host.emit({
    rev: 5,
    selection: { anchor: { leaf: l2, offset: 1 }, head: { leaf: l2, offset: 1 } },
    composing: null,
    mutations: [
      { leaf: l1, from: 3, to: 5, insert: "X", composition: 4 },
      { leaf: l2, from: 0, to: 3, insert: "Y", composition: 4 },
    ],
    intents: [],
  })
  assert.equal(v.composing, false)
  assert.equal(value(v), "plaXYld")
  assert.equal(v.state.doc.child(0).child(0).text, "plaXY")
  assert.equal(v.state.doc.child(0).child(1).text, "ld")
  assert.deepEqual(v.state.doc.child(0).child(1).marks, [{ type: "strong" }])
  assert.deepEqual(v.state.selection, cursor(6))
  assert.equal(v.state.undoDepth, 1)
  assert.ok(v.run(commands.undo))
  assert.equal(value(v), "plainbold")
})

test("virtualization pins active composing blocks during scroll so leaf IDs stay mounted until commit", () => {
  const v = create(Array.from({ length: 200 }, (_, i) => p("block-" + i)), 1, { viewport: 600 })
  const tree = v.docView
  // Scroll to block 50 while state.selection remains at block 0, and start IME composition on block 50.
  v.setViewport(2200, 600)
  const pos50 = v.state.doc.offset(50) + 1
  const leaf50 = tree.pointAtPos(pos50).leaf
  assert.ok(tree.shows(leaf50))
  v.host.emit({
    rev: 1,
    selection: { anchor: { leaf: leaf50, offset: 10 }, head: { leaf: leaf50, offset: 10 } },
    composing: { leaf: leaf50, from: 8, to: 10 },
    mutations: [{ leaf: leaf50, from: 8, to: 8, insert: "ni", composition: 3 }],
    intents: [],
  })
  assert.equal(v.composing, true)
  assert.equal(tree.leafAt(leaf50).text.peek(), "block-50ni")
  // Scroll far away to the bottom and force a virtual window update: block 50 must remain pinned with the same leaf ID.
  v.setViewport(8500, 600)
  tree.update()
  assert.ok(tree.winStart > 120, "virtual window slid to the bottom")
  assert.equal(tree.shows(leaf50), true, "composing leaf stays mounted")
  assert.equal(tree.pointAtPos(pos50).leaf, leaf50, "composing leaf keeps its identity")
  // Continue preedit and commit while scrolled far away.
  v.host.emit({
    rev: 2,
    selection: { anchor: { leaf: leaf50, offset: 9 }, head: { leaf: leaf50, offset: 9 } },
    composing: { leaf: leaf50, from: 8, to: 9 },
    mutations: [{ leaf: leaf50, from: 8, to: 10, insert: "你", composition: 2 }],
    intents: [],
  })
  assert.equal(tree.leafAt(leaf50).text.peek(), "block-50你")
  v.host.emit({
    rev: 3,
    selection: { anchor: { leaf: leaf50, offset: 9 }, head: { leaf: leaf50, offset: 9 } },
    composing: null,
    mutations: [{ leaf: leaf50, from: 8, to: 9, insert: "你", composition: 4 }],
    intents: [],
  })
  assert.equal(v.composing, false)
  assert.equal(v.state.doc.child(50).child(0).text, "block-50你")
  // Once caret moves back to block 0 and viewport scrolls to bottom, block 50 is no longer pinned.
  assert.ok(v.select(cursor(1)))
  v.setViewport(8500, 600)
  assert.equal(tree.shows(leaf50), false)
  v.destroy()
})
