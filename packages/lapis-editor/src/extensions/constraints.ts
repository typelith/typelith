import type { Attrs } from "../api/model.ts"

// Preserve the original schema checks for documents created without a bundle.
export function checkAttributes(type: string, attrs: Attrs) {
  if (type === "heading" && (!Number.isInteger(attrs.level) || Number(attrs.level) < 1 || Number(attrs.level) > 6))
    throw new RangeError("attrs.level")
  if (type === "ordered_list" && (!Number.isSafeInteger(attrs.order) || Number(attrs.order) < 1))
    throw new RangeError("attrs.order")
}

export function checkWidth(type: string, expected: number, actual: number) {
  if (type === "table" && expected !== actual) throw new RangeError("unequal table row")
}
