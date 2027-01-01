// The primitives of the `intrinsic` opcode: the representation of parameters and results, and the effects, by
// number. The number is the IntrinsicId of the front end's HK_INTRINSIC (INTR_* of `fe/passes/t5/t5-libbind.ts`: arithmetic, lengths and type
// tests that become LLVM instructions, and INTR_REGISTRY_BASE + IN_* for the registry), plus the back end's own IN_CORO_* and IN_STRING_AT.
// m4-legalize-rep takes representations from here, and emit/ir/m5-registry.ts emits by the same number. An unknown number is an ICE.
// Run-time operations that only std implements are no primitives: the front end calls std's language items directly (t5-lang.ts).

import {
  INTRINSICS as REGISTRY, ST_BYTES, ST_BIGINT, ST_OBJECT, ST_BOOLEAN, ST_BOOLEAN_ARRAY, ST_F32,
  ST_F64, ST_I32, ST_I64, ST_INDEX, ST_NEVER, ST_NUMBER, ST_NUMBER_ARRAY, ST_READONLY_UNKNOWN_ARRAY, ST_STRING, ST_STRING_ARRAY, ST_THIS_FN,
  ST_UNKNOWN, ST_UNKNOWN_ARRAY, ST_VOID, sigText, type IntrinsicDef, type IntrinsicSig,
} from "../../hir/intrinsics/registry-defs.ts";
import { INTR_REGISTRY_BASE } from "../../fe/shared/registry.ts";
import type { IntRange } from "../optimization/opt-rules.gen.ts";
import {
  IN_CORO_AG_RETURN, IN_CORO_AG_START, IN_CORO_AG_THROW, IN_CORO_AG_YIELD, IN_CORO_ASYNC_AWAIT, IN_CORO_ASYNC_RETURN,
  IN_CORO_ASYNC_START, IN_CORO_ASYNC_THROW, IN_CORO_GEN_DELEGATE, IN_CORO_GEN_RETURN, IN_CORO_GEN_START, IN_CORO_GEN_THROW, IN_CORO_MODULE_START,
  IN_CORO_GEN_YIELD, IN_CORO_ITER_OPEN, IN_CORO_ASYNC_ITER_OPEN, IN_CORO_AG_DELEGATE_CALL, IN_CORO_AG_DELEGATE_STEP,
  IN_CORO_AG_DELEGATE_NO_THROW, IN_STRING_AT, IN_STRBUF_APPEND, IN_STRBUF_NEW, IN_STRBUF_STRING, IN_STR_CODE_UNITS, IN_STR_HASH, REP_BOOL, REP_F32, REP_F64, REP_I32, REP_I64,
  REP_NONE, REP_REF, REP_VALUE, REP_VOID,
} from "../ir/ops.ts";

export interface IntrinsicInfo {
  readonly id: number;
  readonly name: string;
  /** Representations of the fixed parameters. */
  readonly params: readonly number[];
  /** Representation of the variable arguments after them; REP_NONE = no more arguments allowed. */
  readonly rest: number;
  /** Representation of the result; REP_VOID = none. */
  readonly ret: number;
  readonly throws: boolean;
  /**
   * For the coroutine primitives (IN_CORO_*, from m1-corosplit): the language item of std. m4-lower-open-poly turns the primitive into a direct
   * call of it with the same arguments (std is always in the program; without the item it is an ICE).
   */
  readonly lang?: string;
  /** The entry of a registry primitive (`src/hir/intrinsics/registry-defs.ts`); emit/ir/m5-registry.ts looks up `reg.name`. */
  readonly reg?: IntrinsicDef;
  /**
   * Bit mask of the index parameters (ST_INDEX: an integer in [0, 2^53) that the caller has checked). Arguments m3-narrow-int has proved to be
   * integers are passed as i64 (m4-legalize-rep); emission always uses i64 for them and converts an f64 (emitIntrinsic of emit/ir/m5-registry.ts).
   */
  readonly index?: number;
  /** The result is an index (ST_INDEX): m3-narrow-int may make it MTY_INT (i64); emission always produces an i64. */
  readonly indexResult?: boolean;
}

