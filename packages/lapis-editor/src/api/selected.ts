import type { Doc, Node } from "./model.ts"
import type { Selection, Snapshot, Transaction } from "./state.ts"
import type { Transfer } from "./view.ts"
import { adjoining, dropBlocks, fillBlocks, sliceBlocks } from "./blocks.ts"
import { cellRange, cellsIn, emptyCells, sliceCells, tableText, type CellRange } from "./table.ts"

export interface Span {
  readonly from: number
  readonly to: number
}
/** What is selected, in the order of the document. `spans` is all of it and nothing else, and is empty for a caret. */
export type Selected =
  | { readonly type: "text", readonly spans: readonly Span[] }
  | { readonly type: "blocks", readonly blocks: readonly number[], readonly spans: readonly Span[] }
  | { readonly type: "cells", readonly cells: CellRange, readonly spans: readonly Span[] }

const bounds = (doc: Doc, s: Selection): Span => {
  if (s.type === "all") return { from: 0, to: doc.contentSize }
  if (s.type === "node") return { from: s.anchor, to: s.anchor + doc.nodeAt(s.anchor)!.nodeSize }
  return { from: Math.min(s.anchor, s.head), to: Math.max(s.anchor, s.head) }
}
/** The one answer to what a highlight, a copy, a deletion, a replacement, a search or a format is about. */
export function selected(s: Pick<Snapshot, "doc" | "selection">): Selected {
  const { doc, selection } = s
  const blocks = selection.type === "all" ? undefined : selection.blocks
  if (blocks?.length)
    return { type: "blocks", blocks, spans: blocks.map(from => ({ from, to: from + doc.nodeAt(from)!.nodeSize })) }
  const cells = cellRange(s)
  if (cells) return { type: "cells", cells, spans: cellsIn(doc, cells).map(c => ({ from: c.pos, to: c.pos + c.size })) }
  const span = bounds(doc, selection)
  return { type: "text", spans: span.from < span.to ? [span] : [] }
}
const line = (n: Node) => (n.type === "hard_break" ? "\n" : "")
/** What is selected, for the clipboard; null for a caret. */
export function sliceSelected(s: Pick<Snapshot, "doc" | "selection">): Transfer | null {
  const { doc } = s, picked = selected(s), first = picked.spans[0]
  if (!first) return null
  if (picked.type === "cells") {
    const table = sliceCells(doc, picked.cells)
    return { text: tableText(table), slice: { content: [table], openStart: 0, openEnd: 0 }, files: [] }
  }
  if (picked.type === "blocks")
    return {
      text: picked.spans.map(({ from, to }) => doc.textBetween(from, to, "\n", line)).join("\n"),
      slice: { content: sliceBlocks(doc, picked.blocks), openStart: 0, openEnd: 0 },
      files: [],
    }
  return { text: doc.textBetween(first.from, first.to, "\n\n", line), slice: doc.slice(first.from, first.to, true), files: [] }
}
/** Take away what is selected: the blocks, the text, or what is in the cells. */
export function dropSelected(tr: Transaction): void {
  const picked = selected(tr)
  if (picked.type === "cells") emptyCells(tr, picked.cells)
  else if (picked.type === "blocks") dropBlocks(tr, picked.blocks)
  else if (picked.spans.length) tr.replaceSelection({ content: [], openStart: 0, openEnd: 0 })
}
/** Make room for what is typed or pasted over selected blocks or cells: one paragraph, or the first cell, that holds `text`, with
 * the caret after it. Nothing happens to a text selection. False when the blocks have others between them, so that there is not one place. */
export function openSelected(tr: Transaction, text = ""): boolean {
  const picked = selected(tr)
  if (picked.type === "text") return true
  if (picked.type === "blocks" && !adjoining(tr.doc, picked.blocks)) return false
  if (picked.type === "cells") emptyCells(tr, picked.cells, text)
  else fillBlocks(tr, picked.blocks, text)
  return true
}
