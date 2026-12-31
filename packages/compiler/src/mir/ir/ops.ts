// The MIR opcode table of @typelith/compiler/mir: the single source of truth (no code generation).
// Each opcode registers: the slot kinds of inline slots a / b, the fixed prefix and optional "count + value list" tail of its `extra` slice,
// whether it produces a value, its effect class, the stage mask, and which operand is stored into the heap (used by m4-insert-drc).
// print / verify / m3 / m4 / m5 all walk operands by this table and hard-code nothing of their own.
//
// Layout of instruction word 0: bits 0-7 opcode, bits 8-15 subop (the operator of num.binop etc.), bits 16-31 proof / shape flags (F_*). At most 255 opcodes.

// ---- Slot kinds ----
export const SLOT_NONE = 0 as const;
export const SLOT_VAL = 1 as const;
export const SLOT_TYPE = 3 as const;
export const SLOT_DEF = 4 as const;
export const SLOT_STR = 5 as const;
export const SLOT_IMM = 6 as const;
/** b slot only: b is the start in `extra`, laid out by xfix / xlist. */
export const SLOT_EXTRA = 7 as const;
/** a slot only: an optional SLOT_DEF (-1 = none). */
export const SLOT_DEF_OPT = 8 as const;
export type SlotKind =
  | typeof SLOT_NONE | typeof SLOT_VAL | typeof SLOT_TYPE | typeof SLOT_DEF
  | typeof SLOT_STR | typeof SLOT_IMM | typeof SLOT_EXTRA | typeof SLOT_DEF_OPT;

// ---- Effect classes ----
export const EFF_PURE = 0 as const;
export const EFF_READ = 1 as const;
export const EFF_WRITE = 2 as const;
export const EFF_ALLOC = 4 as const;
export const EFF_CALL = 8 as const;
export const EFF_THROWS = 16 as const;
/** May inspect the live DRC count (e.g. a zero transition on release). */
export const EFF_OBSERVE = 32 as const;

// ---- Stage masks ----
export const ALLOW_GENERIC = 1 as const;
export const ALLOW_INSTANCE = 2 as const;
export const ALLOW_BOTH = 3 as const;

// ---- Instruction flags (high 16 bits of word 0) ----
/** rep.unbox: with a run-time tag check; subop 0; excludes F_PROVEN. */
export const F_CHECKED = 0x10000;
/** rep.unbox: proven, no check (the proof source PROOF_* is in the subop); mir-cert-verify.gen.ts checks the local evidence. */
export const F_PROVEN = 0x20000;
/**
 * call.closure: the callee is proven to be a closure object (M5 reads OFF_CLOSURE_CODE directly; checked by `calleeProvenOk` of mir-cert-verify.gen.ts).
 * Unrelated to return guards (the certificate re-checks return proofs through `retSub` and does not trust the flag). Shares bit 0x20000 with F_PROVEN.
 */
export const F_CALLEE_PROVEN = 0x20000;
/** Only arr.new / arr.set / set.table / non-stack field.set go through runtime entries that count themselves; m4-insert-drc inserts no rc.* for them. */
export const F_RT_COUNTS = 0x40000;
// ---- Proof sources of an F_PROVEN rep.unbox (mir-cert-verify.gen.ts checks the in-body evidence of the first three and the narrow-storage oracle) ----
/** Unboxes the box of a REP_REF allocation result. */
export const PROOF_ALLOC = 1 as const;
/** Unboxes the box of a REP_REF parameter. */
export const PROOF_PARAM = 2 as const;
/** Unboxes a convert.check result. */
export const PROOF_PATH = 3 as const;
/**
 * Unboxes a field.get of a narrowly stored field (program-view.ts FieldView.narrowStorage: every write is checked against the declared type, and it cannot be read before the constructor writes it).
 * The certificate checks it against a trusted oracle passed by verify.ts (like `top`). A closed-world proof has no locally checkable encoding and is rejected; dispatch proofs belong to
 * the method adapter entries of the emitter, not to MIR unboxing.
 */
export const PROOF_FIELD = 4 as const;

