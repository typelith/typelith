import type { Node } from "../api/model.ts"

export const BRANCH = 32

// Equal-depth chunks. Only the rightmost chunk at each level may be short.
export class ChunkTree {
  readonly childCount: number
  readonly contentSize: number
  private readonly items: readonly Node[]
  private readonly branches: readonly ChunkTree[]
  private readonly commonType: string | undefined
  private readonly commonGroup: string | undefined
  private constructor(items: Node[], branches: ChunkTree[]) {
    const type = items[0]?.type ?? branches[0]?.commonType
    const group = items[0]?.spec.group ?? branches[0]?.commonGroup
    this.commonType = items.every(n => n.type === type) && branches.every(b => b.commonType === type) ? type : undefined
    this.commonGroup = items.every(n => n.spec.group === group) && branches.every(b => b.commonGroup === group) ? group : undefined
    this.items = items
    this.branches = branches
    this.childCount = branches.reduce((n, b) => n + b.childCount, items.length)
    this.contentSize = branches.reduce((n, b) => n + b.contentSize, items.reduce((n, c) => n + c.nodeSize, 0))
  }
  static build(nodes: readonly Node[]) {
    let level: ChunkTree[] = []
    for (let i = 0; i < nodes.length; i += BRANCH)
      level.push(new ChunkTree(nodes.slice(i, i + BRANCH), []))
    while (level.length > 1) {
      const next: ChunkTree[] = []
      for (let i = 0; i < level.length; i += BRANCH)
        next.push(new ChunkTree([], level.slice(i, i + BRANCH)))
      level = next
    }
    return level[0] ?? new ChunkTree([], [])
  }
  child(i: number): Node {
    for (const b of this.branches) {
      if (i < b.childCount) return b.child(i)
      i -= b.childCount
    }
    return this.item(i)
  }
  private item(i: number) {
    const node = this.items[i]
    if (!node) throw new RangeError("child index")
    return node
  }
  // Skip homogeneous subtrees when checking repeated schema tokens.
  matchEnd(from: number, name: string): number {
    if (name === this.commonType || name === this.commonGroup) return this.childCount
    let start = 0
    for (const b of this.branches) {
      if (start + b.childCount > from) {
        const end = b.matchEnd(Math.max(0, from - start), name)
        if (end < b.childCount) return start + end
      }
      start += b.childCount
    }
    for (let i = from; i < this.items.length; i++) {
      const node = this.item(i)
      if (node.type !== name && node.spec.group !== name) return i
    }
    return this.childCount
  }
  withChild(i: number, node: Node | null): ChunkTree {
    if (!Number.isInteger(i) || i < 0 || i >= this.childCount) throw new RangeError("child index")
    const branches = this.branches.slice()
    for (const [k, b] of branches.entries()) {
      if (i < b.childCount) {
        branches[k] = b.withChild(i, node)
        if (!branches[k].childCount) branches.splice(k, 1)
        return new ChunkTree([], branches)
      }
      i -= b.childCount
    }
    const items = this.items.slice()
    if (node) items[i] = node
    else items.splice(i, 1)
    return new ChunkTree(items, [])
  }
  offset(i: number): number {
    if (i === this.childCount) return this.contentSize
    let pos = 0
    for (const b of this.branches) {
      if (i < b.childCount) return pos + b.offset(i)
      pos += b.contentSize
      i -= b.childCount
    }
    for (let j = 0; j < i; j++) pos += this.item(j).nodeSize
    return pos
  }
  locate(pos: number): number {
    let i = 0
    for (const b of this.branches) {
      if (pos < b.contentSize) return i + b.locate(pos)
      pos -= b.contentSize
      i += b.childCount
    }
    for (const n of this.items) {
      if (pos < n.nodeSize) break
      pos -= n.nodeSize
      i++
    }
    return i
  }
  append(out: Node[], from: number, to: number) {
    for (const b of this.branches) {
      if (to <= 0) break
      if (from < b.childCount) b.append(out, Math.max(0, from), Math.min(to, b.childCount))
      from -= b.childCount
      to -= b.childCount
    }
    if (this.items.length) for (let i = from; i < to; i++) out.push(this.item(i))
  }
}
