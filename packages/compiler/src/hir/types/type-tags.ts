// ---- 1. The type constructors: 27 tags. 0 is a slot not filled yet, 27 was retired and is not reused ----

export const TY_VOID = 1 as const;
export const TY_UNDEFINED = 2 as const;
export const TY_NULL = 3 as const;
export const TY_BOOLEAN = 4 as const;
export const TY_NUMBER = 5 as const;
export const TY_BIGINT = 6 as const;
export const TY_STRING = 7 as const;
export const TY_NEVER = 8 as const;
export const TY_UNKNOWN = 9 as const;
export const TY_OBJECT_KW = 10 as const;
export const TY_WELLKNOWN_SYM = 11 as const;
export const TY_LIT = 12 as const;
export const TY_TEMPLATE = 13 as const;
export const TY_POLY_THIS = 14 as const;
export const TY_CLASS = 15 as const;
export const TY_OBJECT = 16 as const;
export const TY_IFACE = 17 as const;
export const TY_ARRAY = 18 as const;
export const TY_TUPLE = 19 as const;
export const TY_FUNC = 20 as const;
export const TY_UNION = 21 as const;
export const TY_INTERSECTION = 22 as const;
export const TY_TPARAM = 23 as const;
export const TY_DELAYED = 24 as const;
export const TY_ENUM = 25 as const;
export const TY_MACHINE = 26 as const;
export const TY_BOX = 28 as const;

// ---- 2. Constants and flags inside the constructors ----

export const LIT_STRING = 1 as const;
export const LIT_NUMBER = 2 as const;
export const LIT_BOOLEAN = 3 as const;
export const LIT_BIGINT = 4 as const;
export type LitKind = typeof LIT_STRING | typeof LIT_NUMBER | typeof LIT_BOOLEAN | typeof LIT_BIGINT;

export const SYM_ITERATOR = 1 as const;
export const SYM_ASYNC_ITERATOR = 2 as const;
export const SYM_DISPOSE = 3 as const;
export const SYM_ASYNC_DISPOSE = 4 as const;
export const SYM_TO_PRIMITIVE = 5 as const;
export const SYM_TO_STRING_TAG = 6 as const;
export type WellKnownSym =
  | typeof SYM_ITERATOR | typeof SYM_ASYNC_ITERATOR | typeof SYM_DISPOSE | typeof SYM_ASYNC_DISPOSE | typeof SYM_TO_PRIMITIVE | typeof SYM_TO_STRING_TAG;

export const MEM_NONE = 0 as const;
export const MEM_OPTIONAL = 1 as const;
export const MEM_READONLY = 2 as const;
export const MEM_METHOD = 4 as const;

export const OBJ_FLAG_NONE = 0 as const;
/** TS `{}`, the type of everything that is not nullish (not the closed empty object, nor the keyword `object`): the model check refuses it by this flag */
export const OBJ_FLAG_NONNULLISH_TOP = 1 as const;
/**
 * The object has construct signatures, which follow the call signatures in the words. Derived from `constructSignatures` when interned: without
 * any, the words and the canonical key are the same as without the flag.
 */
export const OBJ_FLAG_HAS_CTORS = 2 as const;
/**
 * `typeof C`, the constructor side of class C used as a value. Its construct signature returns `class(C)`; static members are not expanded into
 * members (they are found by name in the class table), and it is a different type from a written `new (...) => C` with the same signature.
 */
export const OBJ_FLAG_CLASS_CTOR = 4 as const;
/**
 * Which primitives an object type accepts: `{ toString(): string }`, `{ readonly length: number }` and the lib's `Object` can hold them at run
 * time. The checker decides it by assignability (`crates/lith-checker`). A structural object has the mask in its flags from bit
 * OBJ_ADMITS_SHIFT, a TY_IFACE in `admits`. Read it only through `primitiveAdmits`.
 */
export const ADMITS_STRING = 1 as const;
export const ADMITS_NUMBER = 2 as const;
export const ADMITS_BOOLEAN = 4 as const;
export const ADMITS_BIGINT = 8 as const;
export const OBJ_ADMITS_SHIFT = 3 as const;

/**
 * The primitives a type accepts (ADMITS_*): from the flags of a structural object, from `admits` of an interface, 0 for all others. The back
 * end (`mir/ir/type-class.ts` classOf, `emit/functions/m5-type-check.ts` atomsOf) and the dispatch on primitive receivers in `t5-stdbind.ts` use this.
 */
export function primitiveAdmits(e: { readonly tag: number; readonly flags?: number; readonly admits?: number }): number {
  if (e.tag === TY_OBJECT) return ((e.flags ?? 0) >>> OBJ_ADMITS_SHIFT) & 15;
  if (e.tag === TY_IFACE) return e.admits ?? 0;
  return 0;
}

export const TUP_REQ = 1 as const;
export const TUP_OPT = 2 as const;
export const TUP_REST = 3 as const;
export type TupleElemKind = typeof TUP_REQ | typeof TUP_OPT | typeof TUP_REST;

// The two delayed forms the checker writes (checker/tir/types.ts). The numbers are wire values: 1 / 3 / 4 (keyof, mapped,
// conditional) were never emitted and are retired with LTRE 7, not reused.
export const DELAYED_INDEX_ACCESS = 2 as const;
export const DELAYED_AWAITED = 5 as const;
export type DelayedOpKind = typeof DELAYED_AWAITED | typeof DELAYED_INDEX_ACCESS;

/** The brand of the 64-bit integers of lith:scalar. In the type table such a type is the member of this name of a row, which is a bigint: only macros tell it from one. */
export const WIDE_INTEGERS = { i64: "scalarBrand_i64", u64: "scalarBrand_u64" } as const;

// "TYPS" LE (SEC_TYPES header magic)
export const TYPE_WORDS_MAGIC = 0x53505954 as const;

export const MACH_I32 = 1 as const;
export const MACH_I64 = 2 as const;
export const MACH_F32 = 3 as const;
// Unsigned 32-bit machine integer (`u32`, `[0, 2^32 - 1]`). Kind 4 is retired.
export const MACH_U32 = 5 as const;
export type MachineKind = typeof MACH_I32 | typeof MACH_I64 | typeof MACH_F32 | typeof MACH_U32;

