import type { Change, Doc, Node, NodeJSON, Selection, Slice, Snapshot, Transfer } from "../api/index.ts"
import { sameType } from "../api/model.ts"
import { selected, sliceSelected } from "../api/selected.ts"
import { tableDepth } from "../api/structure.ts"
import type { CellRange } from "../api/table.ts"
import { sameMarks } from "./model.ts"
import type { Builder } from "./state.ts"
import { bounds, cursor, near } from "./transform.ts"

type Target = { at: Selection | null; holds: Slice | null }
type Waiting = Target & {
  plain: boolean; drop: boolean; data: Transfer | null; changed: boolean
  table: Node | null; lostCell: boolean; previous: { before: Node; after: Node }[]
}

function tableAt(doc: Doc, at: Selection): Node | null {
  if (at.type !== "text") return null
  const p = doc.resolve(at.head), d = tableDepth(p)
  return d ? p.node(d) : null
}

const sameSize = (a: Node, b: Node) => a.childCount === b.childCount && a.child(0).childCount === b.child(0).childCount
// Only the clipboard knows the footprint. Cells the paste itself will add have no old content to protect.
export function canFill(entry: Waiting, doc: Doc, r: CellRange): boolean {
  function same(before: Node, now: Node) {
    if (before === now) return true
    if (!sameSize(before, now)) return false
    for (let i = r.top; i <= r.bottom && i < now.childCount; i++) {
      const row = now.child(i), old = before.child(i)
      if (row.childCount !== old.childCount) return false
      for (let j = r.left; j <= r.right && j < row.childCount; j++)
        if (!row.child(j).eq(old.child(j))) return false
    }
    return true
  }
  return !entry.lostCell && !!entry.table && same(entry.table, doc.nodeAt(r.table)!) && entry.previous.every(p => same(p.before, p.after))
}

function sameContent(a: readonly NodeJSON[], b: readonly NodeJSON[]): boolean {
  return a.length === b.length && a.every((n, i) => {
    const m = b[i]!
    return n === m || (sameType(n, m) && n.text === m.text && sameMarks(n.marks ?? [], m.marks ?? []) &&
      sameContent(n.content ?? [], m.content ?? []))
  })
}

// Each step uses the preceding step's coordinates. Insertions at the two edges stay outside.
function impact(tr: Builder, from: number, to: number) {
  const start = from
  for (const [i, step] of tr.steps.entries()) {
    if (step.type === "attr") {
      if (step.pos >= from && step.pos < to) return "inside"
    } else if (step.from < to && step.to > from)
      return step.type === "replace" && step.from <= from && step.to >= to ? "whole" : "inside"
    let shift = 0
    for (const r of tr.mapping.groups[i]!) if (r.to <= from) shift += r.length - (r.to - r.from)
    from += shift
    to += shift
  }
  // Open slices include their parents. A heading's level, for example, lives before its text.
  const a = tr.before.doc.resolve(start), b = tr.doc.resolve(from)
  if (a.depth !== b.depth) return "inside"
  for (let d = a.depth; d; d--) if (!sameType(a.node(d), b.node(d))) return "inside"
  return "outside"
}

/** Keep insertions at either end out of the range, including when restoring a later selection. */
export function follow(at: Selection, { mapping, doc }: Change) {
  if (at.type !== "text" || at.blocks) return mapping.mapSelection(at)
  const { anchor, head } = at, from = Math.min(anchor, head), to = Math.max(anchor, head)
  if (from === to || (mapping.deleted(from, 1) && mapping.deleted(to, -1))) return near(doc, mapping.map(to, 1))
  const a = mapping.map(from, 1), b = Math.max(a, mapping.map(to, -1))
  return anchor < head ? cursor(a, b) : cursor(b, a)
}

function advance(target: Target, tr: Builder, cut: boolean): Selection | null {
  const { at, holds } = target, { mapping, doc, before, meta } = tr
  if (!at) return null
  if (!holds) {
    const next = near(doc, mapping.map(bounds(before.doc, at)[0], meta.origin === "paste" ? 1 : -1))
    return next.type === "text" ? next : null
  }
  const blocks = at.type === "all" ? undefined : at.blocks
  if (blocks?.some(pos => mapping.deleted(pos, 1)) || (at.type === "node" && mapping.deleted(at.anchor, 1))) return null
  const { spans } = selected({ doc: before.doc, selection: at })
  const effect = impact(tr, spans[0]!.from, spans[spans.length - 1]!.to)
  if (effect === "whole") {
    if (cut || meta.origin === "remote") return null
    target.holds = null
    const next = near(doc, mapping.map(bounds(before.doc, at)[1], 1))
    return next.type === "text" ? next : null
  }
  if (at.type === "all" && before.doc.contentSize !== doc.contentSize) return null
  const next = follow(at, tr)
  if (effect === "outside" || (blocks && spans.length > 1 && spans.every(s => impact(tr, s.from, s.to) === "outside"))) return next
  const now = sliceSelected({ doc, selection: next })?.slice
  return now && holds.openStart === now.openStart && holds.openEnd === now.openEnd && sameContent(holds.content, now.content) ? next : null
}

/** The requests still waiting for the clipboard, in their current document positions. */
export class Targets {
  cut: (Target & { written: boolean }) | null = null
  readonly waiting: Waiting[] = []
  placing: Waiting | null = null
  paste(state: Snapshot, plain: boolean, dropAt?: number) {
    const at = dropAt === undefined ? state.selection : cursor(dropAt)
    const holds = sliceSelected({ doc: state.doc, selection: at })?.slice ?? null
    const entry: Waiting = { at, holds, plain, drop: dropAt !== undefined, data: null, changed: false,
      table: tableAt(state.doc, at), lostCell: false, previous: [] }
    this.waiting.push(entry)
    return entry
  }
  changed(tr: Builder) {
    if (!tr.steps.length) return
    if (this.cut) {
      this.cut.at = advance(this.cut, tr, true)
      if (!this.cut.at) this.cut = null
    }
    for (const entry of this.waiting) {
      const at = entry.at, earlier = this.placing?.at
      entry.changed = true
      entry.at = advance(entry, tr, false)
      if (!entry.at) entry.holds = null
      else if (entry.table && !entry.lostCell && at?.type === "text") {
        const p = tr.before.doc.resolve(at.head), d = tableDepth(p)
        if (!d || !sameSize(entry.table, p.node(d))) entry.lostCell = true
        // Only a paste at this very selection can carry the next request along with it.
        else if (tr.meta.origin === "paste" && earlier?.type === "text" &&
            earlier.anchor === at.anchor && earlier.head === at.head) {
          // Still check edits between requests, even when the earlier paste itself is allowed.
          if (p.node(d) !== entry.table) entry.previous.push({ before: entry.table, after: p.node(d) })
          entry.table = tableAt(tr.doc, entry.at)
        } else if (tr.mapping.deleted(p.before(d + 2), 1)) entry.lostCell = true
      }
    }
  }
}
