import { renderNativeTest } from "@lapisui/core/testing"
import { editor, nativePlatform, type Node } from "../../src/native/index.ts"
import { MountedEditorView } from "../../src/core/view.ts"
import type { EditableSurfaceSession } from "@lapisui/core/edit-surface"

export function counters(): void {
  const schema = editor.schema({
    nodes: [{ name: "doc", content: "paragraph+" }, { name: "paragraph", content: "text*" }, { name: "text" }],
    marks: [],
  })
  const block = schema.node("paragraph", {}, [schema.text("a".repeat(100))])
  const doc = schema.doc(new Array<Node>(1000).fill(block))
  const pos = 951 * block.nodeSize + 32
  const view = new MountedEditorView(
    { schema, doc, selection: { type: "text", anchor: pos, head: pos }, now: () => 1 },
    () => {},
    nativePlatform,
  )
  const app = renderNativeTest(() => view.dom, { width: 640, height: 480 })
  try {
    app.frame()
    view.focus()
    app.frame()
    const last = view.docView.pointAtPos(doc.contentSize - 1)
    const reads = (view.host as EditableSurfaceSession).counters()[4]
    if (view.stats.blocks !== 1000 || view.stats.examined !== 1000) throw new Error("initial render")
    for (let i = 1; i <= 20; i++) {
      app.press("k")
      app.frame()
      const sel = view.state.selection
      if (
        view.stats.blocks !== 1000 ||
        view.stats.examined !== 1000 + i ||
        view.stats.leaves !== 1000 + i ||
        sel.type !== "text" ||
        sel.head !== pos + i ||
        view.docView.posAtPoint(last) !== doc.contentSize - 1 + i
      )
        throw new Error("unexpected work or cursor after key " + i)
      if ((view.host as EditableSurfaceSession).counters()[4] !== reads) throw new Error("full commit after key " + i)
    }
    if (view.state.doc.child(951).child(0).text !== "a".repeat(31) + "k".repeat(20) + "a".repeat(69))
      throw new Error("edited text")
    console.log("editor counters", view.stats.examined, view.stats.blocks, view.stats.leaves)
  } finally {
    app.dispose()
  }
}
