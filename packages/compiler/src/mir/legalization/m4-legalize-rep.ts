import { liveAtBlockEntries } from "../analysis/derived.ts";
// Pass 16 `m4-legalize-rep`: gives each value a physical representation (rep) and inserts explicit rep.box / rep.unbox at uses whose representation differs.
//   - an instruction result takes the "natural representation" of its opcode (const.num -> f64, field.get -> field slot kind, send.table -> value, ...);
//   - block parameters take the representation of their type, function parameters the direct entry signature (calleeSig, shared with the emitter so both sides agree);
//   - uses convert as the opcode requires: narrow -> value is rep.box; value -> narrow is a checked rep.unbox (R1 / R1': for REP_REF check the
//     heap pointer, for a concrete class also the preorder interval, for a string the string type; scalars check the tag; failure throws TypeError).
// The result of a call to a void callee is dropped; if it was used, it is redefined as const.undef.

import { makeDefKey, splitDefKey, type DefKey, type ModuleKey } from "../../hir/ids.ts";
import { fixedResultRep } from "../verification/mir-cert-verify.gen.ts";
import { isSubtypeOf } from "../../hir/types/subtype-driver.ts";
import { TY_INTERSECTION, TY_TPARAM, TY_UNION } from "../../hir/types/types.ts";
import { fieldStorageRep } from "../ir/object-layout.ts";
import { BOP_BIT_OR, BOP_USHR, UOP_BIT_NOT, UOP_POS } from "../../hir/schema.ts";
import { DECL_CTOR, DECL_FLAG_AMBIENT, DECL_FUNC, DECL_GETTER, DECL_METHOD, DECL_SETTER, DECL_FLAG_STATIC } from "../../hir/tree/segment.ts";
import type { MirBody } from "../ir/body.ts";
import { FK_CTOR, FK_INIT, FK_METHOD } from "../ir/body.ts";
import { MirIce } from "../verification/ice.ts";
import { isSubclassOf } from "../facts/m2-solve-tfa.ts";
import type { MirInstance } from "../optimization/m3-instantiate.ts";
import { F_CHECK_AT_USE, F_CALLEE_PROVEN, F_CHECKED, F_PROVEN, PROOF_FIELD, OP_ARR_GET, OP_ARR_LEN, OP_ARR_NEW, OP_ARR_SET, OP_BOOL_NOT, OP_BOX_GET, OP_BOX_NEW, OP_BOX_SET, OP_CALL, OP_ALLOC_STACK, OP_CALL_CLOSURE, OP_CLASS_NEW, OP_CLOSURE_MAKE, OP_CLOSURE_STATIC, OP_CONST_BOOL, OP_CONST_I32, OP_CONST_NULL, OP_CONST_NUM, OP_CONST_STR, OP_CONST_UNDEF, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, OP_CORO_LOAD, OP_CORO_LOAD_MODE, OP_CORO_LOAD_VALUE, OP_CORO_SAVE, OP_ENV_GET, OP_ENV_SET, OP_FIELD_GET, OP_FIELD_SET, OP_GET_TABLE, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_HAS_TABLE, OP_INSTANCEOF_VALUE, OP_INTRINSIC, OP_LOCAL_GET, OP_LOCAL_SET, OP_NULLISH_TEST, OP_NUM_BINOP, OP_NUM_CMP, OP_NUM_IS_I32, OP_NUM_TO_I32, OP_NUM_UNOP, OP_OBJ_NEW, OP_REP_BOX, OP_REP_CONV, OP_REP_UNBOX, OP_SEND_TABLE, OP_SET_TABLE, OP_STR_CMP, OP_STR_CONCAT, OP_STR_JOIN, OP_DBG_SAFEPOINT, OP_STRICT_EQ, OP_TDZ_CHECK, OP_TDZ_MARK, OP_TRUTHY, REP_BOOL, REP_F32, REP_F64, REP_I32, REP_I64, REP_NAMES, REP_NONE, REP_REF, REP_U32, REP_VALUE, REP_VOID, SLOT_VAL, T_BR, T_RETURN, T_SWITCH, MTY_INT, MTY_UNKNOWN, MTY_UNDEFINED, T_THROW, VK_INST, VK_PARAM, opInfo, packWord0 } from "../ir/ops.ts";
import { rawType } from "../verification/mir-cert-verify.gen.ts";
import { TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY } from "../../emit/ir/m5-abi.gen.ts";
import { narrowFieldOracle, narrowStoreProven, narrowStoreType, unconstrainedReturn } from "../verification/verify.ts";
import { type DeclView, fieldNamed, subtypeCtxOf, type ProgramView } from "../ir/program-view.ts";
import { intLoadRange, intrinsicInfo, intrinsicParamRep, isIndexParam, isIntStoreValue } from "../lowering/intrinsics.ts";
import { guardCaptureRep } from "../analysis/type-guards.gen.ts";
import { enters } from "../ir/enters.ts";
import { RT_BINDINGS_MODULE, CLS_NUMBER, CLS_STRING, guardsTuple, isPureCallableGuard, arrayElemOf, boxInnerOf, classDefOf, classOf, funcSigOf, funcThisTypeOf, repOfType, type TypeLookup } from "../ir/type-class.ts";

export interface DirectSig {
  /** Parameter representations (self first for functions with self: always REP_REF for methods / constructors, by T for `function (this: T)`). */
  readonly params: readonly number[];
  readonly ret: number;
  /** The callee declaration belongs to `RT_BINDINGS_MODULE` (`lith:internal:runtime`). */
  readonly rtBinding?: boolean | undefined;
  /** The declared return type when the call hands back a bare reference its callee may have claimed (returnsClaimedRef), else 0. */
  readonly claimedRet?: number | undefined;
}

/**
 * Direct entry signature of a coroutine step function `<decl>@step(co, mode, value)` (m1-lower-coro.ts): always
 * `(Value, f64, Value) -> void`. It is synthesized by the back end, is not in the front end's declarations, and is recognized by `MirFunc.coroStep`.
 */
const CORO_STEP_SIG: DirectSig = { params: [REP_VALUE, REP_F64, REP_VALUE], ret: REP_VOID };
const INIT_SIG: DirectSig = { params: [], ret: REP_VOID };
const EMPTY_REPS: readonly number[] = [];
const EMPTY_CLASSES: readonly (string | undefined)[] = [];

