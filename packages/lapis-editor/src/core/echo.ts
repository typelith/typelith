import { requiredAt } from "./model.ts"
import { key } from "./input.ts"
import type { Point, SurfaceBatch } from "./surface.ts"
import type { MountedEditorView } from "./view.ts"
import type { Change, Selection } from "../api/index.ts"
import { equalCaret, equalSelection } from "./session.ts"
import { selected } from "../api/selected.ts"
import { cursor, near } from "./transform.ts"

type Mutation = SurfaceBatch["mutations"][number]
/** A composition took this text out of a leaf behind its own one, or put it back. */
const apart = (m: Mutation) => (m.composition & 8) !== 0
/** What a composition changed in one leaf: `from` to `to` of its text from before, which is `text` now. */
type Part = { leaf: number; start: number; from: number; to: number; delta: number; before: string; text: string }
type Span = { leaf: number; start: number; len: number; from: number; to: number; delta: number }
export function intermediate(batch: SurfaceBatch, mutations: Mutation[]): SurfaceBatch {
  const last = requiredAt(mutations, mutations.length - 1)
  const end = { leaf: last.leaf, offset: last.from + last.insert.length }
  return { ...batch, mutations, composing: null, selection: { anchor: end, head: end } }
}

// Keep the old leaf descriptors until every sequential offset has been
// translated. An active composition never constructs an editor transaction.
export class Echo {
  private pending: Mutation[] = []
  /** The texts of its leaves from before the composition. */
  private readonly originals = new Map<number, string>()
  // Where the leaves of `pending` and of a batch start in the document: a block that is drawn again gets new leaves.
  private places = new Map<number, number>()
  /** The document changed. */
  moved(change: Change) {
    for (const [leaf, pos] of this.places) this.places.set(leaf, change.mapping.map(pos, -1))
  }
  pinnedLeaves(out: Set<number>) {
    for (const id of this.originals.keys()) out.add(id)
    for (const m of this.pending) out.add(m.leaf)
  }
  private keep(view: MountedEditorView, edits: readonly { readonly leaf: number }[]) {
    for (const { leaf } of edits)
      if (!this.places.has(leaf)) this.places.set(leaf, view.docView.posAtPoint({ leaf, offset: 0 }))
  }
  /** The point in the leaf that is there now. */
  private here(view: MountedEditorView, p: Point): Point {
    const pos = this.places.get(p.leaf)
    if (pos === undefined || view.docView.shows(p.leaf)) return p
    const now = view.docView.pointAtPos(pos)
    return { leaf: now.leaf, offset: now.offset + p.offset }
  }
  private edits(view: MountedEditorView, edits: readonly Mutation[]): Mutation[] {
    return edits.map(m => {
      const { leaf, offset } = this.here(view, { leaf: m.leaf, offset: m.from })
      return leaf === m.leaf ? m : { ...m, leaf, from: offset, to: offset + m.to - m.from }
    })
  }
  /** What the edits of one composition changed in each leaf, in the order of the document. The leaves have their old texts. */
  private parts(view: MountedEditorView, edits: readonly Mutation[]): Part[] {
    const parts = new Map<number, Part>()
    // Track the replaced interval in the original leaf. A common-prefix
    // diff could split a surrogate pair or move an insertion past repeated
    // characters.
    for (const m of edits) {
      const part = parts.get(m.leaf)
      if (!part) {
        const start = view.docView.posAtPoint({ leaf: m.leaf, offset: 0 })
        parts.set(m.leaf, { leaf: m.leaf, start, from: m.from, to: m.to, delta: m.insert.length - (m.to - m.from), before: "", text: "" })
        continue
      }
      part.from = Math.min(part.from, m.from)
      part.to = Math.max(part.to, m.to - part.delta)
      part.delta += m.insert.length - (m.to - m.from)
    }
    for (const part of parts.values()) part.before = part.text = view.docView.leafAt(part.leaf).text.peek().slice(part.from, part.to)
    for (const m of edits) {
      const part = parts.get(m.leaf)!
      part.text = part.text.slice(0, m.from - part.from) + m.insert + part.text.slice(m.to - part.from)
    }
    return [...parts.values()].sort((a, b) => a.start + a.from - b.start - b.from)
  }
  receive(view: MountedEditorView, batch: SurfaceBatch, afterIntent = false): boolean {
    // A poll can contain ordinary typing followed by preedit on a different
    // leaf. Only the final run can own the marked range and final selection.
    const edits = batch.mutations
    if (!this.pending.length) this.places.clear()
    let start = 0
    const spans = new Map<number, Span>()
    const record = (raw: Mutation) => {
      const m = this.edits(view, [raw])[0]!
      const span = spans.get(m.leaf)
      if (!span) {
        const orig = this.originals.get(m.leaf) ?? view.docView.leafAt(m.leaf).text.peek()
        const at = view.docView.posAtPoint({ leaf: m.leaf, offset: 0 })
        spans.set(m.leaf, { leaf: m.leaf, start: at, len: orig.length, from: m.from, to: m.to, delta: m.insert.length - (m.to - m.from) })
        return
      }
      span.from = Math.min(span.from, m.from)
      span.to = Math.max(span.to, m.to - span.delta)
      span.delta += m.insert.length - (m.to - m.from)
    }
    const adjoins = (raw: Mutation) => {
      const m = this.edits(view, [raw])[0]!
      if (spans.has(m.leaf)) return true
      const orig = this.originals.get(m.leaf) ?? view.docView.leafAt(m.leaf).text.peek()
      const at = view.docView.posAtPoint({ leaf: m.leaf, offset: 0 }), len = orig.length
      const { doc } = view.state
      for (const s of spans.values()) {
        if (m.from === 0 && s.to === s.len && s.start + s.len <= at && !doc.textBetween(s.start + s.len, at, "", () => ""))
          return true
        if (m.to === len && s.from === 0 && at + len <= s.start && !doc.textBetween(at + len, s.start, "", () => ""))
          return true
      }
      return false
    }
    for (const m of this.pending) record(m)
    if (edits.length && edits[0]!.composition !== 0) record(edits[0]!)
    for (let i = 1; i < edits.length; i++) {
      const prev = requiredAt(edits, i - 1), next = requiredAt(edits, i)
      if (prev.composition === 0 && next.composition === 0) continue
      const ended = (prev.composition & 4) !== 0 && (next.composition & 1) !== 0
      if (prev.composition && next.composition && !ended && (apart(next) || adjoins(next))) {
        record(next)
        continue
      }
      if (!start) this.keep(view, edits)
      const run = intermediate(batch, this.edits(view, edits.slice(start, i)))
      if (!this.apply(view, run, afterIntent)) return false
      spans.clear()
      if (next.composition !== 0) record(next)
      start = i
      afterIntent = false
    }
    if (!start) return this.apply(view, batch, afterIntent)
    const { composing, selection } = batch
    const marked = composing && this.here(view, { leaf: composing.leaf, offset: composing.from })
    return this.apply(view, {
      ...batch,
      mutations: this.edits(view, edits.slice(start)),
      composing: composing && marked ? { leaf: marked.leaf, from: marked.offset, to: marked.offset + composing.to - composing.from } : null,
      selection: "node" in selection ? selection : { anchor: this.here(view, selection.anchor), head: this.here(view, selection.head) },
    }, afterIntent)
  }
  private apply(view: MountedEditorView, batch: SurfaceBatch, afterIntent: boolean): boolean {
    const was = view.composing
    if (batch.composing) {
      // The compositor echoes immediately, but the next Lapis frame also
      // needs the marked text, including when the committed leaf is empty.
      // Keep the same leaf and its document offsets until commit or cancel.
      for (const { leaf } of [batch.composing, ...batch.mutations])
        if (!this.originals.has(leaf)) this.originals.set(leaf, view.docView.leafAt(leaf).text.peek())
      for (const edit of batch.mutations) {
        const { text } = view.docView.leafAt(edit.leaf)
        text.value = text.peek().slice(0, edit.from) + edit.insert + text.peek().slice(edit.to)
      }
      this.pending.push(...batch.mutations)
      this.keep(view, [batch.composing, ...batch.mutations])
      view.setComposition(true)
      return true
    }
    const mutations = [...this.pending, ...batch.mutations], edits = this.edits(view, mutations)
    this.pending = []
    const tree = view.docView,
      state = view.state
    if (was || edits.some(m => m.composition !== 0)) {
      for (const [leaf, text] of this.originals) if (tree.shows(leaf)) tree.leafAt(leaf).text.value = text
      this.originals.clear()
      view.setComposition(false)
      const parts = this.parts(view, edits)
      const first = parts[0]
      if (!first) return true
      const from = first.start + first.from, to = Math.max(...parts.map(p => p.start + p.to))
      const text = parts.map(p => p.text).join("")
      if (parts.every(p => p.text === p.before)) {
        if (batch.selection) this.receive(view, { ...batch, mutations: [] })
        return true
      }
      const prefix = new Map<number, number>()
      let acc = 0
      for (const p of parts) {
        prefix.set(p.leaf, acc)
        acc += p.text.length
      }
      const sel = batch.selection
      // The word can join the blocks of its leaves, which are drawn again then. Where the caret is comes from before that.
      const caret = parts.length > 1 && sel && "head" in sel
        ? [sel.anchor, sel.head].map(p => {
          const part = parts.find(x => x.leaf === p.leaf)
          if (part) {
            if (p.offset <= part.from) return part.start + p.offset
            if (p.offset <= part.from + part.text.length) return from + prefix.get(p.leaf)! + (p.offset - part.from)
            return part.start + p.offset - part.delta + text.length - (to - from)
          }
          const pos = tree.posAtPoint(p)
          return pos <= from ? pos : pos < to ? from + text.length : pos + text.length - (to - from)
        })
        : null
      const whole = selected(state).type !== "text"
      const accepted = view.handle({ type: "text", from, to, text, committedIME: true })
      if (!accepted) return false
      // Replacing blocks or a rectangle of cells sets its own caret in the new content.
      if (whole) return true
      for (const p of parts) if (p !== first) this.places.set(p.leaf, from + prefix.get(p.leaf)!)
      if (caret) {
        const next = cursor(caret[0]!, caret[1]!)
        if (!equalSelection(next, view.state.selection)) view.select(next)
      } else if (sel) this.receive(view, { ...batch, mutations: [] })
      return accepted
    }
    // A host intent can move the model caret without changing native offsets
    // (e.g. Enter). Anchor the following run at the resulting caret.
    const first = edits.length ? edits[0] : undefined
    const shift = afterIntent && first && state.selection.type === "text"
      ? state.selection.head - tree.posAtPoint({ leaf: first.leaf, offset: first.from })
      : 0
    const starts = new Map<number, number>()
    const point = (p: Point) => {
      const base = tree.posAtPoint({ leaf: p.leaf, offset: 0 })
      let result = (starts.has(p.leaf) ? base + p.offset : tree.posAtPoint(p)) +
        (p.leaf === first?.leaf ? shift : 0)
      for (const [id, delta] of starts)
        if (id !== p.leaf && tree.posAtPoint({ leaf: id, offset: 0 }) < base) result += delta
      return result
    }
    const sel = batch.selection
    function selection(): Selection {
      if ("node" in sel) {
        const leaf = tree.leafAt(sel.node),
          pos = point({ leaf: sel.node, offset: 0 })
        if (!leaf.length) return near(state.doc, pos)
        return leaf.atom ? { type: "node", anchor: pos } : cursor(pos, pos + leaf.length)
      }
      return cursor(point(sel.anchor), point(sel.head))
    }
    if (!edits.length) {
      const next = selection()
      if (state.selection.type === "all" && batch.intents.length) return false
      return !equalCaret(next, state.selection) && view.select(next)
    }
    if (selected(state).type === "blocks") {
      // The host shows a caret in one of the blocks and writes there. It is about all of them.
      const parts = this.parts(view, edits), at = state.selection.type === "all" ? 0 : state.selection.anchor
      const text = parts.map(p => p.text).join("")
      return parts.every(p => p.from === p.to)
        ? view.handle({ type: "text", from: at, to: at, text, committedIME: false })
        : key(view, "Backspace", "Backspace", 0)
    }
    const tr = state.tr({ origin: "typing", time: state.now() })
    for (const m of edits) {
      const from = point({ leaf: m.leaf, offset: m.from }),
        to = from + m.to - m.from
      if (edits.length === 1) {
        const pair = view.pairs.find(p => p.left + p.right === m.insert)
        if (pair && "head" in sel && sel.head.offset === m.from + pair.left.length) {
          return view.handle({ type: "text", from, to, text: pair.left, committedIME: false })
        }
        if (m.insert) return view.handle({ type: "text", from, to, text: m.insert, committedIME: false })
        if (
          view.pairs.some(
            p =>
              state.doc.textBetween(from, to, "", () => "") === p.left &&
              to + p.right.length <= state.doc.contentSize &&
              state.doc.textBetween(to, to + p.right.length, "", () => "") === p.right,
          )
        )
          return key(view, "Backspace", "Backspace", 0)
      }
      try {
        tr.insertText(m.insert, from, to)
      } catch (e) {
        if (e instanceof RangeError) return false
        throw e
      }
      starts.set(m.leaf, (starts.get(m.leaf) ?? 0) + m.insert.length - (to - from))
    }
    const next = selection()
    if (!equalSelection(next, tr.selection)) tr.setSelection(next)
    return view.dispatch(tr)
  }
}
