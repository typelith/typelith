// For test fixtures: the checker writes a variance word (one code per own type parameter,
// declVarianceCodes of hir/tree/segment.ts) on each DECL_CLASS / DECL_IFACE row with type parameters; hand-written generic classes / interfaces of SEC_DECLS declare it too, or assembly reports a producer defect (fe/assemble/classes.ts).
// Codes: 0 invariant, 1 covariant, 2 contravariant, 3 bivariant.

export const VARIANCE_INVARIANT = 0;

/** Writes the variance word on declaration ref of section work, codes in type parameter declaration order (borrowing the captureOffset column like the checker; classes and interfaces have no closure captures). */
export function declareVariance(work, ref, codes) {
  work.setDeclCaptures(ref, 0, codes);
}