const calleeSigCache = new WeakMap<ProgramView, Map<string, DirectSig>>(); // detour-ok: pure declaration signature cache per ProgramView
const callParamClassesCache = new WeakMap<ProgramView, Map<string, readonly (string | undefined)[]>>(); // detour-ok: pure parameter nominal-class cache per ProgramView

/**
 * Direct entry signature from the callee's declared type, shared by caller and callee. `fn` is the callee's own MIR (present only when emitting
 * its body or adapter entry): distinguishes module initializers (FK_INIT), constructors / methods and coroutine step functions.
 */
export function calleeSig(view: ProgramView, defKey: string, fn?: { readonly kind: number; readonly coroStep?: boolean }): DirectSig {
  if (fn?.coroStep === true) return CORO_STEP_SIG;
  const kind = fn?.kind;
  if (kind === FK_INIT) return INIT_SIG;
  let cache = calleeSigCache.get(view);
  if (cache === undefined) {
    cache = new Map<string, DirectSig>(); // detour-ok: per-ProgramView DirectSig lookup table
    calleeSigCache.set(view, cache);
  }
  const cacheKey = kind === undefined ? defKey : `${kind}\u0000${defKey}`;
  const hit = cache.get(cacheKey);
  if (hit !== undefined) return hit;
  const decl = view.decl(defKey);
  if (decl === undefined) throw new MirIce("", -1, `no declaration for callee ${defKey}`);
  const sig = funcSigOf(view.types, decl.type);
  if (sig === undefined) throw new MirIce(decl.moduleKey, -1, `callee ${defKey} has no function type`);
  // an ambient (native class) constructor has no receiver and returns the object Rust allocated: a plain function of its signature
  const isCtor = kind === FK_CTOR || (decl.kind === DECL_CTOR && (decl.flags & DECL_FLAG_AMBIENT) === 0);
  const instanceMember = decl.kind === DECL_METHOD || decl.kind === DECL_GETTER || decl.kind === DECL_SETTER;
  const hasSelf = isCtor || kind === FK_METHOD || (kind === undefined && instanceMember && (decl.flags & DECL_FLAG_STATIC) === 0);
  // `function (this: T)` and static members that use this (T = typeof C): this is the first parameter, represented by T (structural type / class
  // is ref, number / boolean is scalar, unknown is Value)
  const thisType = decl.kind === DECL_FUNC || (decl.flags & DECL_FLAG_STATIC) !== 0 ? funcThisTypeOf(view.types, decl.type) : 0;
  // Optional parameters (including those with defaults) may receive a filled-in undefined: always Value (the default is written back in the body)
  const params = sig.params.map(p => p.optional ? REP_VALUE : slotRep(repOfType(view.types, p.type)));
  const self = hasSelf ? [REP_REF] : thisType !== 0 ? [slotRep(repOfType(view.types, thisType))] : [];
  const computed: DirectSig = {
    params: [...self, ...params],
    ret: returnRep(view, decl, repOfType(view.types, sig.ret)),
    rtBinding: decl.moduleKey === RT_BINDINGS_MODULE,
    claimedRet: returnsClaimedRef(view.types, sig.ret) ? sig.ret : 0,
  };
  cache.set(cacheKey, computed);
  return computed;
}

/**
 * The representation a direct entry returns. `void` says the caller should not use the result, not that there is none: the body may
 * `return cb()`, and its caller sees that value. Only a function without a TypeScript body, one whose result nothing can read (a
 * constructor, a setter) and one proven to return nothing (m2-void-returns.ts, closed world) have an entry without a result.
 */
function returnRep(view: ProgramView, decl: DeclView, declared: number): number {
  if (declared !== REP_VOID || decl.kind === DECL_CTOR || decl.kind === DECL_SETTER || (decl.flags & DECL_FLAG_AMBIENT) !== 0 ||
      decl.moduleKey === RT_BINDINGS_MODULE || view.returnsNothing?.(decl.defKey) === true) return declared;
  return REP_VALUE;
}

function callParamClassesOf(view: ProgramView, defKey: string): readonly (string | undefined)[] {
  let cache = callParamClassesCache.get(view);
  if (cache === undefined) {
    cache = new Map<string, readonly (string | undefined)[]>(); // detour-ok: per-ProgramView parameter class-def cache
    callParamClassesCache.set(view, cache);
  }
  const hit = cache.get(defKey);
  if (hit !== undefined) return hit;
  const types = funcSigOf(view.types, view.decl(defKey)?.type ?? 0)?.params ?? [];
  const sig = calleeSig(view, defKey);
  const lead = sig.params.length - types.length; // self / this parameters come first
  let hasAny = false;
  const out: (string | undefined)[] = [];
  for (let k = 0; k < sig.params.length; k++) {
    const cls = k >= lead && k - lead < types.length ? classDefOf(view.types, types[k - lead]!.type) : undefined;
    if (cls !== undefined) hasAny = true;
    out.push(cls);
  }
  const result = hasAny ? out : EMPTY_CLASSES;
  cache.set(defKey, result);
  return result;
}

/**
 * Register representation -> parameter / return representation: f64, bool, ref and machine types (i32 / i64 / f32) pass as is, others (bigint, multi-slot, ...) box into value.
 */
export function slotRep(rep: number): number {
  return rep === REP_F64 || rep === REP_BOOL || rep === REP_REF || isMachineRep(rep) ? rep : REP_VALUE;
}

/** Representations of machine types (std-internal i32 / u32 / i64 / f32). */
export function isMachineRep(rep: number): boolean {
  return rep === REP_I32 || rep === REP_U32 || rep === REP_I64 || rep === REP_F32;
}

/** Number representations convertible by rep.conv (between f64 and machine types, any pair). */
function isNumericRep(rep: number): boolean {
  return rep === REP_F64 || isMachineRep(rep);
}

/** Content representation of a capture box: numbers and booleans go in CapturedScalarObject (TYPE_CAPTURED_SCALAR), the rest in CapturedValueObject. */
export function boxRep(view: Pick<ProgramView, "types">, boxType: number): number {
  const inner = boxInnerOf(view.types, boxType);
  if (inner === undefined) return REP_VALUE;
  return guardCaptureRep(repOfType(view.types, inner));
}