/** Proven not to throw. */
export const F_NO_THROW = 1 << 19;
/**
 * `x ± 1` in the integer representation (MTY_INT) where x can reach ±2^53: the result is clamped to [-2^53, 2^53]. In f64, 2^53 + 1 rounds back
 * to 2^53 (to even), so the clamped i64 equals f64 bit for bit (m3-narrow-int).
 */
export const F_SAT53 = 1 << 20;
/** tdz.check: needed only because this module may be entered early (import cycle; HIR FLAG_TDZ_EARLY); release drops it when the module is in no import cycle. */
export const F_TDZ_EARLY = 1 << 21;
/** global.get without a dynamic TDZ obligation: HIR/module initialization proof or raw DRC slot read. */
export const F_TDZ_STATIC = 1 << 22;
/** field.set through constructor self. Follows the instruction across CFG moves and inline copies. */
export const F_CTOR_STORE = 1 << 23;
/**
 * convert.widen: the result has the target's static type but keeps the operand's representation. An inlined direct call
 * types its result this way (m3-inline): as for the call itself, a boxed result is checked where it is used, not here.
 */
export const F_CHECK_AT_USE = 1 << 25;
/** prop.get / prop.set of a lexical `#name`: only a class slot holds it, never the by-name tables (m4-lower-open-poly). */
export const F_PRIVATE_NAME = 1 << 26;

// ---- Value kinds and physical representations ----
export const VK_INST = 1 as const;
export const VK_PARAM = 2 as const;
export const VK_BLOCK_PARAM = 3 as const;
export const VK_ALIAS = 4 as const;

export const REP_NONE = 0 as const;
export const REP_VOID = 1 as const;
export const REP_BOOL = 2 as const;
export const REP_I32 = 3 as const;
export const REP_F64 = 4 as const;
export const REP_I64 = 5 as const;
export const REP_F32 = 6 as const;
export const REP_BIGREG = 7 as const;
export const REP_REF = 8 as const;
export const REP_VALUE = 9 as const;
export const REP_MULTI = 10 as const;
export const REP_U32 = 11 as const;
export const REP_NAMES: readonly string[] = ["none", "void", "bool", "i32", "f64", "i64", "f32", "bigreg", "ref", "value", "multi", "u32"];

// ---- MIR-internal types (negative; positive is a LocalTypeId of MIR₁ or a ProgramTypeId of MIRᵢ; 0 = none) ----
export const MTY_BOOLEAN = -1;
export const MTY_NUMBER = -2;
export const MTY_STRING = -3;
export const MTY_UNKNOWN = -4;
export const MTY_VOID = -5;
export const MTY_UNDEFINED = -6;
export const MTY_NULL = -7;
/** Machine i32 (exitKind of finally, discriminant of SWITCH). */
export const MTY_I32 = -8;
/**
 * An integer-valued number (m3-narrow-int proves: always an integer in [-2^53, 2^53], not -0 / NaN), representation REP_I64. Its class is still number; only integer-aware
 * consumers (num.binop / num.unop / num.cmp / strict.eq / truthy / convert.widen, block parameters) use it directly; other uses have a convert.widen
 * to number in front.
 */
export const MTY_INT = -9;
export const MTY_NAMES: readonly string[] = ["", "boolean", "number", "string", "unknown", "void", "undefined", "null", "i32", "int"];

// ---- Birth modes: emit/ir/m5-abi.gen.ts (generated) is the single source ----
export { BIRTH_REGISTER_ZCT, BIRTH_SKIP_ZCT } from "../../emit/ir/m5-abi.gen.ts";
// ---- Terminators ----
export const T_NONE = 0 as const;
export const T_JUMP = 1 as const;
export const T_BR = 2 as const;
export const T_SWITCH = 3 as const;
export const T_RETURN = 4 as const;
export const T_THROW = 5 as const;
export const T_UNREACHABLE = 6 as const;
export const TERM_NAMES: readonly string[] = ["<none>", "jump", "br", "switch", "return", "throw", "unreachable"];

