import type { Command, NodeJSON, Position } from "../api/index.ts"
import { carried } from "../api/structure.ts"

// A foldable item: its first paragraph is the title, the rest hides while it is closed.
const type = "toggle_item"

/** Depth of the innermost foldable item around a position, or 0. */
export function toggleAt(p: Position): number {
  for (let d = p.depth; d > 0; d--) if (p.node(d).type === type) return d
  return 0
}

/** Open or close an item. A caret inside what gets hidden moves to the end of the title. */
export function setToggle(pos: number, open: boolean): Command {
  return (s, dispatch) => {
    const item = s.doc.nodeAt(pos)
    if (item?.type !== type || item.attrs.open === open) return false
    // Reading aid, not an edit: undo skips it.
    const tr = s.tr({ origin: "command", time: s.now(), addToHistory: false })
    tr.step({ type: "attr", pos, name: "open", value: open })
    const title = pos + 1 + item.child(0).nodeSize, end = pos + item.nodeSize
    const hidden = (at: number) => at > title && at < end
    if (!open && s.selection.type !== "all" && (hidden(s.selection.anchor) || (s.selection.type === "text" && hidden(s.selection.head))))
      tr.setSelection({ type: "text", anchor: title - 1, head: title - 1 })
    return dispatch ? dispatch(tr) : true
  }
}

export const switchToggle: Command = (s, dispatch) => {
  if (s.selection.type !== "text") return false
  const p = s.doc.resolve(s.selection.head), d = toggleAt(p)
  return d > 0 && setToggle(p.before(d), !p.node(d).attrs.open)(s, dispatch)
}

/** In the title: an open item gets a first line inside, a closed one gets a sibling and keeps its content. */
export const toggleEnter: Command = (s, dispatch) => {
  if (s.selection.type !== "text") return false
  const p = s.doc.resolve(s.selection.head), d = toggleAt(p)
  if (!d) return false
  const item = p.node(d)
  const inTitle = p.depth === d + 1 && p.index(d) === 0
  const { anchor, head } = s.selection
  if (inTitle && (anchor !== head ? s.doc.resolve(anchor).before(1) === p.before(1) : p.parent.contentSize)) {
    const from = Math.min(anchor, head), to = Math.max(anchor, head)
    const a = s.doc.resolve(from), b = s.doc.resolve(to)
    // A selection that reaches out of the title is the general case.
    if (a.start(a.depth) !== b.start(b.depth)) return s.commands.enter(s, dispatch)
    const rest = p.parent.slice(b.parentOffset, p.parent.contentSize).content
    const line: NodeJSON = { type: p.parent.type, ...(rest.length ? { content: rest } : {}) }
    const titleEnd = p.start(p.depth) + p.parent.contentSize, itemEnd = p.after(d)
    const tr = s.tr({ origin: "command", time: s.now(), closeHistory: true })
    const at = item.attrs.open ? titleEnd + 1 : itemEnd
    tr.replace(at, at, { content: [item.attrs.open ? line : { type, attrs: { ...carried(s.schema, item, type), open: false }, content: [line] }], openStart: 0, openEnd: 0 })
    if (titleEnd > from) tr.delete(from, titleEnd)
    const caret = at - (titleEnd - from) + (item.attrs.open ? 1 : 2)
    tr.setSelection({ type: "text", anchor: caret, head: caret })
    return dispatch ? dispatch(tr) : true
  }
  // An empty last line inside leaves the item.
  if (p.depth === d + 1 && !inTitle && anchor === head && !p.parent.contentSize && p.index(d) === item.childCount - 1) {
    const tr = s.tr({ origin: "command", time: s.now(), closeHistory: true })
    const from = p.before(p.depth), to = p.after(p.depth)
    // After this item; the items that follow it keep their own list.
    const list = p.node(d - 1), i = p.index(d - 1), { content: _, ...shell } = list.toJSON()
    const line: NodeJSON = { type: p.parent.type }
    const at = p.after(d)
    if (i === list.childCount - 1) tr.replace(at + 1, at + 1, { content: [line], openStart: 0, openEnd: 0 })
    else tr.replace(at, at, { content: [{ ...shell, content: [] }, line, { ...shell, content: [] }], openStart: 1, openEnd: 1 })
    tr.delete(from, to)
    const caret = at - (to - from) + 2
    tr.setSelection({ type: "text", anchor: caret, head: caret })
    return dispatch ? dispatch(tr) : true
  }
  // Any other line inside splits on its own: the item stays one item.
  if (p.depth === d + 1 && !inTitle && !p.parent.spec.code && !p.parent.spec.isolating) {
    const from = Math.min(anchor, head), to = Math.max(anchor, head)
    const start = s.doc.resolve(from), stop = s.doc.resolve(to)
    if (start.depth !== p.depth || stop.depth !== p.depth || start.before(d) !== p.before(d) || stop.before(d) !== p.before(d) || !start.index(d))
      return s.commands.enter(s, dispatch)
    const left = start.parent, line = { type: left.type, attrs: left.attrs }
    const tr = s.tr({ origin: "command", time: s.now(), closeHistory: true })
    if (to > from) tr.delete(from, to)
    const now = tr.doc.resolve(from)
    const atEnd = now.parentOffset === now.parent.contentSize
    tr.replace(from, from, { content: [line, atEnd ? { type: item.child(0).type } : line], openStart: 1, openEnd: 1 })
    tr.setSelection({ type: "text", anchor: from + 2, head: from + 2 })
    return dispatch ? dispatch(tr) : true
  }
  return s.commands.enter(s, dispatch)
}