/** Representation of a local frame slot. */
export function localRep(view: ProgramView, type: number): number {
  return slotRep(repOfType(view.types, type));
}

/**
 * Representation of a module global slot: always Value in dev. An out-of-bounds read at top level (`const v = xs[5]`) gives undefined
 * (usable as in JS without unboxing), and a Float64 slot of declared type number cannot hold it; unboxing happens at uses after the read (R1').
 */
export function globalRep(view: ProgramView, defKey: string): number {
  const d = view.decl(defKey);
  if (d === undefined) throw new MirIce("", -1, `no declaration for global ${defKey}`);
  return REP_VALUE;
}

function declaredField(view: ProgramView, classDef: string, name: string) {
  const cls = view.classInfo(classDef);
  const f = cls === undefined ? undefined : fieldNamed(cls, name);
  if (f === undefined) throw new MirIce("", -1, `no field ${classDef}.${name}`);
  return f;
}

export function fieldRep(view: ProgramView, classDef: string, name: string): number {
  return fieldStorageRep(view, declaredField(view, classDef, name));
}

/** Static element representation. Aliasing may change the actual storage kind. */
export function arrayElementRep(view: Pick<ProgramView, "types">, arrType: number): number {
  const elem = arrayElemOf(view.types, arrType);
  return elem === undefined ? REP_VALUE : repOfType(view.types, elem);
}

/** Storage kind of an array literal (`kind` is the array's TypeId: TYPE_VALUE_ARRAY / TYPE_NUMBER_ARRAY, m5-abi.gen.ts) and element representation. */
export function arrayStorage(view: Pick<ProgramView, "types">, arrType: number): { readonly kind: number; readonly rep: number } {
  const rep = arrayElementRep(view, arrType);
  if (rep === REP_F64) return { kind: TYPE_NUMBER_ARRAY, rep: REP_F64 };
  return { kind: TYPE_VALUE_ARRAY, rep: REP_VALUE };
}

/** The storage an arr.new or box.new initialiser must fit, also used before legalization by M3. */
export function initializerRep(view: Pick<ProgramView, "types">, body: MirBody, i: number): number {
  return body.op(i) === OP_ARR_NEW ? arrayStorage(view, body.a(i)).rep : boxRep(view, body.valueType(body.result(i)));
}

const TABLE_SPECIAL_PREFIX = new Map<string, string>([
  [makeDefKey(RT_BINDINGS_MODULE as ModuleKey, "tableGet"), "lithrt_table_get_"],
  [makeDefKey(RT_BINDINGS_MODULE as ModuleKey, "tableSet"), "lithrt_table_set_"],
  [makeDefKey(RT_BINDINGS_MODULE as ModuleKey, "tableHas"), "lithrt_table_has_"],
  [makeDefKey(RT_BINDINGS_MODULE as ModuleKey, "tableDelete"), "lithrt_table_delete_"],
  [makeDefKey(RT_BINDINGS_MODULE as ModuleKey, "tableGetOrInsert"), "lithrt_table_get_or_insert_"],
]);

// Only a physical double or a checked string pointer may bypass the Value ABI.
// In particular a statically string-typed read that still has REP_VALUE stays generic.
export function runtimeCall(view: ProgramView, body: MirBody, def: string, args: readonly number[], sig: DirectSig): {
  readonly name: string;
  readonly symbol?: string | undefined;
  readonly sig: DirectSig;
} {
  const name = splitDefKey(def as DefKey).declPath;
  const key = args[1];
  const prefix = TABLE_SPECIAL_PREFIX.get(def);
  if (key === undefined || prefix === undefined) return { name, sig };
  const rep = body.valueRep(key);
  if (rep !== REP_F64 && !(rep === REP_REF && classOf(view.types, body.valueType(key)) === CLS_STRING)) return { name, sig };
  const params = [...sig.params];
  params[1] = rep;
  const suffix = rep === REP_F64 ? "number" : "string";
  return { name: name + (rep === REP_F64 ? "Number" : "String"), symbol: prefix + suffix, sig: { params, ret: sig.ret } };
}

