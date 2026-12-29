import type { Decoration, Mapping } from "../api/index.ts"

// A plugin can return a fresh decoration in current coordinates, or retain
// a descriptor across revisions. Keep tombstones until the plugin drops it.
export class Decorations<C> {
  private retained = new Map<Decoration<C>, Decoration<C> | null>()
  update(input: readonly Decoration<C>[], mapping?: Mapping) {
    const next = new Map<Decoration<C>, Decoration<C> | null>()
    const visible: Decoration<C>[] = []
    for (const source of input) {
      let d: Decoration<C> | null = this.retained.has(source) ? (this.retained.get(source) ?? null) : source
      if (mapping && d && this.retained.has(source)) {
        if (d.type === "widget") {
          d = mapping.deleted(d.pos, d.side) ? null : { ...d, pos: mapping.map(d.pos, d.side) }
        } else {
          const from = mapping.map(d.from, 1),
            to = mapping.map(d.to, -1)
          d = from < to ? { ...d, from, to } : null
        }
      }
      next.set(source, d)
      if (d) visible.push(d)
    }
    this.retained = next
    return visible
  }
}