// ---- Subops ----
// The subops of num.binop / num.cmp / strict.eq are the BOP_* numbers of HIR (hir/schema.ts), num.unop uses UOP_*.
// Coroutine std language items: m1 emits `intrinsic(IN_CORO_*)` and m4-lower-open-poly turns it into a direct call of the
// `@lang` function (lang column of mir/lowering/intrinsics.ts). The numbers are internal to the back end (front-end IntrinsicId starts at 4001).
export const IN_CORO_ASYNC_START = 100 as const;
export const IN_CORO_ASYNC_AWAIT = 101 as const;
export const IN_CORO_ASYNC_RETURN = 102 as const;
export const IN_CORO_ASYNC_THROW = 103 as const;
export const IN_CORO_GEN_START = 104 as const;
export const IN_CORO_GEN_YIELD = 105 as const;
export const IN_CORO_GEN_RETURN = 106 as const;
export const IN_CORO_GEN_THROW = 107 as const;
export const IN_CORO_GEN_DELEGATE = 108 as const;
export const IN_CORO_AG_START = 109 as const;
export const IN_CORO_AG_YIELD = 110 as const;
export const IN_CORO_AG_RETURN = 111 as const;
export const IN_CORO_AG_THROW = 112 as const;
export const IN_CORO_ITER_OPEN = 113 as const;
// `yield*` of an async generator (the agDelegate* protocol of std async-iter.ts, asyncYieldStar in m1-lower-coro.ts)
export const IN_CORO_ASYNC_ITER_OPEN = 114 as const;
export const IN_CORO_AG_DELEGATE_CALL = 115 as const;
export const IN_CORO_AG_DELEGATE_STEP = 116 as const;
export const IN_CORO_AG_DELEGATE_NO_THROW = 117 as const;
// The body of an entry module with a top-level await
export const IN_CORO_MODULE_START = 118 as const;
/** `s[i]`: index read of a string (a one code unit string for an integer index in range, else undefined); m4-lower-open-poly turns elem.get on a string into it. */
export const IN_STRING_AT = 120 as const;
/** The string buffer of m3-string-builder: new(s0) makes it, append(buf, x) appends (RangeError above 2^32 - 1 length), string(buf) builds the string. */
export const IN_STRBUF_NEW = 121 as const;
export const IN_STRBUF_APPEND = 122 as const;
export const IN_STRBUF_STRING = 123 as const;
/** Full str.fromCodes projection of a scalar-replaced numeric literal. */
export const IN_STR_CODE_UNITS = 124 as const;
/** The StringHeader hash of a string (`i32`; computed from the code units when the header still holds 0), switch-dispatch.ts. */
export const IN_STR_HASH = 125 as const;

export interface OpInfo {
  readonly op: number;
  readonly name: string;
  readonly a: SlotKind;
  readonly b: SlotKind;
  /** The fixed prefix of the extra slice when b === SLOT_EXTRA. */
  readonly xfix: readonly SlotKind[];
  /** When b === SLOT_EXTRA: whether a "count + SLOT_VAL list" follows the fixed prefix. */
  readonly xlist: boolean;
  readonly result: boolean;
  readonly effect: number;
  readonly stage: number;
  /** Bit mask over operand ordinals (SLOT_VAL counted in forEachSlot order): values stored raw into heap or global slots. */
  readonly stores: number;
}

function op(
  code: number, name: string, a: SlotKind, b: SlotKind, result: boolean, effect: number, stage: number,
  xfix: readonly SlotKind[] = [], xlist = false, stores = 0,
): OpInfo {
  return { op: code, name, a, b, xfix, xlist, result, effect, stage, stores };
}

