import type { EditorView, NodeJSON, Selection, State } from "../../src/api/index.ts"
import { blockAt, caretIn, cellStart, firstText, placeBlock } from "../../src/extensions/index.ts"
import type { Action, Clock, Mount } from "./protocol.ts"

const text = (anchor: number, head = anchor): Selection => ({ type: "text", anchor, head })
const command = (s: State, time: number) => s.tr({ origin: "command", time, closeHistory: true })

/** Puts a block in the place of the paragraph that holds "/query", with a paragraph after what cannot be written in. */
function place(s: State, kind: string, src: string) {
  const to = s.selection.type === "text" ? s.selection.head : -1, $head = s.doc.resolve(to), from = $head.start($head.depth)
  const level = /^H([1-6])$/.exec(kind)
  if (level) return placeBlock(s, from, to, "heading", { level: Number(level[1]) })?.tr
  if (kind === "image" && !src) return undefined
  let nodes: NodeJSON[] | undefined
  const block = blockAt(s.doc, from), next = s.doc.resolve(block.pos + block.node.nodeSize)
  const after = next.index(next.depth) < next.parent.childCount ? next.parent.child(next.index(next.depth)) : null
  const tail = after?.type === "paragraph" && !after.contentSize ? [] : [{ type: "paragraph" }]
  if (kind === "table") {
    const row = { type: "table_row", content: [0, 1, 2].map(() => ({ type: "table_cell" })) }
    nodes = [{ type: "table", content: [row, row, row] }, ...(after ? [] : tail)]
  } else if (kind === "image") nodes = [{ type: "paragraph", content: [{ type: "image", attrs: { src, alt: "" } }] }, ...tail]
  else if (s.schema.spec.nodes.find(n => n.name === kind)?.atom)
    nodes = [{ type: kind, ...(kind === "math_block" ? { attrs: { source: "" } } : {}) }, ...tail]
  const placed = placeBlock(s, from, to, kind, undefined, nodes)
  if (placed && kind === "table") placed.tr.setSelection(text(cellStart(placed.tr.doc, placed.positions[0]!, 0, 0)))
  if (placed && kind === "image") {
    const { doc } = placed.tr, start = firstText(blockAt(doc, placed.positions[0]!))!
    placed.tr.setSelection(caretIn(doc, start + doc.resolve(start).parent.contentSize + 1))
  }
  return placed?.tr
}

/** Exchanges the paragraph of the selection with the block below, unless that one is folded. */
function moveDown(s: State, folded: readonly number[], time: number) {
  if (s.selection.type !== "text") return undefined
  const { anchor, head } = s.selection, $from = s.doc.resolve(Math.min(anchor, head)), at = $from.index(0)
  if (at + 1 >= s.doc.childCount || folded.includes(at + 1)) return undefined
  const block = s.doc.child(at), below = s.doc.child(at + 1), start = $from.before(1), by = below.nodeSize
  return command(s, time)
    .replace(start, start + block.nodeSize + by, { content: [below.toJSON(), block.toJSON()], openStart: 0, openEnd: 0 })
    .setSelection(text(anchor + by, head + by))
}

function replaceAll(s: State, find: string, replacement: string, time: number) {
  const hits: number[] = []
  s.doc.nodesBetween(0, s.doc.contentSize, (node, pos) => {
    if (node.text === null) return true
    for (let i = node.text.indexOf(find); i >= 0; i = node.text.indexOf(find, i + find.length)) hits.push(pos + i)
    return false
  })
  if (!hits.length) return undefined
  const tr = command(s, time)
  for (const from of hits.reverse()) tr.insertText(replacement, from, from + find.length)
  return tr
}

// What an application does with commands of its own. All other input goes through the actual host.
export function writerAction(
  view: EditorView,
  initial: Mount,
  clock: Clock,
  action: Action,
): boolean | undefined {
  const state = view.state
  const tr = action.type === "slash" ? place(state, action.kind, action.src)
    : action.type === "moveDown" ? moveDown(state, initial.folded ?? [], clock.now())
    : action.type === "replaceAll" ? replaceAll(state, action.find, action.replacement, clock.now())
    : null
  return tr === null ? undefined : !!tr && view.dispatch(tr)
}