function entry(id: number, name: string, params: readonly number[], ret: number, rest: number = REP_NONE, throws = false): IntrinsicInfo {
  return { id, name, params, rest, ret, throws };
}

function coro(id: number, name: string, lang: string, params: readonly number[], ret: number): IntrinsicInfo {
  return { id, name, params, rest: REP_NONE, ret, throws: true, lang };
}

const F = REP_F64;
const V = REP_VALUE;
const LIST: readonly IntrinsicInfo[] = [
  // Coroutines (m1-corosplit): implemented by language items only, so these representations are never used
  coro(IN_CORO_ASYNC_START, "coro.async_start", "asyncStart", [REP_REF], REP_REF),
  coro(IN_CORO_MODULE_START, "coro.module_start", "moduleStart", [REP_REF], REP_VOID),
  coro(IN_CORO_ASYNC_AWAIT, "coro.async_await", "asyncAwait", [V, V], REP_VOID),
  coro(IN_CORO_ASYNC_RETURN, "coro.async_return", "asyncReturn", [V, V], REP_VOID),
  coro(IN_CORO_ASYNC_THROW, "coro.async_throw", "asyncThrow", [V, V], REP_VOID),
  coro(IN_CORO_GEN_START, "coro.gen_start", "genStart", [REP_REF], REP_REF),
  coro(IN_CORO_GEN_YIELD, "coro.gen_yield", "genYield", [V, V], REP_VOID),
  coro(IN_CORO_GEN_RETURN, "coro.gen_return", "genReturn", [V, V], REP_VOID),
  coro(IN_CORO_GEN_THROW, "coro.gen_throw", "genThrow", [V, V], REP_VOID),
  coro(IN_CORO_GEN_DELEGATE, "coro.gen_delegate", "genDelegate", [V, V, F, V], F),
  coro(IN_CORO_AG_START, "coro.ag_start", "agStart", [REP_REF], REP_REF),
  coro(IN_CORO_AG_YIELD, "coro.ag_yield", "agYield", [V, V], REP_VOID),
  coro(IN_CORO_AG_RETURN, "coro.ag_return", "agReturn", [V, V], REP_VOID),
  coro(IN_CORO_AG_THROW, "coro.ag_throw", "agThrow", [V, V], REP_VOID),
  coro(IN_CORO_ITER_OPEN, "coro.iter_open", "iterOpen", [V], REP_REF),
  coro(IN_CORO_ASYNC_ITER_OPEN, "coro.async_iter_open", "asyncIterOpen", [V], REP_REF),
  coro(IN_CORO_AG_DELEGATE_CALL, "coro.ag_delegate_call", "agDelegateCall", [REP_REF, F, V], F),
  coro(IN_CORO_AG_DELEGATE_STEP, "coro.ag_delegate_step", "agDelegateStep", [REP_REF, V], REP_BOOL),
  coro(IN_CORO_AG_DELEGATE_NO_THROW, "coro.ag_delegate_no_throw", "agDelegateNoThrow", [V], REP_VOID),
  // `s[i]` on a string: emitted in place (emit/ir/m5-registry.ts)
  entry(IN_STRING_AT, "string.at", [REP_REF, F], REP_VALUE),
  // The string buffers of m3-string-builder (emit/ir/m5-registry.ts)
  entry(IN_STR_CODE_UNITS, "str.codeUnits", [F], REP_REF, F, true),
  // string-keyed dispatch (switch-dispatch.ts): the header hash, emit/ir/m5-registry.ts
  entry(IN_STR_HASH, "string.hash", [REP_REF], REP_I32),
  entry(IN_STRBUF_NEW, "strbuf.new", [REP_REF], REP_REF, REP_NONE, true),
  entry(IN_STRBUF_APPEND, "strbuf.append", [REP_REF, REP_REF], REP_VOID, REP_NONE, true),
  entry(IN_STRBUF_STRING, "strbuf.string", [REP_REF], REP_REF, REP_NONE, true),
];

// ---- Private std registry signatures ----