// ---- Opcode numbers ----
// Generic polymorphic semantics (must be gone before m4-lower-open-poly is done)
export const OP_PROP_GET = 1;
export const OP_PROP_SET = 2;
export const OP_ELEM_GET = 3;
export const OP_ELEM_SET = 4;
export const OP_SEND = 6;
export const OP_CALL_CLOSURE = 7;
/** Subop bit of call.closure: item 0 of the list is the receiver this_val, the arguments follow (HIR FLAG_CALL_THIS). */
export const CALLC_THIS = 1;
/** Subop bit of call.closure: the last argument is an array spread element by element into argv (HIR FLAG_CALL_SPREAD). */
export const CALLC_SPREAD = 2;
/** Subop bit of send / send.table: the last argument is an array spread element by element (HIR FLAG_CALL_SPREAD). */
export const SEND_SPREAD = 1;
export const OP_CONVERT_CHECK = 8;
// Shared core
export const OP_CONST_NUM = 10;
export const OP_CONST_STR = 11;
export const OP_CONST_BOOL = 12;
export const OP_CONST_NULL = 13;
export const OP_CONST_UNDEF = 14;
export const OP_GLOBAL_GET = 15;
export const OP_GLOBAL_SET = 16;
export const OP_NUM_UNOP = 17;
export const OP_NUM_BINOP = 18;
export const OP_NUM_CMP = 19;
export const OP_STR_CONCAT = 20;
export const OP_STR_JOIN = 21;
export const OP_STRICT_EQ = 22;
export const OP_TRUTHY = 23;
export const OP_BOOL_NOT = 24;
export const OP_CONVERT_WIDEN = 25;
export const OP_CONVERT_COERCE = 26;
export const OP_CLASS_NEW = 27;
export const OP_ARR_NEW = 28;
/** arr.new subop: [birth, 0 SSA operands, length, lo₀, hi₀, …]. Only for raw f64 storage. */
export const ARR_F64_LITERAL = 1;
export const OP_CALL = 29;
export const OP_INTRINSIC = 30;
export const OP_NULLISH_TEST = 31;
export const OP_CLOSURE_MAKE = 49;
export const OP_CLOSURE_STATIC = 50;
export const OP_ENV_GET = 51;
export const OP_BOX_NEW = 52;
export const OP_BOX_GET = 53;
export const OP_BOX_SET = 54;
export const OP_OBJ_NEW = 55;
export const OP_TYPEOF = 56;
export const OP_INSTANCEOF = 57;
export const OP_STR_CMP = 58;
export const OP_LOCAL_GET = 59;
export const OP_LOCAL_SET = 60;
export const OP_CONST_I32 = 61;
export const OP_NUM_IS_I32 = 62;
export const OP_NUM_TO_I32 = 63;
export const OP_TDZ_CHECK = 64;
export const OP_TDZ_MARK = 65;
export const OP_PROP_HAS = 66;
export const OP_ENV_SET = 71;
// On resume, value and mode are taken from the step function arguments; eliminated at representation legalization.
// coro.load / coro.save read and write the coroutine frame (environment slots of the step closure)
export const OP_CORO_LOAD_VALUE = 72;
export const OP_CORO_LOAD_MODE = 73;
export const OP_CORO_LOAD = 74;
export const OP_CORO_SAVE = 75;
// `x instanceof k` with a runtime class value k (`typeof C`): the program root takes the class preorder interval by the type number of k
export const OP_INSTANCEOF_VALUE = 76;
// Instance physical ops
export const OP_FIELD_GET = 40;
export const OP_FIELD_SET = 41;
export const OP_ARR_GET = 42;
export const OP_ARR_LEN = 43;
export const OP_SEND_TABLE = 44;
export const OP_REP_BOX = 45;
export const OP_REP_UNBOX = 46;
export const OP_RC_INC = 47;
export const OP_RC_DEC = 48;
export const OP_HAS_TABLE = 67;
export const OP_GET_TABLE = 68;
export const OP_SET_TABLE = 69;
export const OP_ARR_SET = 70;
/** rep.conv: conversion between number representations (f64 <-> i32 / i64 / f32, i32 <-> i64, machine types); inserted by m4-legalize-rep. */
export const OP_REP_CONV = 77;
/**
 * alloc.stack(layout, slots): for tag 0 the layout is a class DefIdx, tag 1 is -1-extra([shape, n, ...initializers]). The object header is
 * `<typeId> | HF_STATIC` and the count field STACK_SENTINEL; slots counts the slots including the ext slot. The certificate (mir-cert-verify.gen.ts) checks that the result is used
 * only as the object of field.get / field.set, slots written into it are not counted, and the frame budget (STACK_OBJECTS_MAX objects, at most STACK_OBJECT_SLOTS slots each).
 */
export const OP_ALLOC_STACK = 78;
/** Inspect only. a = statement id, extra = count and managed SSA roots (materialized by M4). */
export const OP_DBG_SAFEPOINT = 79;
export const OP_MAX = OP_DBG_SAFEPOINT;

export const STACK_SHAPE = 1;
export const FIELD_RUNTIME = 0;
export const FIELD_STACK = 1;
/** The first store into a slot of a new object: nothing to release, and nothing can have frozen the object. */
export const FIELD_FIRST = 4;

