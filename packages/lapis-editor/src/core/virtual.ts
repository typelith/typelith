import type { Node } from "../api/model.ts"

export function estimateHeight(n: Node): number {
  if (n.spec.code) return n.textBetween(0, n.contentSize, "", () => "").split("\n").length * 22 + 24
  if (n.type === "heading") return 44
  return Math.max(1, Math.ceil(n.contentSize / 42)) * 28 + 16
}

// Prefixes are exclusive. Each one-based cell sums its low-bit range.
export class HeightIndex {
  readonly count: number
  private readonly sums: Float64Array
  constructor(doc: Node | number) {
    this.count = typeof doc === "number" ? doc : doc.childCount
    this.sums = new Float64Array(this.count + 1)
    if (typeof doc !== "number") {
      for (let i = 1; i <= this.count; i++) {
        const sum = this.cell(i) + estimateHeight(doc.child(i - 1))
        this.sums[i] = sum
        const parent = i + (i & -i)
        if (parent <= this.count) this.sums[parent] = this.cell(parent) + sum
      }
    }
  }
  private cell(index: number) {
    const value = this.sums[index]
    if (value === undefined) throw new RangeError("height index")
    return value
  }
  prefixSum(index: number) {
    let total = 0
    for (let i = Math.min(this.count, index); i > 0; i -= i & -i) total += this.cell(i)
    return total
  }
  totalHeight() { return this.prefixSum(this.count) }
  update(index: number, height: number) {
    if (!Number.isInteger(index) || index < 0 || index >= this.count || !Number.isFinite(height) || height < 0)
      throw new RangeError("invalid height")
    const delta = height - (this.prefixSum(index + 1) - this.prefixSum(index))
    for (let i = index + 1; i <= this.count; i += i & -i) this.sums[i] = this.cell(i) + delta
  }
  indexAtOffset(y: number) {
    let index = 0
    for (let bit = 2 ** Math.floor(Math.log2(this.count)); bit >= 1; bit /= 2) {
      const next = index + bit
      if (next > this.count) continue
      const sum = this.cell(next)
      if (sum <= y) {
        index = next
        y -= sum
      }
    }
    return Math.max(0, Math.min(index, this.count - 1))
  }
}