export function legalizeRep(view: ProgramView, inst: MirInstance): void {
  const mod = inst.module;
  const fn = inst.func;
  const body = fn.body;
  const ice = (i: number, what: string): MirIce => new MirIce(mod.moduleKey, i >= 0 ? body.instSites.get(i) : -1, `m4-legalize-rep (${inst.defKey}): ${what}`);
  const sig = calleeSig(view, inst.defKey, fn);
  if (sig.params.length !== fn.params.length) throw ice(-1, `signature has ${sig.params.length} params, body ${fn.params.length}`);
  fn.params.forEach((p, k) => body.setValueRep(p, sig.params[k]!));
  if (fn.env >= 0) body.setValueRep(fn.env, REP_REF);
  const rules = new RepRules(view, inst);
  const narrowField = narrowFieldOracle(view);
  // A function type alone is not evidence: property/array reads may hold any Value.
  // Record the proof before operand legalization inserts representation conversions.
  const callable = (value: number): boolean => {
    const v = body.resolve(value);
    if (body.valueKind(v) === VK_PARAM) return body.valueRep(v) === REP_REF && isPureCallableGuard(view.types, body.valueType(v));
    if (body.valueKind(v) !== VK_INST) return false;
    const i = body.valueDef(v), op = body.op(i);
    if (op === OP_CLOSURE_MAKE || op === OP_CLOSURE_STATIC) return true;
    if (op === OP_CONVERT_CHECK) return body.b(i) === body.valueType(v) && isPureCallableGuard(view.types, body.valueType(v));
    return op === OP_CONVERT_WIDEN && callable(body.a(i));
  };
  const claimedRetOf = (i: number): number => calleeSig(view, view.canonical(mod.def(body.a(i)))).claimedRet ?? 0;
  const blocks = body.blockOrder();
  const closureCalls: number[] = []; // detour-ok: single-pass OP_CALL_CLOSURE index for provenance + return contract checks
  const claimed: number[] = []; // detour-ok: OP_CALL index consumed by the return contract below
  for (const b of blocks) {
    for (const p of body.blockParams(b)) {
      body.setValueRep(p, slotRep(repOfType(view.types, body.valueType(p))));
    }
    for (let i = body.firstInst(b); i >= 0; i = body.nextInst(i)) {
      if (body.op(i) === OP_CALL_CLOSURE) closureCalls.push(i);
      else if (body.op(i) === OP_CALL && body.result(i) >= 0 && claimedRetOf(i) !== 0) claimed.push(i);
    }
  }
  for (const i of closureCalls) {
    body.setFlags(i, (body.flags(i) & ~F_CALLEE_PROVEN) | (callable(body.a(i)) ? F_CALLEE_PROVEN : 0));
  }

  // R1: the call site's selected return contract checks the raw boxed result.
  // Devirtualised calls are OP_CALL; unresolved closures retain their identity.
  /** What the call `i` hands back enters the type of its result. */
  const entersAfter = (i: number, raw: number, type: number, result: number): void => {
    let last = i;
    enters(view.types, body, type, raw, (op, t, v) => {
      const r = t === type ? result : body.newValue(VK_INST, t, -1);
      last = body.insertInstAfter(last, packWord0(op), r, v, t, body.instSites.get(i));
      return r;
    });
  };
  if (closureCalls.length > 0) {
    const unconstrained = unconstrainedReturn(view.types);
    for (const i of closureCalls) {
      const result = body.result(i);
      if (result < 0) continue;
      const type = body.valueType(result);
      // mir-cert-verify.gen.ts closureReturnOk certifies each decision below (proof closureReturnOk_sound)
      if (rawType(type) || unconstrained(type)) continue;
      // The certificate follows three conversions to the closure (knownCalleeDef); a longer chain keeps the check
      let steps = 3;
      const callee = body.stripWiden(body.a(i), () => steps-- > 0, true);
      if (body.valueKind(callee) === VK_INST) {
        const def = body.valueDef(callee);
        if (body.op(def) === OP_CLOSURE_MAKE || body.op(def) === OP_CLOSURE_STATIC) {
          const decl = view.decl(mod.def(body.a(def)));
          const ret = decl === undefined ? undefined : funcSigOf(view.types, decl.type)?.ret;
          if (ret !== undefined && isSubtypeOf(subtypeCtxOf(view), ret, type)) {
            continue;
          }
        }
      }
      const raw = body.newValue(VK_INST, MTY_UNKNOWN, i);
      body.setResult(i, raw);
      entersAfter(i, raw, type, result);
    }
  }

  // A direct call of a generic function: the same contract, for the references its uses would take unchecked.
  for (const i of claimed) {
    const result = body.result(i), type = body.valueType(result), ret = claimedRetOf(i);
    if (rawType(type) || isSubtypeOf(subtypeCtxOf(view), ret, type) || unconstrainedReturn(view.types)(type)) continue;
    const raw = body.newValue(VK_INST, ret, i);
    body.setResult(i, raw);
    entersAfter(i, raw, type, result);
  }

  // Block order can visit a higher slot first. Keep the write lists dense.
  const locals = fn.localSlots.map((): number[] => []);
  const directCalls: number[] = []; // detour-ok: OP_CALL index for RT_BINDINGS_MODULE key-widening strip
  const views: number[] = []; // detour-ok: F_CHECK_AT_USE index, consumed by 1b and by the final alias step
  // 1. The natural representation of results
  for (const b of blocks) {
    for (let i = body.firstInst(b); i >= 0;) {
      const next = body.nextInst(i);
      const op = body.op(i);
      if (op === OP_LOCAL_SET) locals[body.a(i)]!.push(body.b(i));
      else if (op === OP_CALL) directCalls.push(i);
      else if (op === OP_CONVERT_WIDEN && (body.flags(i) & F_CHECK_AT_USE) !== 0) views.push(i);
      const r = body.result(i);
      if (r >= 0) {
        const rep = rules.natural(i);
        if (rep === REP_VOID) {
          body.setResult(i, -1);
          body.insertInstAfter(i, packWord0(OP_CONST_UNDEF), r, 0, 0);
          body.setValueRep(r, REP_VALUE);
        } else if (rep === REP_NONE) {
          throw ice(i, `no representation rule for ${opInfo(body.op(i)).name}`);
        } else {
          body.setValueRep(r, rep);
        }
      }
      i = next;
    }
  }

  // 1b. Block parameters: a checked unbox can fail and must not sit on an edge (arguments of a conditional branch are evaluated before the branch,
  // so it would also throw on the other path: the undefined of `xs[10] ?? -1` goes to rhs but would be unboxed to number before the branch).
  // Narrow block parameters with a Value argument flowing in become Value, to a fixpoint; the unbox stays at uses after the block parameter
  const receivesValue = (writes: number[]): boolean => writes.some((v) => body.valueRep(body.resolve(v)) === REP_VALUE);
  for (let changed = true; changed;) {
    changed = false;
    // The undefined of an out-of-bounds arr[i] must not be checked-unboxed at a slot write.
    // Narrow slots widen monotonically to the same fixpoint; reads keep the declared type and unboxing stays at uses (R1 / R1').
    for (let slot = 0; slot < locals.length; slot++) {
      const writes = locals[slot]!;
      if (writes.length === 0 || localRep(view, fn.localSlots[slot]!) === REP_VALUE || !receivesValue(writes)) continue;
      (fn.localSlots as number[])[slot] = MTY_UNKNOWN; // m3-instantiate gives each instance a fresh array
      changed = true;
    }
    for (const i of views) {
      // F_CHECK_AT_USE: the result of an inlined direct call stays Value like a call result, unboxed by result type at its uses
      if (body.valueRep(body.result(i)) === REP_VALUE || body.valueRep(body.resolve(body.a(i))) !== REP_VALUE) continue;
      body.setValueRep(body.result(i), REP_VALUE);
      changed = true;
    }
    for (const b of blocks) {
      if (locals.length > 0) for (const i of body.instsOf(b)) {
        if (body.op(i) === OP_LOCAL_GET && body.result(i) >= 0) {
          body.setValueRep(body.result(i), localRep(view, fn.localSlots[body.a(i)]!));
        }
      }
      for (const e of body.edges(b)) {
        const params = body.blockParams(e.target);
        e.args.forEach((a, k) => {
          const p = params[k]!;
          const pr = body.valueRep(p);
          // Block parameters of machine types (i32 / i64 / f32) widen too: unbox at uses, not before the jump edge with a check
          if (pr !== REP_VALUE && body.valueRep(body.resolve(a)) === REP_VALUE) {
            body.setValueRep(p, REP_VALUE);
            changed = true;
          }
        });
      }
    }
  }

  // Inlining adds a widening at each return. Only a read of the exact
  // declared type can use the ordinary field conversion here. Its narrow-storage
  // oracle still rejects mixed, deletable and possibly uninitialized slots.
  // Matching representations alone would miss e.g. a literal constraint.
  const exactFieldRead = (v: number, type: number): boolean => {
    if (body.valueKind(v) !== VK_INST || body.valueType(v) !== type) return false;
    const get = body.valueDef(v);
    if (body.op(get) !== OP_FIELD_GET || body.fixOperand(get, 0) < 0) return false;
    const cls = view.canonical(mod.def(body.fixOperand(get, 0)));
    return declaredField(view, cls, mod.string(body.fixOperand(get, 1))).type === type;
  };

  // See through key widenings before legalization lowers them to boxes. Never
  // cross a checked conversion or infer a physical rep from a generic parameter.
  for (const i of directCalls) {
    const def = view.canonical(mod.def(body.a(i)));
    const target = calleeSig(view, def);
    if (!target.rtBinding) continue;
    const args = body.listOperands(i);
    const key = args[1];
    if (key === undefined) continue;
    const source = body.stripWiden(key, () => true);
    if (key === source) continue;
    args[1] = source;
    if (runtimeCall(view, body, def, args, target).sig !== target) body.setB(i, body.allocExtra([args.length, ...args]));
  }

  // 2. Conversions at uses
  // targetCls: the class the consumer requires (when a direct call parameter type is a class). Unboxing to REP_REF checks the preorder interval of the
  // narrower of source and target type: with bivariance (`handle(d: Dog)` overrides `handle(a: Animal)`) the argument's static type is wider than the parameter, and checking only the source would let other classes through.
  const conv = (v: number, to: number, block: number, before: number, at: number, targetCls?: string): number => {
    const from = body.valueRep(v);
    if (from === to) return v;
    // An integer number (MTY_INT, m3-narrow-int) is a number in an i64 register: boxing and unboxing go through f64 (the box of REP_I64 itself is an 8-byte integer box)
    const isNumber = classOf(view.types, body.valueType(v)) === CLS_NUMBER;
    if (from === REP_I64 && to === REP_VALUE && isNumber) return conv(conv(v, REP_F64, block, before, at), to, block, before, at);
    if (from === REP_VALUE && to === REP_I64 && isNumber) return conv(conv(v, REP_F64, block, before, at), to, block, before, at);
    if (to === REP_VALUE) {
      // i32 (the exitKind of finally, etc.) is boxed only into coroutine frames (m1-corosplit: values across suspension points), stored as a number
      if (from !== REP_F64 && from !== REP_BOOL && from !== REP_REF && !isMachineRep(from)) throw ice(at, `cannot box ${REP_NAMES[from]}`);
      return insertConv(body, block, before, OP_REP_BOX, v, REP_VALUE, -1, 0, at);
    }
    if (isNumericRep(from) && isNumericRep(to)) return insertConv(body, block, before, OP_REP_CONV, v, to, -1, 0, at);
    if (from === REP_VALUE && (to === REP_F64 || to === REP_BOOL || to === REP_REF || isMachineRep(to))) {
      let cls = -1;
      let target: string | undefined;
      if (to === REP_REF) {
        target = narrowerClass(view, classDefOf(view.types, body.valueType(v)), targetCls);
        if (target !== undefined) cls = mod.internDef(target);
      }
      // A value read from a narrowly stored field needs no check; the certificate checks with the same oracle
      if (body.valueKind(v) === VK_INST && body.op(body.valueDef(v)) === OP_FIELD_GET) {
        const get = body.valueDef(v);
        if (body.fixOperand(get, 0) >= 0 && narrowField(mod.def(body.fixOperand(get, 0)), mod.string(body.fixOperand(get, 1)), to, target)) {
          const r = insertConv(body, block, before, OP_REP_UNBOX, v, to, cls, F_PROVEN, at);
          body.setOp(body.valueDef(r), OP_REP_UNBOX, PROOF_FIELD);
          return r;
        }
      }
      return insertConv(body, block, before, OP_REP_UNBOX, v, to, cls, F_CHECKED, at);
    }
    // No value has both of two different unboxed representations. The source types are at odds here, as where the checker narrowed a
    // value to `never`: the code is not reached, or the types were wrong. Then the checked unboxing throws the TypeError.
    if (from !== REP_VOID && to !== REP_VOID && from !== REP_NONE && to !== REP_NONE)
      return conv(conv(v, REP_VALUE, block, before, at), to, block, before, at, targetCls);
    throw ice(at, `no conversion ${REP_NAMES[from]} -> ${REP_NAMES[to]} for v${v}`);
  };

  // The writing half of narrow field storage: a slot that is read without a check takes only a value known to have the declared type.
  // The static type of an array or tuple element, or of another object's property, is no such knowledge: an alias may have written it.
  const narrowStored = (v: number, i: number, block: number): number => {
    const type = narrowStoreType(view, mod, body, i);
    if (type === undefined || narrowStoreProven(view, mod, body, v, type)) return v;
    // The representations are settled here, so a widening is written as the conversion it stands for
    return enters(view.types, body, type, v, (op, t, x) => {
      if (op === OP_CONVERT_WIDEN && t !== type) return conv(x, REP_VALUE, block, i, i);
      const stored = body.newValue(VK_INST, type, -1);
      body.setValueRep(stored, REP_REF);
      if (op === OP_CONVERT_CHECK) body.insertInstBefore(block, i, packWord0(op), stored, x, type, body.instSites.get(i));
      else body.insertInstBefore(block, i, packWord0(OP_REP_UNBOX, 0, F_CHECKED), stored, conv(x, REP_VALUE, block, i, i), -1, body.instSites.get(i));
      return stored;
    });
  };
  for (const b of blocks) {
    for (const i of body.instsOf(b)) {
      const want = rules.operands(i);
      const wantCls = rules.operandClasses(i);
      let k = 0;
      body.forEachSlot(i, (kind, pos) => {
        if (kind !== SLOT_VAL) return;
        const cls = wantCls[k];
        const need = want[k++];
        if (need === undefined || need === REP_NONE) return;
        const v = body.resolve(body.readSlot(i, pos));
        const c = conv(k === 2 && body.op(i) === OP_FIELD_SET ? narrowStored(v, i, b) : v, need, b, i, i, cls);
        if (c !== v) body.writeSlot(i, pos, c);
      });
      if (body.op(i) === OP_CONVERT_WIDEN || body.op(i) === OP_CORO_LOAD_VALUE || body.op(i) === OP_CORO_LOAD_MODE) {
        // Widening: the result takes the representation of the target type, and once the operand converts to it the result is that value (alias). No copy instruction
        // is left: the emitter names values in layout order, and a copy used in an earlier block (a local written in a handler block and read at the join, m1-lower-hir writeLocal) would be referenced before its definition
        const r = body.result(i);
        const v = body.resolve(body.a(i));
        // A widening that has to unbox checks its destination contract. A stale
        // singleton on the boxed source cannot justify rejecting another destination member.
        const to = body.valueRep(r);
        if (body.valueRep(v) === REP_VALUE && (to === REP_REF || to === REP_F64 || to === REP_BOOL) &&
            !exactFieldRead(v, body.valueType(r))) {
          // The source asserts nothing here, so a tuple is only asked to be an array (guardsTuple)
          if (guardsTuple(view.types, body.valueType(r))) {
            body.setOp(i, OP_REP_UNBOX, 0);
            body.setFlags(i, F_CHECKED);
            body.setB(i, -1);
            continue;
          }
          body.setOp(i, OP_CONVERT_CHECK);
          body.setB(i, body.valueType(r));
          continue;
        }
        const c = conv(v, to, b, i, i);
        // Later uses still need the view's type for their checks: it becomes an alias after the last of them.
        if ((body.flags(i) & F_CHECK_AT_USE) !== 0) {
          body.setA(i, c);
          continue;
        }
        body.makeAlias(r, c);
        body.removeInst(i);
      }
    }
    const term = body.termOp(b);
    const tv = body.termVal(b);
    if (term === T_BR) body.setTermVal(b, conv(body.resolve(tv), REP_BOOL, b, -1, -1));
    else if (term === T_SWITCH) body.setTermVal(b, conv(body.resolve(tv), REP_I32, b, -1, -1));
    else if (term === T_THROW) body.setTermVal(b, conv(body.resolve(tv), REP_VALUE, b, -1, -1));
    else if (term === T_RETURN) {
      if (sig.ret === REP_VOID) body.setTermVal(b, -1);
      else if (tv < 0) {
        // `return;` in a function whose return type includes undefined: returns undefined (only a Value representation can hold it)
        if (sig.ret !== REP_VALUE) throw ice(-1, `b${b}: value-less return in a function returning ${REP_NAMES[sig.ret]}`);
        const u = body.newValue(VK_INST, MTY_UNDEFINED, -1);
        body.setValueRep(u, REP_VALUE);
        body.appendInst(b, packWord0(OP_CONST_UNDEF), u, 0, 0);
        body.setTermVal(b, u);
      }
      // The caller takes a returned instance for one of the class without a check
      else body.setTermVal(b, conv(body.resolve(tv), sig.ret, b, -1, -1, classDefOf(view.types, fn.retType)));
    }
    const edges = body.edges(b);
    if (edges.length > 0) {
      const next = edges.map((e) => {
        const params = body.blockParams(e.target);
        return { target: e.target, args: e.args.map((a, k) => conv(body.resolve(a), body.valueRep(params[k]!), b, -1, -1)) };
      });
      body.setEdges(b, next);
    }
  }
  for (const i of views) {
    body.makeAlias(body.result(i), body.a(i));
    body.removeInst(i);
  }
  body.flattenAliases();
  if (view.inspect) materializePollRoots(view, inst);
}