/** Shape layouts and their field owners both point to the original obj.new list. */
export function shapeBase(layout: number): number { return -1 - layout; }

const G = ALLOW_GENERIC;
const B = ALLOW_BOTH;
const I = ALLOW_INSTANCE;
const R = EFF_READ;
const W = EFF_WRITE;
const A = EFF_ALLOC;
const C = EFF_CALL;
const T = EFF_THROWS;

/** The index is the opcode; unused numbers are undefined. */
export const OPS: readonly (OpInfo | undefined)[] = buildOps([
  op(OP_PROP_GET, "prop.get", SLOT_VAL, SLOT_STR, true, R | C | T, G),
  op(OP_PROP_SET, "prop.set", SLOT_VAL, SLOT_EXTRA, false, W | C | T, G, [SLOT_STR, SLOT_VAL], false, 0b10),
  op(OP_ELEM_GET, "elem.get", SLOT_VAL, SLOT_VAL, true, R | C | T, G),
  op(OP_ELEM_SET, "elem.set", SLOT_VAL, SLOT_EXTRA, false, W | A | C | T, G, [SLOT_VAL, SLOT_VAL], false, 0b100),
  op(OP_SEND, "send", SLOT_VAL, SLOT_EXTRA, true, C | T, G, [SLOT_STR], true),
  op(OP_PROP_HAS, "prop.has", SLOT_VAL, SLOT_STR, true, R | C | T, G),

  op(OP_CONST_NUM, "const.num", SLOT_IMM, SLOT_IMM, true, EFF_PURE, B),
  op(OP_CONST_STR, "const.str", SLOT_STR, SLOT_NONE, true, EFF_PURE, B),
  op(OP_CONST_BOOL, "const.bool", SLOT_IMM, SLOT_NONE, true, EFF_PURE, B),
  op(OP_CONST_NULL, "const.null", SLOT_NONE, SLOT_NONE, true, EFF_PURE, B),
  op(OP_CONST_UNDEF, "const.undef", SLOT_NONE, SLOT_NONE, true, EFF_PURE, B),
  op(OP_GLOBAL_GET, "global.get", SLOT_DEF, SLOT_NONE, true, R, B),
  op(OP_GLOBAL_SET, "global.set", SLOT_DEF, SLOT_VAL, false, W, B, [], false, 0b1),
  op(OP_NUM_UNOP, "num.unop", SLOT_VAL, SLOT_NONE, true, EFF_PURE, B),
  op(OP_NUM_BINOP, "num.binop", SLOT_VAL, SLOT_VAL, true, EFF_PURE, B),
  op(OP_NUM_CMP, "num.cmp", SLOT_VAL, SLOT_VAL, true, EFF_PURE, B),
  op(OP_STR_CONCAT, "str.concat", SLOT_VAL, SLOT_VAL, true, A, B),
  op(OP_STR_JOIN, "str.join", SLOT_NONE, SLOT_EXTRA, true, A, B, [], true),
  op(OP_STRICT_EQ, "strict.eq", SLOT_VAL, SLOT_VAL, true, R, B),
  op(OP_TRUTHY, "truthy", SLOT_VAL, SLOT_NONE, true, R, B),
  op(OP_BOOL_NOT, "bool.not", SLOT_VAL, SLOT_NONE, true, EFF_PURE, B),
  op(OP_CONVERT_WIDEN, "convert.widen", SLOT_VAL, SLOT_TYPE, true, EFF_PURE, B),
  op(OP_CONVERT_COERCE, "convert.coerce", SLOT_VAL, SLOT_TYPE, true, A | T, B),
  op(OP_CLASS_NEW, "class.new", SLOT_DEF, SLOT_IMM, true, A, B),
  op(OP_ARR_NEW, "arr.new", SLOT_TYPE, SLOT_EXTRA, true, A, B, [SLOT_IMM], true),
  op(OP_CALL, "call", SLOT_DEF, SLOT_EXTRA, true, C | T, B, [], true),
  op(OP_INTRINSIC, "intrinsic", SLOT_IMM, SLOT_EXTRA, true, C | T, B, [], true),
  op(OP_NULLISH_TEST, "nullish.test", SLOT_VAL, SLOT_NONE, true, EFF_PURE, B),
  // call.closure and convert.check are generic ops that stay until MIRᵢ (a canonical all-Value indirect call and a checked unbox):
  // their emitted form does not depend on the closed world, so they are registered as shared
  op(OP_CALL_CLOSURE, "call.closure", SLOT_VAL, SLOT_EXTRA, true, C | T, B, [], true),
  op(OP_CONVERT_CHECK, "convert.check", SLOT_VAL, SLOT_TYPE, true, T, B),
  // closure.make(targetDef, birth, captures…): captures go into environment slots in order (all SlotKind::Value)
  op(OP_CLOSURE_MAKE, "closure.make", SLOT_DEF, SLOT_EXTRA, true, A, B, [SLOT_IMM], true),
  // The .rodata static closure of a module-level function without captures (dev: the whole object is in prog_root.ll, `@lith_sclo.*`)
  op(OP_CLOSURE_STATIC, "closure.static", SLOT_DEF, SLOT_NONE, true, EFF_PURE, B),
  op(OP_ENV_GET, "env.get", SLOT_VAL, SLOT_IMM, true, R, B),
  // env.set(clo, slot, v): adds one capture slot to a freshly built closure (a self-referencing local `const go = () => go()`, see m1-lower-hir)
  op(OP_ENV_SET, "env.set", SLOT_VAL, SLOT_EXTRA, false, W, B, [SLOT_IMM, SLOT_VAL], false, 0b10),
  op(OP_BOX_NEW, "box.new", SLOT_VAL, SLOT_IMM, true, A, B, [], false, 0b1),
  op(OP_BOX_GET, "box.get", SLOT_VAL, SLOT_NONE, true, R, B),
  op(OP_BOX_SET, "box.set", SLOT_VAL, SLOT_VAL, false, W, B, [], false, 0b10),
  // obj.new(birth, shapeIdx, values…): a shape object, all slots SlotKind::Value; shapeIdx indexes MirModule.shapes (list of property name StrIds)
  op(OP_OBJ_NEW, "obj.new", SLOT_IMM, SLOT_EXTRA, true, A, B, [SLOT_IMM], true),
  op(OP_TYPEOF, "typeof", SLOT_VAL, SLOT_NONE, true, R, B),
  op(OP_INSTANCEOF, "instanceof", SLOT_VAL, SLOT_DEF, true, R, B),
  op(OP_INSTANCEOF_VALUE, "instanceof.value", SLOT_VAL, SLOT_VAL, true, R | T, B),
  op(OP_STR_CMP, "str.cmp", SLOT_VAL, SLOT_VAL, true, R, B),
  // Frame-local slots: the slot number indexes the function's localSlots
  op(OP_LOCAL_GET, "local.get", SLOT_IMM, SLOT_NONE, true, R, B),
  op(OP_LOCAL_SET, "local.set", SLOT_IMM, SLOT_VAL, false, W, B),
  op(OP_CONST_I32, "const.i32", SLOT_IMM, SLOT_NONE, true, EFF_PURE, B),
  op(OP_NUM_IS_I32, "num.is_i32", SLOT_VAL, SLOT_NONE, true, EFF_PURE, B),
  op(OP_NUM_TO_I32, "num.to_i32", SLOT_VAL, SLOT_NONE, true, EFF_PURE, B),
  // TDZ of module globals: check / set the "initialized" flag slot of the global
  op(OP_TDZ_CHECK, "tdz.check", SLOT_DEF, SLOT_STR, false, R | T, B),
  op(OP_TDZ_MARK, "tdz.mark", SLOT_DEF, SLOT_NONE, false, W, B),
  op(OP_CORO_LOAD_VALUE, "coro.load.value", SLOT_VAL, SLOT_NONE, true, EFF_PURE, G),
  op(OP_CORO_LOAD_MODE, "coro.load.mode", SLOT_VAL, SLOT_NONE, true, EFF_PURE, G),
  // coro.load(frame, slot) / coro.save(frame, slot, v): frame slots are all SlotKind::Value; save writes a heap slot (m4-insert-drc inserts the write barrier)
  op(OP_CORO_LOAD, "coro.load", SLOT_VAL, SLOT_IMM, true, R, B),
  op(OP_CORO_SAVE, "coro.save", SLOT_VAL, SLOT_EXTRA, false, W, B, [SLOT_IMM, SLOT_VAL], false, 0b10),

  op(OP_FIELD_GET, "field.get", SLOT_VAL, SLOT_EXTRA, true, R, I, [SLOT_DEF_OPT, SLOT_STR]),
  op(OP_FIELD_SET, "field.set", SLOT_VAL, SLOT_EXTRA, false, W | T, I, [SLOT_DEF_OPT, SLOT_STR, SLOT_VAL], false, 0b10),
  op(OP_ARR_GET, "arr.get", SLOT_VAL, SLOT_VAL, true, R, B),
  op(OP_ARR_LEN, "arr.len", SLOT_VAL, SLOT_NONE, true, R, B),
  op(OP_SEND_TABLE, "send.table", SLOT_VAL, SLOT_EXTRA, true, C | T, I, [SLOT_STR], true),
  // May allocate: an i64 (and on a narrow target an i32 outside the Smi range) gets a heap box. The
  // allocation is a GC checkpoint without a catchable failure (M5 allocChecked), like every EFF_ALLOC op.
  op(OP_REP_BOX, "rep.box", SLOT_VAL, SLOT_NONE, true, A, I),
  op(OP_REP_CONV, "rep.conv", SLOT_VAL, SLOT_NONE, true, EFF_PURE, I),
  op(OP_REP_UNBOX, "rep.unbox", SLOT_VAL, SLOT_DEF_OPT, true, T, I),
  op(OP_RC_INC, "rc.inc", SLOT_VAL, SLOT_NONE, false, W, I),
  op(OP_RC_DEC, "rc.dec", SLOT_VAL, SLOT_NONE, false, W | EFF_OBSERVE, I),
  // Dispatch tables by property name (generated in prog_root, dispatching by type_id to class fields / shape slots): read, write, `in`
  op(OP_HAS_TABLE, "has.table", SLOT_VAL, SLOT_STR, true, R | T, I),
  op(OP_GET_TABLE, "get.table", SLOT_VAL, SLOT_STR, true, R | T, I),
  op(OP_SET_TABLE, "set.table", SLOT_VAL, SLOT_EXTRA, false, W | T, I, [SLOT_STR, SLOT_VAL]),
  op(OP_ARR_SET, "arr.set", SLOT_VAL, SLOT_EXTRA, false, W | A | T, B, [SLOT_VAL, SLOT_VAL]),
  op(OP_DBG_SAFEPOINT, "dbg.safepoint", SLOT_IMM, SLOT_EXTRA, false, C | EFF_OBSERVE, B, [], true),
  op(OP_ALLOC_STACK, "alloc.stack", SLOT_DEF_OPT, SLOT_IMM, true, W, I),
]);