/** The type of a registry signature (ST_* of registry-defs.ts) as a representation. */
function sigTypeRep(t: number): number {
  switch (t) {
    case ST_NUMBER: case ST_F64: case ST_INDEX: return REP_F64;
    case ST_I32: return REP_I32;
    case ST_I64: return REP_I64;
    case ST_F32: return REP_F32;
    case ST_BOOLEAN: return REP_BOOL;
    case ST_BYTES: case ST_STRING: case ST_OBJECT:
    case ST_NUMBER_ARRAY: case ST_BOOLEAN_ARRAY: case ST_STRING_ARRAY: case ST_UNKNOWN_ARRAY: case ST_READONLY_UNKNOWN_ARRAY:
      return REP_REF;
    case ST_UNKNOWN: case ST_BIGINT: case ST_THIS_FN: return REP_VALUE;
    case ST_VOID: case ST_NEVER: return REP_VOID;
    default: return REP_NONE;
  }
}

/** The representations of a registry signature; undefined when it has a type the dev back end cannot represent. */
export function registryReps(sig: IntrinsicSig): { readonly params: number[]; readonly ret: number } | undefined {
  const params = sig.params.map((p) => sigTypeRep(p.type));
  const ret = sigTypeRep(sig.ret);
  if (params.includes(REP_NONE) || params.includes(REP_VOID) || ret === REP_NONE) return undefined;
  return { params, ret };
}

// Byte loads (registry rows with a load ByteElem) read inside storage std has bounds-checked: the emitter loads directly.
const nonThrowing = new Set([
  "arr.len", "str.len", "str.code", "is.string", "is.number", "is.boolean", "is.null", "is.undefined", "is.function", "is.array", "is.bigint",
  "bytes.len", "bytes.isDetached",
]);

function registryEntries(): IntrinsicInfo[] {
  const out: IntrinsicInfo[] = [];
  REGISTRY.forEach((d, k) => {

    const reps = registryReps(d.sig);
    if (reps === undefined) throw new Error(`mir/intrinsics: registry entry ${d.name}${sigText(d.sig)} has a signature the dev backend cannot represent`);
    const index = d.sig.params.reduce((m, p, j) => (p.type === ST_INDEX ? m | (1 << j) : m), 0);
    out.push({ id: INTR_REGISTRY_BASE + k, name: d.name, params: reps.params, rest: REP_NONE, ret: reps.ret, throws: !nonThrowing.has(d.name) && d.elem?.access !== "load", reg: d, index, indexResult: d.sig.ret === ST_INDEX });
  });
  return out;
}

export const INTRINSICS: ReadonlyMap<number, IntrinsicInfo> = new Map([...LIST, ...registryEntries()].map((e) => [e.id, e]));

export function intrinsicInfo(id: number): IntrinsicInfo | undefined {
  return INTRINSICS.get(id);
}

/**
 * The integer range of a byte load of an integer element (registry ByteElem): m3-narrow-int may type the result MTY_INT, then
 * M4 gives it REP_I64 and M5 extends the loaded bits to i64 instead of converting them to double. undefined for anything else.
 */
export function intLoadRange(info: IntrinsicInfo): IntRange | undefined {
  const e = info.reg?.elem;
  if (e === undefined || e.access !== "load" || !e.int) return undefined;
  return e.signed ? { lo: -(2 ** (e.bits - 1)), hi: 2 ** (e.bits - 1) - 1 } : { lo: 0, hi: 2 ** e.bits - 1 };
}

/**
 * Argument k is the value of a byte store of an integer element: an integer (MTY_INT) argument goes as REP_I64 and M5 keeps its
 * low bits (the same bits as ToInt32 of the number), any other number goes as f64 through ToInt32.
 */
export function isIntStoreValue(info: IntrinsicInfo, k: number): boolean {
  const e = info.reg?.elem;
  return e !== undefined && e.access === "store" && e.int && k === 2;
}

export function isIndexParam(info: IntrinsicInfo, k: number): boolean {
  return k < 31 && ((info.index ?? 0) & (1 << k)) !== 0;
}

export function intrinsicParamRep(info: IntrinsicInfo, k: number): number | undefined {
  if (k < info.params.length) return info.params[k];
  return info.rest === REP_NONE ? undefined : info.rest;
}