/** M4 fixes the root list before DRC insertion. Poll operands are ordinary SSA
 * uses, hence subject to the same definition, dominance and exception-edge checks as calls.
 * No scalar boxing or reading through object pointers is permitted here. */
function materializePollRoots(view: ProgramView, inst: MirInstance): void {
  const fn = inst.func;
  const body = fn.body;
  // Only a source slot that survived coroutine splitting owns write-back.
  if (body.debugOrigins) for (const [id, origin] of body.debugOrigins) {
    const index = origin.slot;
    if (index === undefined || index >= fn.localSlots.length) continue;
    const rep = localRep(view, fn.localSlots[index]!);
    const kind = rep === REP_BOOL ? "bool" : rep === REP_I32 || rep === REP_U32 ? "i32" : rep === REP_F64 ? "f64" : undefined;
    if (kind) body.debugOrigins.set(id, { ...origin, home: { index, rep, kind } });
  }
  const entries = liveAtBlockEntries(body);
  const managed = (rep: number): boolean => rep === REP_REF || rep === REP_VALUE;
  for (const b of entries.keys()) {
    const live = new Set<number>();
    for (const target of body.successors(b)) {
      for (const v of entries.get(target)!) live.add(v);
    }
    for (const e of body.edges(b)) for (const v of e.args) live.add(v);
    const tv = body.termVal(b);
    if (tv >= 0) live.add(tv);
    for (const i of body.instsOf(b).reverse()) {
      if (body.op(i) === OP_DBG_SAFEPOINT) {
        const roots = body.listOperands(i);
        for (const v of roots) live.add(v);
        for (const v of live) if (managed(body.valueRep(v)) && !body.isStackObject(v) && !roots.includes(v)) roots.push(v);
        // EH slots are zero/undefined-initialized by the prologue. Corosplit
        // has replaced suspended local slots with boxed environment accesses.
        for (let slot = 0; slot < fn.localSlots.length; slot++) {
          const type = fn.localSlots[slot]!;
          const rep = localRep(view, type);
          if (!managed(rep)) continue;
          const v = body.newValue(VK_INST, type, -1);
          body.setValueRep(v, rep);
          body.insertInstBefore(b, i, packWord0(OP_LOCAL_GET), v, slot, 0, body.instSites.get(i));
          roots.push(v);
        }
        body.setB(i, body.allocExtra([roots.length, ...roots]));
      } else {
        live.delete(body.result(i));
        for (const v of body.valueOperands(i)) live.add(v);
      }
    }
  }
}