function buildOps(list: readonly OpInfo[]): (OpInfo | undefined)[] {
  const out: (OpInfo | undefined)[] = [];
  for (let i = 0; i <= OP_MAX; i++) out.push(undefined);
  for (const info of list) {
    if (out[info.op] !== undefined) throw new Error(`duplicate MIR opcode ${info.op}`);
    out[info.op] = info;
  }
  return out;
}

/** Reads whose result only the operand values decide (strings and an object's class never change): no effect, no failure. */
export const VALUE_READS: ReadonlySet<number> = new Set([OP_TYPEOF, OP_TRUTHY, OP_STRICT_EQ, OP_STR_CMP, OP_INSTANCEOF]);

export function opInfo(code: number): OpInfo {
  const info = code >= 0 && code <= OP_MAX ? OPS[code] : undefined;
  if (info === undefined) throw new RangeError(`unknown MIR opcode ${code}`);
  return info;
}

export function packWord0(code: number, subop = 0, flags = 0): number {
  return (code & 0xff) | ((subop & 0xff) << 8) | (flags & ~0xffff);
}
export function opOfWord(w0: number): number { return w0 & 0xff; }
export function subopOfWord(w0: number): number { return (w0 >>> 8) & 0xff; }
export function flagsOfWord(w0: number): number { return w0 & ~0xffff; }

// The birth operand of allocation instructions and which instructions allocate are decided by birthOf / birthAllocOp of mir-cert-verify.gen.ts.
