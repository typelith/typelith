// Binding kinds and flags of SEC_BINDS rows (the kind is the low byte of kindAndFlags). Its own module so that the macro SDK
// can export them without the segment implementation (macro-sdk.ts).
export const BIND_LET = 1 as const;
export const BIND_CONST = 2 as const;
export const BIND_PARAM = 3 as const;
export const BIND_FUNC = 4 as const;
export const BIND_CLASS = 5 as const;
export const BIND_IMPORT = 6 as const;
export const BIND_CATCH = 7 as const;
export const BIND_TEMP = 8 as const;

export const BIND_FLAG_CAPTURED = 256 as const;  // 1 << 8
export const BIND_FLAG_MUTATED = 512 as const;   // 1 << 9
export const BIND_FLAG_BOXED = 1024 as const;    // 1 << 10
export const BIND_FLAG_TDZ = 2048 as const;      // 1 << 11
export const BIND_FLAG_PER_ITER = 4096 as const; // 1 << 12
export const BIND_FLAG_HAS_DEFAULT = 8192 as const; // 1 << 13: a BIND_PARAM with a default value (parameters in SEC_PARAMS; fn.length stops at the first of them)
/** LTRE parameter whose destructuring declaration occupies the next slot in the body prefix. */
export const BIND_FLAG_PARAM_PATTERN = 16384 as const;