function insertConv(body: MirBody, block: number, before: number, code: number, v: number, rep: number, b: number, flags: number, at: number): number {
  const r = body.newValue(VK_INST, body.valueType(v), -1);
  body.setValueRep(r, rep);
  body.insertInstBefore(block, before, packWord0(code, 0, flags), r, v, b, at >= 0 ? body.instSites.get(at) : -1);
  return r;
}

/**
 * A direct call hands back a value of this type without a check: a type parameter bounded by an object type is a bare
 * reference (REP_REF), which no use unboxes, and `as T` in the callee may have claimed it. Strings are
 * exempt: every string has the same layout.
 */
export function returnsClaimedRef(types: TypeLookup, ret: number): boolean {
  if (ret <= 0 || repOfType(types, ret) !== REP_REF || classOf(types, ret) === CLS_STRING) return false;
  const open = (t: number): boolean => {
    const e = types.getType(t);
    return e?.tag === TY_TPARAM || ((e?.tag === TY_UNION || e?.tag === TY_INTERSECTION) && e.members.some(open));
  };
  return open(ret);
}

/** Result representation and operand requirements of each opcode. */
/** The narrower of two classes: if one is a (transitive) subclass of the other, the subclass; if unrelated or one is missing, the target (if any), else the source. */
function narrowerClass(view: ProgramView, source: string | undefined, target: string | undefined): string | undefined {
  if (source === undefined || target === undefined) return target ?? source;
  return isSubclassOf(view, source, target) ? source : target;
}

