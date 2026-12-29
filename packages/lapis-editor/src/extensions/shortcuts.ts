import type { Command, Node, State } from "../api/index.ts"

export function isCode(state: Pick<State, "doc" | "storedMarks" | "schema">, pos: number) {
  const p = state.doc.resolve(pos)
  return p.parent.spec.code || (state.storedMarks ?? p.marks()).some(m =>
    state.schema.spec.marks.some(spec => spec.name === m.type && (spec.code || spec.name === "code")))
}

export function leafText(node: Node) {
  return node.type === "hard_break" ? "\n" : ""
}

export const hardBreak: Command = (state, dispatch) => {
  const { schema, selection } = state
  if (!schema.spec.nodes.some(n => n.name === "hard_break") ||
      (selection.type === "text" && isCode(state, Math.min(selection.anchor, selection.head)))) return false
  return state.commands.insertNode(schema.node("hard_break"))(state, dispatch)
}

function markKey(type: string): Command {
  return (state, dispatch) => {
    const { schema, doc, selection, commands } = state
    if (!schema.spec.marks.some(m => m.name === type)) return false
    if (type !== "link") return commands.toggleMark(schema.mark(type))(state, dispatch)
    const a = selection.type === "all" ? 0 : selection.type === "node" ? selection.anchor :
      Math.min(selection.anchor, selection.head)
    const b = selection.type === "all" ? doc.contentSize : selection.type === "node" ?
      a + (doc.nodeAt(a)?.nodeSize ?? 0) : Math.max(selection.anchor, selection.head)
    const mark = doc.resolve(a).marks().find(m => m.type === type) ?? doc.nodeAt(a)?.marks.find(m => m.type === type)
    if (mark) return commands.toggleMark(mark)(state, dispatch)
    const href = doc.textBetween(a, b, "", () => "")
    // the whole selection is one URL
    return /^https?:\/\/\S+$/.test(href) && doc.resolve(a).start(doc.resolve(a).depth) === doc.resolve(b).start(doc.resolve(b).depth)
      && commands.toggleMark(schema.mark(type, { href }))(state, dispatch)
  }
}

export const markKeys: Readonly<Record<string, Command>> = {
  "Mod-b": markKey("strong"), "Mod-i": markKey("em"), "Mod-`": markKey("code"), "Mod-e": markKey("code"),
  "Mod-Shift-s": markKey("strike"), "Mod-k": markKey("link"),
}
