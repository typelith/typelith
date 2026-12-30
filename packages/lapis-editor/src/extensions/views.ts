import { Text, View, type Child } from "@lapisui/core"
import type { NodeViewFactory } from "../api/index.ts"

function control(label: string, click: () => void) {
  return Text({ children: label, onPointerDown: event => event.preventDefault(), onClick: click })
}

export const taskView: NodeViewFactory<Child> = (node, view, getPos, content) => {
  const checked = !!node.attrs.checked
  const box = control(checked ? "[✓]" : "[ ]", () => {
    const pos = getPos()
    if (pos !== undefined) view.run(view.state.commands.setNodeAttr(pos, "checked", !checked))
  })
  return { root: View({ children: [box, content] }) }
}

export const calloutView: NodeViewFactory<Child> = (node, view, getPos, content) => {
  const kind = String(node.attrs.kind)
  const badge = control(kind.toUpperCase(), () => {
    const pos = getPos()
    const next = kind === "note" ? "tip" : kind === "tip" ? "warning" : "note"
    if (pos !== undefined) view.run(view.state.commands.setNodeAttr(pos, "kind", next))
  })
  return { root: View({ children: [badge, content] }) }
}

export const codeView: NodeViewFactory<Child> = (node, _view, _pos, content) => ({
  root: View({ children: [View({ children: Text({ children: String(node.attrs.params || "code") }) }), content] }),
})
