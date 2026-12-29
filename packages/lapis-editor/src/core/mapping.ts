import type { Doc, Mapping, Schema, Selection, Step } from "../api/index.ts"
import { requiredAt, requireValid, textblock } from "./model.ts"
import { cursor, near, size } from "./transform.ts"

export type Span = { from: number; to: number; length: number }
export function spans(schema: Schema, s: Step): Span[] {
  if (s.type === "replace") return [{ from: s.from, to: s.to, length: size(schema, s.slice) }]
  if (s.type === "replaceAround")
    return [
      { from: s.from, to: s.gapFrom, length: s.insert },
      { from: s.gapTo, to: s.to, length: size(schema, s.slice) - s.insert },
    ]
  return []
}
export class MapChain implements Mapping {
  readonly groups: readonly Span[][]
  readonly doc: Doc
  private readonly sourceSize: number
  private readonly mirrors: ReadonlyMap<Span[], Span[]> | undefined
  constructor(doc: Doc, groups: readonly Span[][] = [], mirrors?: ReadonlyMap<Span[], Span[]>) {
    this.mirrors = mirrors
    this.doc = doc
    this.groups = groups
    let length = doc.contentSize
    for (const group of groups) for (const r of group) length += r.to - r.from - r.length
    this.sourceSize = length
  }
  slice(from: number) {
    return new MapChain(this.doc, this.groups.slice(from), this.mirrors)
  }
  result(pos: number, assoc: -1 | 1) {
    requireValid(
      Number.isInteger(pos) && pos >= 0 && pos <= this.sourceSize && (assoc === 1 || assoc === -1),
      "mapping position",
    )
    let deleted = false
    maps: for (let i = 0; i < this.groups.length; i++) {
      const group = requiredAt(this.groups, i)
      let delta = 0
      for (const r of group) {
        if (pos < r.from) break
        if (pos <= r.to) {
          const start = pos === r.from,
            end = pos === r.to
          if (!(assoc < 0 ? start : end)) {
            // During rebase the original step temporarily removes content that
            // its mapped inverse restores. Keep the offset inside that content.
            const mirror = this.mirrors?.get(group)
            if (mirror) {
              const index = group.indexOf(r)
              pos = requiredAt(mirror, index).from + (pos - r.from)
              for (let j = 0; j < index; j++) {
                const prior = requiredAt(mirror, j)
                pos += prior.length - (prior.to - prior.from)
              }
              i = this.groups.indexOf(mirror, i + 1)
              continue maps
            }
            deleted = true
          }
          const right = start && end ? assoc > 0 : start ? false : end || assoc > 0
          pos = r.from + (right ? r.length : 0)
          break
        }
        delta += r.length - (r.to - r.from)
      }
      pos += delta
    }
    return { pos, deleted }
  }
  map(pos: number, assoc: -1 | 1) {
    return this.result(pos, assoc).pos
  }
  deleted(pos: number, assoc: -1 | 1) {
    return this.result(pos, assoc).deleted
  }
  mapSelection(sel: Selection): Selection {
    if (sel.type === "all") return sel
    const next = this.mapCaret(sel)
    if (!sel.blocks || next.type === "all") return next
    const blocks = sel.blocks.filter(pos => !this.deleted(pos, 1)).map(pos => this.map(pos, 1))
    return blocks.length ? { ...next, blocks } : next
  }
  private mapCaret(sel: Exclude<Selection, { type: "all" }>): Selection {
    const a = this.map(sel.anchor, 1)
    if (sel.type === "node") {
      const node = this.doc.nodeAt(a)
      return node && !node.text && !this.deleted(sel.anchor, 1)
        ? { type: "node", anchor: a }
        : near(this.doc, a)
    }
    const h = near(this.doc, this.map(sel.head, 1))
    return h.type === "text" && textblock(this.doc.resolve(a).parent) ? cursor(a, h.head) : h
  }
}
export function mapStep(s: Step, m: Mapping): Step | null {
  if (s.type === "attr") return m.deleted(s.pos, 1) ? null : { ...s, pos: m.map(s.pos, 1) }
  const from = m.map(s.from, 1),
    to = Math.max(from, m.map(s.to, -1))
  if (m.deleted(s.from, 1) && m.deleted(s.to, -1)) return null
  if (s.type === "replaceAround") {
    const gapFrom = s.from === s.gapFrom ? from : m.map(s.gapFrom, -1)
    const gapTo = s.to === s.gapTo ? to : m.map(s.gapTo, 1)
    return gapFrom < from || gapTo > to ? null : { ...s, from, to, gapFrom, gapTo }
  }
  return from === to && s.type !== "replace" ? null : { ...s, from, to }
}