class RepRules {
  private readonly view: ProgramView;
  private readonly inst: MirInstance;

  constructor(view: ProgramView, inst: MirInstance) {
    this.view = view;
    this.inst = inst;
  }

  private get body(): MirBody { return this.inst.func.body; }
  private def(i: number): string { return this.inst.module.def(i); }
  private str(i: number): string { return this.inst.module.string(i); }

  private intrinsic(i: number): NonNullable<ReturnType<typeof intrinsicInfo>> {
    const info = intrinsicInfo(this.body.a(i));
    if (info === undefined) throw new MirIce(this.inst.module.moduleKey, -1, `intrinsic ${this.body.a(i)} is not in mir/lowering/intrinsics.ts`);
    return info;
  }

  natural(i: number): number {
    const { view, body } = this;
    const fixed = fixedResultRep(body.op(i));
    if (fixed !== REP_NONE) return fixed;
    switch (body.op(i)) {
      case OP_GLOBAL_GET: return globalRep(view, this.def(body.a(i)));
      // Integer results proven by m3-narrow-int are MTY_INT (i64); the rest are f64
      case OP_CONST_NUM: case OP_NUM_UNOP: case OP_NUM_BINOP: return body.valueType(body.result(i)) === MTY_INT ? REP_I64 : REP_F64;
      case OP_CORO_LOAD_VALUE: case OP_CORO_LOAD_MODE: case OP_CONVERT_WIDEN: case OP_CONVERT_CHECK: return slotRep(repOfType(view.types, body.valueType(body.result(i))));
      case OP_CALL: return calleeSig(view, view.canonical(this.def(body.a(i)))).ret;
      case OP_INTRINSIC: {
        // an integer result (a byte offset / length, a byte load of an integer element) that m3-narrow-int typed MTY_INT
        const info = this.intrinsic(i);
        const intResult = info.indexResult === true || intLoadRange(info) !== undefined;
        return intResult && body.valueType(body.result(i)) === MTY_INT ? REP_I64 : info.ret;
      }
      case OP_FIELD_GET: return body.fixOperand(i, 0) < 0 ? REP_VALUE : fieldRep(view, this.def(body.fixOperand(i, 0)), this.str(body.fixOperand(i, 1)));
      case OP_BOX_GET: return boxRep(view, body.valueType(body.resolve(body.a(i))));
      case OP_LOCAL_GET: return localRep(view, this.inst.func.localSlots[body.a(i)]!);
      case OP_ARR_LEN: return body.valueType(body.result(i)) === MTY_INT ? REP_I64 : REP_F64;
      default: return REP_NONE;
    }
  }

  /**
   * The class each SLOT_VAL operand requires (for direct calls and frame slots: given when the declared parameter or slot type is a class; undefined for self and other operands).
   * When m4 unboxes to REP_REF it checks the preorder interval of the narrower of this and the source type.
   */
  operandClasses(i: number): readonly (string | undefined)[] {
    const { view, body } = this;
    if (body.op(i) === OP_LOCAL_SET) return [classDefOf(view.types, this.inst.func.localSlots[body.a(i)]!)];
    if (body.op(i) !== OP_CALL) return EMPTY_CLASSES;
    return callParamClassesOf(view, view.canonical(this.def(body.a(i))));
  }

