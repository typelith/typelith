// The compiler's internal entry to HIR (macros use macro-sdk.ts): read-only TreeSeg and mutable WorkSeg of 16-byte nodes, the schema of
// the 102 node kinds and the type model, the subtype checker generated from Lean, the two-level TIR verifier, the verifier of the 55
// HIR kinds, and the public contract of typed macros. Imports neither node:* nor ../fe/*, and has no mutable module state.

export * from "./ids.ts";
export * from "./shared/hash.ts";
export * from "./schema.ts";
export * from "./types/types.ts";
export { classifyConvert, isSubtypeOf } from "./types/subtype-driver.ts";
export { createTableContext, type ConvertKind, type TypeContext, type VarianceKind } from "./types/template-match.ts";
export * from "./tree/segment.ts";
export * from "./wire/wtf8.ts";
export * from "./tree/ops.ts";
export * from "./wire/wire.ts";
export * from "./tree/dump.ts";
export * from "./verify/verify.ts";
export * from "./macro/macro-api.ts";
