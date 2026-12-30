// What the system says an edit is about, from the platform's call to the document and back to the text the platform sees.
import { renderNativeTest } from "@lapisui/core/testing"
import { editor, type Node } from "../../src/native/index.ts"
import { MountedEditorView } from "../../src/core/view.ts"
import { cursor } from "../../src/core/transform.ts"

const schema = editor.schema({
  nodes: [
    { name: "doc", content: "block+" },
    { name: "paragraph", group: "block", content: "inline*" },
    { name: "code_block", group: "block", content: "text*", code: true, marks: [] },
    { name: "text", group: "inline" },
  ],
  marks: [{ name: "strong" }],
})
type App = ReturnType<typeof renderNativeTest>
let failed = false
function check(name: string, block: Node, anchor: number, head: number, act: (app: App) => void, text: string, caret: number): void {
  let view: MountedEditorView | undefined
  const app = renderNativeTest(() => editor.Editor(
    { schema, doc: schema.doc([block]), selection: cursor(anchor, head), now: () => 1 },
    v => { if (v) view = v as MountedEditorView },
  ), { width: 480, height: 200 })
  try {
    app.frame()
    view!.focus()
    app.frame()
    act(app)
    app.frame()
    view!.host.flush()
    app.frame()
    const { doc, selection } = view!.state
    const got = doc.textBetween(0, doc.contentSize, "|", () => "") + " " + JSON.stringify(selection)
    // The platform's copy has the same text: what is typed next goes where the document says.
    app.ime.commit("!")
    app.frame()
    view!.host.flush()
    const next = view!.state.doc.textBetween(0, view!.state.doc.contentSize, "|", () => "")
    const want = text + " " + JSON.stringify(cursor(caret)), after = text.slice(0, caret - 1) + "!" + text.slice(caret - 1)
    if (got === want && next === after) console.log("ok", name)
    else {
      failed = true
      console.log("FAILED", name + ":", got, "then", next, "instead of", want, "then", after)
    }
  } finally {
    app.dispose()
  }
}
const p = (text: string): Node => schema.node("paragraph", {}, [schema.text(text)])
const code = (text: string): Node => schema.node("code_block", {}, [schema.text(text)])
const styled = schema.node("paragraph", {}, [schema.text("t"), schema.text("eh", [schema.mark("strong")]), schema.text(" cat")])

export function ranges(): void {
  check("the first letter, with the caret after it", p("ab"), 2, 2, app => app.ime.commit("你好", 0, 1), "你好b", 3)
  check("a correction with another word selected", p("teh cat"), 5, 8, app => app.ime.commit("the", 0, 3), "the cat", 4)
  check("a correction with the caret at the end", p("teh cat"), 8, 8, app => app.ime.commit("the", 0, 3), "the cat", 4)
  check("a correction over two styles", styled, 5, 8, app => app.ime.commit("the", 0, 3), "the cat", 4)
  check("a correction of a pair of surrogates", p("a😀 cat"), 5, 8, app => app.ime.commit("b", 1, 2), "ab cat", 3)
  check("a word taken away", p("teh cat"), 5, 8, app => app.ime.commit("", 0, 4), "cat", 1)
  check("to the start of a line of code", code("abc\ndef"), 7, 7, app => app.ime.command("deleteToBeginningOfLine:"), "abc\nf", 5)
  check("to the end of a line of code", code("abc\ndef\nghi"), 6, 6, app => app.ime.command("deleteToEndOfLine:"), "abc\nd\nghi", 6)
  check("at the start of a line of code", code("abc\ndef"), 5, 5, app => app.ime.command("deleteToBeginningOfLine:"), "abcdef", 4)
  check("at the start of a block", p("ab"), 1, 1, app => app.ime.command("deleteToBeginningOfLine:"), "ab", 1)
  check("a selection of two lines", code("abc\ndef"), 6, 3, app => app.ime.command("deleteToBeginningOfLine:"), "abef", 3)
  if (failed) throw new Error("edits in the wrong place")
}
