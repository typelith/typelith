import type { Mark, NodeJSON, Selection, Step } from "../api/index.ts"
import type { Builder } from "./state.ts"
import { requiredAt } from "./model.ts"
import { apply, size } from "./transform.ts"
import { MapChain, mapStep, spans, type Span } from "./mapping.ts"

type Event = { steps: Step[]; selection: Selection; marks: readonly Mark[] | null }
export type History = {
  selection: Selection
  marks: readonly Mark[] | null
  undo: Event[]
  redo: Event[]
  time: number
  from: number
  to: number
}
function event(tr: Builder): Event {
  return { steps: tr.inverses, selection: tr.before.selection, marks: tr.before.storedMarks }
}
function reverse(ranges: Span[]): Span[] {
  let delta = 0
  return ranges.map(r => {
    const from = r.from + delta,
      length = r.to - r.from
    delta += r.length - length
    return { from, to: from + r.length, length }
  })
}
const EMPTY_SLICE = { content: [], openStart: 0, openEnd: 0 } as const

function foreignIntervals(groups: readonly Span[][], local: ReadonlySet<Span[]>, m: MapChain, from: number, to: number): [number, number][] {
  const raw: [number, number][] = []
  for (let g = 0; g < groups.length; g++) {
    const group = requiredAt(groups, g)
    if (local.has(group)) continue
    const tail = m.slice(g + 1)
    let delta = 0
    for (const r of group) {
      const afterFrom = r.from + delta
      delta += r.length - (r.to - r.from)
      if (!r.length) continue
      const a = Math.max(from, tail.map(afterFrom, 1)),
        b = Math.min(to, tail.map(afterFrom + r.length, -1))
      if (a < b) raw.push([a, b])
    }
  }
  raw.sort((x, y) => x[0] - y[0] || x[1] - y[1])
  const merged: [number, number][] = []
  for (const [a, b] of raw) {
    const last = merged[merged.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else merged.push([a, b])
  }
  return merged
}

// Carry the remote mapping through successive local inverses. Each older
// bookmark lives in the document *after* its own inverse has run.
function rebase(events: Event[], tr: Builder): Event[] {
  const result: Event[] = []
  const mirrors = new Map<Span[], Span[]>()
  const local = new Set<Span[]>()
  let groups = [...tr.mapping.groups],
    doc = tr.doc
  for (let i = events.length - 1; i >= 0; i--) {
    const e = requiredAt(events, i),
      steps: Step[] = []
    for (const s of e.steps) {
      const m = new MapChain(doc, groups, mirrors)
      const mapped = mapStep(s, m)
      const mappedSteps: Step[] = []
      if (
        mapped &&
        s.type === "replace" &&
        mapped.type === "replace" &&
        s.slice.openStart === 0 &&
        s.slice.openEnd === 0 &&
        mapped.from < mapped.to
      ) {
        const kept = foreignIntervals(groups, local, m, mapped.from, mapped.to)
        if (!kept.length) mappedSteps.push(mapped)
        else {
          const gaps: [number, number][] = []
          let cursor = mapped.from
          for (const [a, b] of kept) {
            if (cursor < a) gaps.push([cursor, a])
            cursor = b
          }
          if (cursor < mapped.to) gaps.push([cursor, mapped.to])
          if (!gaps.length && s.slice.content.length) gaps.push([mapped.from, mapped.from])
          for (let k = gaps.length - 1; k >= 0; k--) {
            const [gf, gt] = requiredAt(gaps, k)
            mappedSteps.push(k === 0 ? { ...mapped, from: gf, to: gt } : { ...mapped, from: gf, to: gt, slice: EMPTY_SLICE })
          }
        }
      } else if (mapped) mappedSteps.push(mapped)
      const original = reverse(spans(tr.before.schema, s))
      local.add(original)
      groups.unshift(original)
      for (const next of mappedSteps) {
        try {
          doc = apply(doc, next)
        } catch {
          continue
        }
        steps.push(next)
        const inverse = spans(tr.before.schema, next)
        local.add(inverse)
        groups.push(inverse)
        if (mappedSteps.length === 1 && original.length) mirrors.set(original, inverse)
      }
    }
    if (steps.length)
      result.unshift({
        steps,
        selection: new MapChain(doc, groups, mirrors).mapSelection(e.selection),
        marks: e.marks,
      })
  }
  return result
}
export function updateHistory(h: History, tr: Builder): History {
  const { origin, time, closeHistory, addToHistory } = tr.meta
  if (!tr.steps.length) return closeHistory ? { ...h, time: -Infinity } : h
  const stop = { ...h, time: -Infinity, selection: tr.selection, marks: tr.storedMarks }
  if (origin === "remote" || addToHistory === false) {
    // Marks and attributes move no position: every event still applies as it is, and replaying them all costs the square of
    // their number.
    if (!tr.mapping.groups.some(group => group.length)) return stop
    return { ...stop, undo: rebase(h.undo, tr), redo: rebase(h.redo, tr) }
  }
  const e = event(tr)
  // Only document changes advance the bookmark. Navigation shouldn't replace
  // the selection restored by the previous undo or redo.
  if (origin === "undo" || origin === "redo") {
    e.selection = h.selection
    e.marks = h.marks
  }
  if (origin === "undo") return { ...stop, undo: h.undo.slice(0, -1), redo: [...h.redo, e] }
  if (origin === "redo") return { ...stop, redo: h.redo.slice(0, -1), undo: [...h.undo, e] }
  const s = requiredAt(tr.steps, 0),
    undo = h.undo.slice()
  if (origin === "typing" && !closeHistory && tr.steps.length === 1 && s.type === "replace" && !s.structure) {
    const from = s.from,
      to = from + size(tr.before.schema, s.slice)
    if (undo.length && time >= h.time && time - h.time < 500 && from <= h.to && s.to >= h.from) {
      const prev = undo.pop()
      if (!prev) throw new RangeError("missing undo event")
      e.selection = prev.selection
      e.marks = prev.marks
      e.steps = [...e.steps, ...prev.steps]
      const a = e.steps[0],
        b = e.steps[1]
      if (
        a?.type === "replace" &&
        b?.type === "replace" &&
        !a.slice.content.length &&
        !b.slice.content.length &&
        a.from === b.to
      )
        e.steps.splice(0, 2, { ...b, to: a.to })
    }
    undo.push(e)
    return { ...stop, undo, redo: [], time, from, to }
  }
  return { ...stop, undo: [...undo, e], redo: [] }
}
/** Rough characters kept by the steps. */
export function historySize(h: History): number {
  const node = (n: NodeJSON): number => 32 + (n.text?.length ?? 0) +
    (n.attrs ? Object.values(n.attrs).reduce<number>((sum, v) => sum + (typeof v === "string" ? v.length : 8), 0) : 0) +
    (n.content ?? []).reduce((sum, c) => sum + node(c), 0)
  let total = 0
  for (const e of [...h.undo, ...h.redo])
    for (const s of e.steps) total += 64 + ("slice" in s ? s.slice.content.reduce((sum, c) => sum + node(c), 0) : 0)
  return total
}