  /** The representation each SLOT_VAL operand requires (in forEachSlot order); REP_NONE = any. */
  operands(i: number): readonly number[] {
    const { view, body } = this;
    const countSlots = (): number => {
      let c = 0;
      body.forEachSlot(i, (kind) => { if (kind === SLOT_VAL) c++; });
      return c;
    };
    const all = (rep: number): number[] => Array.from({ length: countSlots() }, () => rep);
    switch (body.op(i)) {
      case OP_GLOBAL_SET: return [globalRep(view, this.def(body.a(i)))];
      case OP_NUM_UNOP: case OP_NUM_BINOP: case OP_NUM_CMP: return numOperands(view, body, i);
      case OP_NUM_IS_I32: case OP_NUM_TO_I32: return all(REP_F64);
      case OP_CONVERT_CHECK: {
        // A conversion involving machine types (`5 as i32`, i32 -> number): the operand first converts to the representation of the result (rep.conv / checked unbox)
        const from = body.valueRep(body.resolve(body.a(i)));
        const to = body.valueRep(body.result(i));
        return isMachineRep(from) || isMachineRep(to) ? [to] : [REP_NONE];
      }
      case OP_TRUTHY: {
        const rep = body.valueRep(body.resolve(body.a(i)));
        return [rep === REP_I64 ? REP_I64 : isMachineRep(rep) ? REP_F64 : REP_NONE];
      }
      case OP_STR_CONCAT: case OP_STR_JOIN: case OP_STR_CMP: return all(REP_REF);
      case OP_BOOL_NOT: return [REP_BOOL];
      case OP_NULLISH_TEST: return [REP_VALUE];
      case OP_INSTANCEOF_VALUE: return [REP_VALUE, REP_VALUE];
      case OP_STRICT_EQ: {
        const l = body.resolve(body.a(i));
        const r = body.resolve(body.b(i));
        const lr = body.valueRep(l);
        const rr = body.valueRep(r);
        if (lr === rr && (lr === REP_F64 || lr === REP_BOOL || lr === REP_I32 || lr === REP_U32 || lr === REP_I64)) return [lr, rr];
        if (isNumericRep(lr) && isNumericRep(rr)) return [REP_F64, REP_F64];
        if (lr === REP_REF && rr === REP_REF && classOf(view.types, body.valueType(l)) === CLS_STRING && classOf(view.types, body.valueType(r)) === CLS_STRING) return [REP_REF, REP_REF];
        return [REP_VALUE, REP_VALUE];
      }
      case OP_ARR_NEW: case OP_BOX_NEW: return all(initializerRep(view, body, i));
      case OP_CALL: {
        const def = view.canonical(this.def(body.a(i)));
        const sig = calleeSig(view, def);
        if (sig.rtBinding) {
          return runtimeCall(view, body, def, body.listOperands(i), sig).sig.params;
        }
        const n = countSlots();
        if (sig.params.length !== n) throw new MirIce("", -1, `call ${this.def(body.a(i))}: ${n} args for ${sig.params.length} params`);
        return sig.params;
      }
      case OP_INTRINSIC: {
        const info = this.intrinsic(i);
        const out: number[] = [];
        const args = body.valueOperands(i);
        const n = args.length;
        for (let k = 0; k < n; k++) {
          const rep = intrinsicParamRep(info, k);
          if (rep === undefined) throw new MirIce(this.inst.module.moduleKey, body.instSites.get(i), `intrinsic ${info.name}: ${n} args`);
          // Index parameters and values written by integer-element byte stores: integer-represented arguments are passed as i64 (same rule as array indices)
          out.push(isIndexParam(info, k) || isIntStoreValue(info, k) ? indexRep(body, args[k]!) : rep);
        }
        if (n < info.params.length) throw new MirIce(this.inst.module.moduleKey, body.instSites.get(i), `intrinsic ${info.name}: ${n} args for ${info.params.length}`);
        return out;
      }
      case OP_SEND_TABLE: case OP_CLOSURE_MAKE: case OP_OBJ_NEW: case OP_GET_TABLE: case OP_SET_TABLE: case OP_HAS_TABLE:
        return all(REP_VALUE);
      case OP_CALL_CLOSURE: {
        const n = countSlots();
        const out: number[] = [REP_REF];
        for (let k = 1; k < n; k++) out.push(REP_VALUE);
        return out;
      }
      case OP_FIELD_GET: return [REP_REF];
      case OP_FIELD_SET: return [REP_REF, body.fixOperand(i, 0) < 0 ? REP_VALUE : fieldRep(view, this.def(body.fixOperand(i, 0)), this.str(body.fixOperand(i, 1)))];
      // Integer-represented indices (m3-narrow-int) are used as i64, else f64
      case OP_ARR_GET: return [REP_REF, indexRep(body, body.b(i))];
      case OP_ARR_SET: return [REP_REF, indexRep(body, body.fixOperand(i, 0)), REP_VALUE];
      case OP_ARR_LEN: case OP_ENV_GET: case OP_BOX_GET: case OP_CORO_LOAD: return [REP_REF];
      case OP_ENV_SET: case OP_CORO_SAVE: return [REP_REF, REP_VALUE];
      case OP_BOX_SET: return [REP_REF, boxRep(view, body.valueType(body.resolve(body.a(i))))];
      case OP_DBG_SAFEPOINT: return all(REP_VALUE);
      case OP_LOCAL_SET: return [localRep(view, this.inst.func.localSlots[body.a(i)]!)];
      case OP_CLASS_NEW: case OP_ALLOC_STACK: case OP_CONST_NUM: case OP_CONST_STR: case OP_CONST_BOOL: case OP_CONST_NULL: case OP_CONST_UNDEF:
      case OP_CONST_I32: case OP_GLOBAL_GET: case OP_LOCAL_GET: case OP_CLOSURE_STATIC: case OP_TDZ_CHECK: case OP_TDZ_MARK:
        return EMPTY_REPS;
      default: return all(REP_NONE);
    }
  }
}

/** Representation of an array index: integer-represented indices as i64, else f64. */
function indexRep(body: MirBody, v: number): number {
  return isIntRep(body.valueRep(body.resolve(v))) ? REP_I64 : REP_F64;
}

/** Integer representations (MTY_INT of m3-narrow-int, and machine i32 / u32). */
function isIntRep(rep: number): boolean {
  return rep === REP_I32 || rep === REP_U32 || rep === REP_I64;
}

/**
 * Operand representations of number operations: arithmetic with an i64 result (`+ - * %`, negation) takes i64 on both sides; bit operations keep
 * integer operands (truncated to i32 at emission), others take f64; comparisons compare as i64 when both sides are integer, else as f64.
 */
function numOperands(_view: ProgramView, body: MirBody, i: number): number[] {
  const ops = body.valueOperands(i).map((v) => body.valueRep(body.resolve(v)));
  const code = body.op(i);
  const sub = body.subop(i);
  if (code === OP_NUM_UNOP && sub === UOP_POS && ops[0] === REP_VALUE) return [REP_VALUE];
  if (code === OP_NUM_CMP && ops.every(r => r === REP_U32)) return ops;
  if (code === OP_NUM_CMP) return ops.every(isIntRep) ? ops.map(() => REP_I64) : ops.map(() => REP_F64);
  const bitwise = code === OP_NUM_UNOP ? sub === UOP_BIT_NOT : sub >= BOP_BIT_OR && sub <= BOP_USHR;
  if (bitwise) return ops.map((r) => (isIntRep(r) ? r : REP_F64));
  return ops.map(() => (body.valueRep(body.result(i)) === REP_I64 ? REP_I64 : REP_F64));
}
