import { Text, View } from "@lapisui/core"
import { renderNativeTest } from "@lapisui/core/testing"
import { editor, type GetPos } from "../../src/native/index.ts"
import { MountedEditorView } from "../../src/core/view.ts"

export function lifecycle(): void {
  const schema = editor.schema({
    nodes: [
      { name: "doc", content: "block+" },
      { name: "paragraph", group: "block", content: "inline*" },
      { name: "text", group: "inline" },
      { name: "horizontal_rule", atom: true, group: "block" },
    ],
    marks: [],
  })
  const events: string[] = []
  const keys: string[] = []
  let pos: GetPos = () => undefined
  let view: MountedEditorView
  const app = renderNativeTest(
    () =>
      View({ onKeyDown: e => keys.push(e.key + (e.isComposing ? " composing" : "")), children: editor.Editor(
        {
          schema,
          doc: schema.doc([schema.node("paragraph"), schema.node("horizontal_rule")]),
          now: () => 1,
          plugins: [
            {
              key: "probe",
              composition: (_v, on) => events.push(on ? "start" : "stop"),
              applied: c => events.push(c.meta.origin),
              destroy: () => events.push("dispose"),
            },
          ],
          nodeViews: {
            horizontal_rule(_n, _view, getPos) {
              pos = getPos
              return {
                root: View({ children: Text({ children: "—" }) }),
                select: on => events.push(on ? "select" : "deselect"),
                destroy: () => events.push("release"),
              }
            },
          },
        },
        v => {
          if (v) view = v as MountedEditorView
        },
      ) }),
    { width: 480, height: 200 },
  )

  function verify(v: MountedEditorView) {
    v.focus()
    app.frame()
    const id = v.docView.pointAtPos(1).leaf
    for (const text of ["ni", "你"]) {
      app.ime.compose(text)
      app.frame()
      v.host.flush()
      v.refresh()
      app.frame()
      const leaf = v.docView.leafAt(id)
      const caret = v.host.caretRect({ leaf: id, offset: text.length })
      const line = v.host.leafRects(id, 0, text.length)[0]
      if (leaf.text.peek() !== text || !caret || !line || Math.abs(caret.x - line.x - line.width) > 1)
        throw new Error("marked text and caret geometry diverged")
      if (
        !v.composing ||
        v.docView.pointAtPos(1).leaf !== id ||
        v.state.revision !== 0 ||
        v.dispatch(v.state.tr({ origin: "remote", time: 2 }).insertText("!")) ||
        events.join() !== "start"
      )
        throw new Error("preedit leaked")
    }
    // A key pressed over a preedit reaches listeners marked, as from a device, and leaves the composition alone.
    app.press("b", 2)
    app.frame()
    if (keys.join() !== "b composing" || !v.composing) throw new Error("key during composition " + keys.join())
    if (!v.finishComposition()) throw new Error("commit refused")
    app.frame()
    if (
      events.join() !== "start,stop,composition" ||
      pos() !== 3 ||
      v.state.undoDepth !== 1 ||
      v.state.doc.child(0).child(0).text !== "你"
    )
      throw new Error("unexpected commit " + events.join())
    app.press("b", 2)
    if (keys.join() !== "b composing,b") throw new Error("key after composition " + keys.join())
    if (!v.select({ type: "node", anchor: 3 })) throw new Error("select atom")
    app.frame()
    if (!events.includes("select")) throw new Error("node view not selected")
    if (!v.run(editor.commands.backspace)) throw new Error("delete atom")
    app.frame()
    if (pos() !== undefined || events.filter(e => e === "release").length !== 1)
      throw new Error("detached view")
  }
  try {
    app.frame()
    verify(view!)
  } finally {
    app.dispose()
  }
  if (events.filter(e => e === "dispose").length !== 1) throw new Error("dispose")
  console.log("native IME and node view lifecycle", events.join())
}
