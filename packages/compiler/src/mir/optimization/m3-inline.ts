import type { ParameterInfo } from "../ir/type-class.ts";
// Inline from immutable, program-typed MIR before representation legalization.
import { BOP_EQ } from "../../hir/schema.ts";
import { TY_NEVER } from "../../hir/types/types.ts";
import { isSubtypeOf } from "../../hir/types/subtype-driver.ts";
import { FK_CTOR, FK_METHOD, FK_NORMAL, type InlinedCall, type MirBody } from "../ir/body.ts";
import { computeLoops } from "../analysis/derived.ts";
import { foldLocalUnshadowedProbes, type MirInstance } from "./m3-instantiate.ts";
import type { ClosedWorldPlan } from "../facts/m2-solve-tfa.ts";
import { calleeSig, isMachineRep, returnsClaimedRef, slotRep } from "../legalization/m4-legalize-rep.ts";
import {
  F_CHECK_AT_USE, F_CTOR_STORE, OP_FIELD_SET, OP_PROP_GET, OP_PROP_HAS, OP_PROP_SET, OP_ELEM_GET, OP_ELEM_SET, OP_SEND, OP_BOX_NEW,
  OP_FIELD_GET, shapeBase, MTY_BOOLEAN, OP_STRICT_EQ, T_BR, MTY_UNDEFINED, MTY_UNKNOWN, OP_DBG_SAFEPOINT, OP_ENV_GET, OP_ENV_SET, OP_CALL_CLOSURE, OP_CLOSURE_MAKE, OP_CONST_UNDEF, OP_CONVERT_CHECK, OP_ARR_NEW, OP_CALL, OP_CLASS_NEW, OP_CLOSURE_STATIC, OP_CONVERT_WIDEN, OP_OBJ_NEW,
  REP_REF, REP_VALUE, REP_VOID, SLOT_DEF, SLOT_DEF_OPT, SLOT_EXTRA, SLOT_STR, SLOT_VAL, F_TDZ_EARLY,
  CALLC_THIS, T_JUMP, T_RETURN, T_SWITCH, VK_BLOCK_PARAM, VK_INST, VK_PARAM, opInfo, packWord0,
} from "../ir/ops.ts";
import { enters } from "../ir/enters.ts";
import { subtypeCtxOf, type ProgramView } from "../ir/program-view.ts";
import type { ProvenNarrow } from "../facts/release-facts.ts";
import { funcSigOf, guardReadsElements, guardsTuple, isArrayLike, isPureCallableGuard, repOfType } from "../ir/type-class.ts";
import { unconstrainedReturn } from "../verification/verify.ts";

// Check both the initial shape trial and later inline candidates. Otherwise
// a small helper can reintroduce the very dispatch or construction we excluded.
export function unsafeShapeCopy(view: ProgramView, body: MirBody): boolean {
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    const op = body.op(i);
    if (op === OP_PROP_GET || op === OP_PROP_HAS || op === OP_PROP_SET ||
        op === OP_ELEM_GET || op === OP_ELEM_SET || op === OP_SEND ||
        op === OP_CLASS_NEW || op === OP_OBJ_NEW || op === OP_CLOSURE_MAKE || op === OP_BOX_NEW) return true;
  }
  // Legalization can introduce checked unboxes even without convert.check.
  for (let v = 0; v < body.valueCount; v++) {
    const t = body.valueType(v);
    if (t > 0 && guardReadsElements(view.types, t)) return true;
  }
  return false;
}

/**
 * The cost model (one for both entries): a callee's size is its block count plus live instruction count, of its current body
 * (callees are optimized first, release-pipeline.ts bottomUp, so this includes what was inlined into it). A call site
 * inside a loop of the caller copies a callee up to INLINE_MAX_SIZE, and the calls inside the copy are visited the same
 * way; a site outside every loop copies only a tiny callee (COLD_MAX_SIZE: accessors, wrappers), a plain-size one that
 * receives a fresh array literal (its allocation goes away in m3-sroa-array), or a plain-size one that leaves the caller
 * within INLINE_MAX_SIZE. Copying larger bodies at cold sites made callers bigger without being run more often, and a
 * bigger callee then no longer fit at the loop sites of its own callers (release .o -8%, fewer
 * retired instructions on every benchmark); a caller that stays within INLINE_MAX_SIZE still fits there. A callee
 * that receives a known closure for a parameter it calls goes up to HOF_MAX_SIZE. A caller takes at most CALLER_BUDGET of
 * copied size in total.
 */
export const INLINE_MAX_SIZE = 54;
const COLD_MAX_SIZE = 12;
const HOF_MAX_SIZE = 100;
const CALLER_BUDGET = 2400;
const MAX_INLINE_DEPTH = 4;

/** Called for every allocation (by result value) the inliner copies from `callee` into `caller` (escape-report.ts FateLog.copied). */
export type CopiedAllocation = (caller: MirInstance, copy: number, callee: MirInstance, src: number) => void;

/**
 * `only`: visit just these call sites (the direct calls the access rewrite made in freshly inlined copies, m3-inline-small).
 * `copied`: told about each copied allocation.
 */
export function inlineSmall(
  view: ProgramView, caller: MirInstance, funcs: ReadonlyMap<string, MirInstance>, narrow: ProvenNarrow,
  options: { hof?: ClosedWorldPlan; only?: ReadonlySet<number>; inlineCallbacks?: boolean; copied?: CopiedAllocation | undefined },
): number {
  const body = caller.func.body;
  const { hof, only, inlineCallbacks = true, copied } = options;
  const callerSig = calleeSig(view, caller.defKey, caller.func);
  // Snapshot the calls, last first within each block: splitting after a call moves (renumbers) only the rows after it,
  // which were visited already. The calls inside a copy are visited right after it (the same order), up to
  // MAX_INLINE_DEPTH callees deep and never into a callee already on the chain (recursion).
  const calls = body.blockOrder().flatMap(b => body.instsOf(b).filter(i => body.op(i) === OP_CALL && (only === undefined || only.has(i))).reverse());
  const shadowReadDef = view.langItem("shadowRead");
  const shadowedDef = view.langItem("shadowed");
  const isShadowProbe = (i: number): boolean => {
    if (body.op(i) !== OP_CALL) return false;
    const key = view.canonical(caller.module.def(body.a(i)));
    return key === shadowReadDef || key === shadowedDef;
  };
  let deferProbes = !hof && only === undefined && (shadowReadDef !== undefined || shadowedDef !== undefined);
  let sawDeferredProbe = false;
  const inLoop = new Set<number>(); // detour-ok: loop block membership local to this inlineSmall run
  const refreshLoops = (): void => {
    inLoop.clear();
    for (const loop of computeLoops(body)) for (const b of loop.blocks) inLoop.add(b);
  };
  refreshLoops();
  let budget = CALLER_BUDGET;
  // What makes errors stays a call, but counts as if it was copied: a check with a cold `throw new RangeError()` would be small
  // enough otherwise, and hot callers would take in the code of the throw.
  const sizes = new Map<MirInstance, number>(); // detour-ok: per-inlineSmall cache of immutable callee sizes
  const sizeOf = (inst: MirInstance): number => {
    let n = sizes.get(inst);
    if (n !== undefined) return n;
    sizes.set(inst, 0);
    const src = inst.func.body;
    n = liveSize(src, i => {
      const made = src.op(i) === OP_CALL ? funcs.get(view.canonical(inst.module.def(src.a(i)))) : undefined;
      return made !== undefined && view.makesErrors(made.defKey) ? sizeOf(made) : 0;
    });
    sizes.set(inst, n);
    return n;
  };
  let callerSize = sizeOf(caller);
  let count = 0;
  interface CalleeFacts {
    readonly size: number;
    valuelessReturn: boolean | undefined;
    unsafeShape: boolean | undefined;
  }
  const calleeFacts = new Map<MirBody, CalleeFacts>(); // detour-ok: per-inlineSmall cache of immutable callee body metrics
  const factsOf = (callee: MirInstance): CalleeFacts => {
    const src = callee.func.body;
    let f = calleeFacts.get(src);
    if (f === undefined) {
      f = { size: sizeOf(callee), valuelessReturn: undefined, unsafeShape: undefined };
      calleeFacts.set(src, f);
    }
    return f;
  };
  const visit = (i: number, chain: readonly string[], loopy: boolean): void => {
    if (deferProbes && isShadowProbe(i)) { sawDeferredProbe = true; return; }
    const callee = funcs.get(view.canonical(caller.module.def(body.a(i))));
    if (!callee || callee.defKey === caller.defKey || chain.includes(callee.defKey)) return;
    const fn = callee.func;
    // Respect M5's cold noinline contract before cloning a throwing body into a loop.
    if (view.types.getType(fn.retType)?.tag === TY_NEVER || view.makesErrors(callee.defKey)) return;
    // A method's or constructor's receiver is its first parameter (the direct call passes it first, as m3-specialize-access and
    // the release pipeline's constructor lowering write the call)
    const plain = fn.kind === FK_NORMAL ? !fn.hasSelf : fn.kind === FK_METHOD || fn.kind === FK_CTOR;
    if (!plain || fn.env >= 0 || fn.coroStep || fn.localSlots.length) return;
    const args = body.listOperands(i);
    if (hof) {
      const summary = hof.summary(callee.shape?.base ?? callee.defKey);
      if (!summary || !args.some((v, k) =>
        (summary.calledParamsMask & (1n << BigInt(k))) !== 0n && closureOf(view, body, v) >= 0)) return;
    }
    const src = fn.body;
    const facts = factsOf(callee);
    const size = facts.size;
    // a cold site still takes a plain-size callee when an argument is a fresh array literal (a rest array): the copy lets
    // m3-sroa-array remove the allocation (`a.push(1)`, `Math.max(x, y)`)
    const freshArray = args.some(v => body.valueKind(body.resolve(v)) === VK_INST && body.op(body.valueDef(body.resolve(v))) === OP_ARR_NEW);
    // a cold site also takes a callee that leaves the caller within INLINE_MAX_SIZE: the caller stays a copy candidate at its
    // own callers' loop sites, so the copy costs no loop inlining (accessors over std accessors: a typed-array element read
    // is __rt_taGetI32 over __TypedArray.__at, 28)
    const fits = callerSize + size <= INLINE_MAX_SIZE;
    const maxSize = hof ? HOF_MAX_SIZE : loopy || freshArray || fits ? INLINE_MAX_SIZE : COLD_MAX_SIZE;
    if (size > Math.min(maxSize, budget)) return;
    if (caller.extraShapeCopy && (facts.unsafeShape ??= unsafeShapeCopy(view, src))) return;
    const sig = calleeSig(view, callee.defKey, fn);
    // The result of a callee without one (REP_VOID) is undefined, and so is the valueless return of a `void` function that also
    // returns values (cloneCall defines both); otherwise a used result needs every return to carry a value of the callee's
    // return representation.
    const voidCallee = sig.ret === REP_VOID, declared = repOfType(view.types, fn.retType);
    if (body.result(i) >= 0 && !voidCallee && declared !== REP_VOID && (declared !== sig.ret ||
      (facts.valuelessReturn ??= src.blockOrder().some(b => src.termOp(b) === T_RETURN && src.termVal(b) < 0)))) return;
    if (args.length > fn.params.length) return;
    // Missing arguments (optional parameters) are filled with undefined, as m4-lower-open-poly padDirectCalls does for direct calls
    for (let k = args.length; k < fn.params.length; k++) {
      const u = body.newValue(VK_INST, MTY_UNDEFINED, -1);
      body.insertInstBefore(body.instBlock(i), i, packWord0(OP_CONST_UNDEF), u, 0, 0, body.instSites.get(i));
      args.push(u);
    }
    // The direct entry converts each argument to its parameter's representation, with a check when the argument is not
    // proven to have it already. The copy keeps that check where the call was: such an argument enters
    // through a check of the parameter type (the same check M4 puts on the call), never later or dropped.
    const checked = args.map((v, k) => {
      const need = sig.params[k];
      if (need === REP_VALUE) return false;
      if (body.valueKind(v) === VK_PARAM) return callerSig.params[caller.func.params.indexOf(v)] !== need;
      if (body.valueKind(v) === VK_INST) {
        const op = body.op(body.valueDef(v));
        if ([OP_CLASS_NEW, OP_CLOSURE_STATIC, OP_CLOSURE_MAKE, OP_OBJ_NEW, OP_ARR_NEW].includes(op) && need === REP_REF) return false;
      }
      return !(narrow(v) && slotRep(repOfType(view.types, body.valueType(v))) === need);
    });
    // A copy into <module_init> keeps the callee's allocation births (BIRTH_REGISTER_ZCT): the same objects the call would have
    // allocated, both births are registered ones, so module-init loops inline like any other caller.
    const { calls: inner } = cloneCall(view, caller, callee, i, args, -1, voidCallee, checked, copied, narrow);
    budget -= size;
    callerSize += size;
    // Ordinary inlining can also expose a known callback through a wrapper
    // whose summary did not directly call its parameter.
    // Visit copied calls backwards: splitting a call moves later instruction rows, already visited here.
    for (const j of inner.reverse()) {
      if (body.op(j) === OP_CALL_CLOSURE && inlineCallbacks) {
        const env = closureOf(view, body, body.a(j));
        if ((body.subop(j) & ~CALLC_THIS) !== 0 || env < 0) continue;
        const target = funcs.get(view.canonical(caller.module.def(body.a(body.valueDef(env)))));
        if (!target || target.defKey === caller.defKey || target.defKey === callee.defKey || chain.includes(target.defKey)) continue;
        const cost = inlineCallback(view, caller, target, j, env, budget, copied);
        budget -= cost;
        if (cost > 0) count++;
      } else if (body.op(j) === OP_CALL) {
        if (deferProbes && isShadowProbe(j)) sawDeferredProbe = true;
        else if (loopy && chain.length + 1 < MAX_INLINE_DEPTH) visit(j, [...chain, callee.defKey], loopy);
      }
    }
    count++;
  };
  for (const i of calls) visit(i, [], inLoop.has(body.instBlock(i)));
  // Inline constructors and factories before shadow probes: newly exposed local allocations can fold their probes
  // without forcing materialisation, while remaining dynamic probes still inline normally.
  if (sawDeferredProbe) {
    body.flattenAliases();
    count += foldLocalUnshadowedProbes(view, caller.module, body);
    deferProbes = false;
    refreshLoops();
    const probes = body.blockOrder().flatMap(b => body.instsOf(b).filter(isShadowProbe).reverse());
    for (const i of probes) visit(i, [], inLoop.has(body.instBlock(i)));
  }
  // An inspect poll between receiver creation and dispatch can change the
  // selected method. Keep the actual GetValue result and the dynamic edge.
  // Only the identity-proven arm can import the method's lexical scopes.
  if (body.debugScopes && !only && !hof) {
    const shadow = view.langItem("shadowRead");
    for (const b of body.blockOrder()) for (const i of body.instsOf(b).reverse()) {
      if (body.op(i) !== OP_CALL_CLOSURE || body.subop(i) !== CALLC_THIS) continue;
      const selected = body.resolve(body.a(i));
      if (body.valueKind(selected) !== VK_INST) continue;
      const lookup = body.valueDef(selected);
      if (body.op(lookup) !== OP_CALL || caller.module.def(body.a(lookup)) !== shadow) continue;
      const [recv, , fallback] = body.listOperands(lookup);
      const args = body.listOperands(i);
      if (recv !== args[0] || fallback === undefined || body.valueKind(fallback) !== VK_INST) continue;
      const def = body.valueDef(fallback);
      if (body.op(def) !== OP_CLOSURE_STATIC) continue;
      const target = funcs.get(view.canonical(caller.module.def(body.a(def))));
      if (!target || target === caller || target.func.kind !== FK_METHOD || !target.func.body.debugOrigins?.size ||
          target.func.localSlots.length || target.func.env >= 0 || target.func.coroStep || target.func.params.length !== args.length) continue;
      const size = liveSize(target.func.body);
      const sig = funcSigOf(view.types, target.func.declType);
      const result = body.result(i);
      if (!sig || sig.params.some(p => p.optional) || size > Math.min(COLD_MAX_SIZE, budget) ||
          result < 0 || target.func.retType !== body.valueType(result) || repOfType(view.types, target.func.retType) === REP_VOID) continue;
      const site = body.instSites.get(i);
      const join = body.splitAfter(i), slow = body.newBlockLike(b), fast = body.newBlockLike(b);
      const match = body.emitValue(b, packWord0(OP_STRICT_EQ, BOP_EQ), MTY_BOOLEAN, selected, fallback, site);
      body.setTerm(b, T_BR, match, body.encodeEdge({ target: fast, args: [] }), body.encodeEdge({ target: slow, args: [] }));
      const type = body.valueType(result);
      const actual = body.emitValue(slow, body.word0(i), type, selected, body.b(i), site);
      body.removeInst(i);
      body.setValueKind(result, VK_BLOCK_PARAM);
      body.setValueDef(result, join);
      body.setBlockParams(join, [result]);
      body.setTerm(slow, T_JUMP, -1, body.encodeEdge({ target: join, args: [actual] }), -1);
      const direct = body.emitValue(fast, packWord0(OP_CALL), type, body.a(def), body.allocExtra([args.length, ...args]), site);
      body.setTerm(fast, T_JUMP, -1, body.encodeEdge({ target: join, args: [direct] }), -1);
      // Use the same representation checks, call budget and origin remapping
      // as every other proven direct call.
      visit(body.valueDef(direct), [], false);
    }
  }
  return count;
}

function cloneCall(
  view: ProgramView, caller: MirInstance, callee: MirInstance, i: number, args: number[], env = -1, voidCallee = false, checked: readonly boolean[] = [],
  copied?: CopiedAllocation, narrow?: ProvenNarrow,
): { readonly calls: number[] } {
  const body = caller.func.body;
  const src = callee.func.body;
  const block = body.instBlock(i);
  const tail = body.splitAfter(i);
  const result = body.result(i);
  const site = body.instSites.get(i);
  // Preserve the selected call-site contract when replacing a call with its body.
  // Otherwise an inlined callback can erase the return check before M4 sees it.
  // A direct call has no return check: M4 checks its boxed result at each use, at the
  // call site's type. F_CHECK_AT_USE keeps both the type and the place of that check.
  const callType = result >= 0 ? body.valueType(result) : 0;
  // A base constructor proven to return its incoming receiver preserves the
  // derived allocation. Widening that result to the base class loses the
  // derived field slots for initializers following super().
  const forwardsSelf = result >= 0 && callee.func.kind === FK_CTOR && !checked[0] &&
    src.blockOrder().every(b => src.termOp(b) !== T_RETURN ||
      (src.termVal(b) >= 0 && src.resolve(src.termVal(b)) === callee.func.params[0]));
  const retType = forwardsSelf ? body.valueType(args[0]!) : voidCallee ? MTY_UNDEFINED : callee.func.retType;
  // A direct call's internal result type (MTY_*) and a void callee's undefined need no call-site view.
  const returnFits = callType === 0 || callType === retType || (env < 0 && (callType < 0 || voidCallee)) || isSubtypeOf(subtypeCtxOf(view), retType, callType) || unconstrainedReturn(view.types)(callType);
  const keepCallType = !forwardsSelf && callType !== 0 && callType !== retType && repOfType(view.types, callType) !== REP_VOID &&
    (env >= 0 || isArrayLike(view.types, callType) || !returnFits);
  // A reference is never unboxed, so no use would check it: a returned `T extends C` that is not known to be the call
  // site's type is checked here (`as T`).
  // Returning the same reference proves identity, but aliases may have changed its elements.
  const returnsArgument = (): boolean => !guardReadsElements(view.types, callType) && src.blockOrder().every(b => {
    if (src.termOp(b) !== T_RETURN) return true;
    const k = callee.func.params.indexOf(src.stripWiden(src.termVal(b), () => true));
    return k >= 0 && narrow?.(args[k]!) === true && isSubtypeOf(subtypeCtxOf(view), body.valueType(args[k]!), callType);
  });
  // A closure's result is checked at each return, except when one lies in a try of the callee: its handlers must not catch the
  // call site's check.
  const returnsInTry = (): boolean => src.blockOrder().some(b => src.termOp(b) === T_RETURN && src.unwindBlock(b) >= 0);
  // The source asserts nothing of a result: a tuple is only unboxed, from a boxed value (enters).
  const tuple = guardsTuple(view.types, callType), check = tuple ? OP_CONVERT_WIDEN : OP_CONVERT_CHECK;
  const atJoin = !keepCallType || returnFits ? 0 : env >= 0 ? (!voidCallee && returnsInTry() ? packWord0(check) : 0) :
    returnsClaimedRef(view.types, retType) && !returnsArgument() ? packWord0(check) : packWord0(OP_CONVERT_WIDEN, 0, F_CHECK_AT_USE);
  const toCall = !keepCallType || atJoin !== 0 ? 0 : returnFits ? OP_CONVERT_WIDEN : check;
  if (result >= 0) body.setValueType(result, keepCallType ? callType : retType);
  body.removeInst(i);
  const returnsValue = result >= 0 && !voidCallee;
  if (result >= 0 && voidCallee) {
    body.setValueKind(result, VK_INST);
    const raw = toCall === 0 ? result : body.newValue(VK_INST, MTY_UNDEFINED, -1);
    const undef = body.insertInstBefore(tail, body.firstInst(tail), packWord0(OP_CONST_UNDEF), raw, 0, 0, site);
    if (toCall !== 0) body.insertInstAfter(undef, packWord0(toCall), result, raw, callType, site);
  } else if (result >= 0) {
    const joined = atJoin !== 0 ? body.newValue(VK_BLOCK_PARAM, env < 0 && !(tuple && atJoin === packWord0(check)) ? retType : MTY_UNKNOWN, tail) : result;
    if (atJoin !== 0) {
      body.setValueKind(result, VK_INST);
      body.insertInstBefore(tail, body.firstInst(tail), atJoin, result, joined, callType, site);
    } else {
      body.setValueKind(result, VK_BLOCK_PARAM);
      body.setValueDef(result, tail);
    }
    body.setBlockParams(tail, [joined]);
  }
  const resultOf = (d: number, v: number): number => {
    if (forwardsSelf) return args[0]!;
    const r = body.emitValue(d, packWord0(OP_CONVERT_WIDEN), callee.func.retType, v, callee.func.retType, site);
    const widened = env < 0 ? r : body.emitValue(d, packWord0(OP_CONVERT_WIDEN), MTY_UNKNOWN, r, MTY_UNKNOWN, site);
    return toCall === 0 ? widened : body.emitValue(d, packWord0(toCall), callType, widened, callType, site);
  };
  // Inlined closures read their immutable captures directly. Mutable bindings
  // still capture the box itself. Recursive closures patch a slot after birth.
  const captures = env >= 0 && body.op(body.valueDef(env)) === OP_CLOSURE_MAKE &&
    !body.blockOrder().some(b => body.instsOf(b).some(j => body.op(j) === OP_ENV_SET && body.resolve(body.a(j)) === env))
    ? body.listOperands(body.valueDef(env)) : undefined;
  const captureAt = (j: number): number | undefined =>
    captures && src.op(j) === OP_ENV_GET && src.a(j) === callee.func.env ? captures[src.b(j)] : undefined;
  const calls: number[] = [];
  const blocks = src.blockOrder();
  const dest = new Map<number, number>();
  // Allocate enclosing handlers first, including when their layout follows the try.
  function clone(b: number): number {
    const known = dest.get(b);
    if (known !== undefined) return known;
    const u = src.unwindBlock(b);
    const d = u < 0 ? body.newBlockLike(block) : body.newBlockIn(clone(u));
    dest.set(b, d);
    return d;
  }
  for (const b of blocks) clone(b);
  // The callee's body reads its parameters at their declared types (M4 lowers field and member access by the value's
  // static type): an argument of another (narrower) static type enters through convert.widen, as the return leaves; one
  // that the call would check enters through convert.check.
  const vals = new Map(callee.func.params.map((p, k) => {
    const arg = args[k]!;
    const t = src.valueType(p);
    if (checked[k] === true) return [p, enters(view.types, body, t, arg, (op, type, v) => body.emitValue(block, packWord0(op), type, v, type, site))];
    return [p, body.valueType(arg) === t ? arg : body.emitValue(block, packWord0(OP_CONVERT_WIDEN), t, arg, t, site)];
  }));
  if (callee.func.env >= 0) vals.set(callee.func.env, env);
  const value = (v: number): number => vals.get(src.resolve(v))!;
  for (const b of blocks) {
    const d = dest.get(b)!;
    body.setBlockParams(d, src.blockParams(b).map(p => {
      const param = body.newValue(VK_BLOCK_PARAM, src.valueType(p), d);
      vals.set(p, param);
      return param;
    }));
    for (const j of src.instsOf(b)) {
      const r = src.result(j);
      if (r < 0) continue;
      const t = src.valueType(r);
      const capture = captureAt(j);
      // Preserve boxing boundaries for machine scalars. An exact SSA copy
      // needs no extra conversion (or earlier check) at the environment read.
      vals.set(r, capture !== undefined && body.valueType(capture) === t && !isMachineRep(repOfType(view.types, t))
        ? capture : body.newValue(VK_INST, t, -1));
    }
  }
  const importSite = src.debugScopes || src.debugSSA ? body.importDebug(src, vals, callee.module) : undefined;
  // The bindings of -g belong to the caller's own scope, so there a copy has a place in the caller's file.
  const place = importSite === undefined ? copiedPlace(body, src, callee, site)
    : (at: number) => at >= 0 && caller.module.moduleKey === callee.module.moduleKey ? at : site;
  for (const b of blocks) {
    const d = dest.get(b)!;
    for (const j of src.instsOf(b)) {
      const capture = captureAt(j);
      if (capture !== undefined && value(src.result(j)) === capture) continue;
      const info = opInfo(src.op(j));
      let argB = src.b(j);
      if (info.b === SLOT_EXTRA) {
        const len = src.extraLength(j);
        argB = body.allocExtra(Array.from({ length: len }, (_, k) => src.extra.get(src.b(j) + k)));
      }

      const instSite = place(src.instSites.get(j));
      const argA = src.op(j) === OP_DBG_SAFEPOINT ? importSite!(src.a(j)) : src.a(j);
      const copy = body.appendInst(d, src.word0(j), src.result(j) < 0 ? -1 : value(src.result(j)), argA, argB, instSite);
      if (src.op(j) === OP_FIELD_SET && callee.func.kind === FK_CTOR && src.a(j) === callee.func.params[0])
        body.setFlags(copy, body.flags(copy) | F_CTOR_STORE);
      if (src.op(j) === OP_CALL || src.op(j) === OP_CALL_CLOSURE) calls.push(copy);
      if (copied !== undefined && src.result(j) >= 0 && [OP_OBJ_NEW, OP_CLASS_NEW, OP_ARR_NEW, OP_CLOSURE_MAKE].includes(src.op(j))) copied(caller, body.result(copy), callee, src.result(j));
      // F_TDZ_EARLY says "needed only if the callee's module is entered before its initialization"; copied into another
      // module's function (its <module_init> above all) that premise is gone, so the copy is an ordinary check.
      if ((body.flags(copy) & F_TDZ_EARLY) !== 0 && caller.module.moduleKey !== callee.module.moduleKey) body.setFlags(copy, body.flags(copy) & ~F_TDZ_EARLY);
      src.forEachSlot(j, (kind, pos) => {
        const x = src.readSlot(j, pos);
        const to = pos < 0 ? pos : argB + pos - src.b(j);
        if (kind === SLOT_VAL) body.writeSlot(copy, to, value(x));
        if (kind === SLOT_STR) body.writeSlot(copy, to, caller.module.internString(callee.module.string(x)));
        if ((kind === SLOT_DEF || kind === SLOT_DEF_OPT) && x >= 0)
          body.writeSlot(copy, to, caller.module.internDef(callee.module.def(x)));
      });
      const shapeRead = src.op(j) === OP_FIELD_GET && src.fixOperand(j, 0) < 0;
      if (shapeRead || src.op(j) === OP_OBJ_NEW) {
        const id = src.fixOperand(j, 0);
        const shape = shapeRead ? src.extra.get(shapeBase(id)) : id;
        const layout = caller.module.internShape(callee.module.shapeNames(shape).map(s => caller.module.internString(s)));
        body.extra.set(argB, shapeRead ? shapeBase(body.allocExtra([layout])) : layout);
      }
    }
    const term = src.termOp(b);
    const v = src.termVal(b) < 0 ? -1 : value(src.termVal(b));
    if (term === T_RETURN && !returnsValue) {
      body.setTerm(d, T_JUMP, -1, body.encodeEdge({ target: tail, args: [] }), -1);
    } else if (term === T_RETURN) {
      // Keep the conversion at the return boundary, even if CFG simplification drops the phi.
      const returned = v >= 0 ? v : body.emitValue(d, packWord0(OP_CONST_UNDEF), MTY_UNDEFINED, 0, 0, site);
      body.setTerm(d, T_JUMP, -1, body.encodeEdge({ target: tail, args: [resultOf(d, returned)] }), -1);
    } else {
      const edges = src.edges(b).map(e => ({ target: dest.get(e.target)!, args: e.args.map(value) }));
      if (term === T_SWITCH)
        body.setSwitch(d, v, edges[0]!, src.switchCases(b).map((c, k) => ({ value: c, edge: edges[k + 1]! })));
      else body.setTerm(d, term, v, edges[0] ? body.encodeEdge(edges[0]) : -1, edges[1] ? body.encodeEdge(edges[1]) : -1);
      const tSite = place(src.termSite(b));
      if (tSite >= 0) body.setTermSite(d, tSite);
    }
  }
  body.setTerm(block, T_JUMP, -1, body.encodeEdge({ target: dest.get(src.entryBlock)!, args: [] }), -1);
  return { calls };
}

/** Turns a site of `src`, the body of `callee`, into one of its copy in `body` for the call at `site`. */
function copiedPlace(body: MirBody, src: MirBody, callee: MirInstance, site: number): (at: number) => number {
  const call: InlinedCall = { defKey: callee.defKey, module: callee.module, site };
  const places = new Map<number, number>(), calls = new Map<InlinedCall, InlinedCall>();
  const place = (at: number): number => {
    if (at < 0) return site;
    let copy = places.get(at);
    if (copy === undefined) {
      const inner = src.inlinedSite(at);
      copy = inner === undefined ? body.addInlinedSite(at, call) : body.addInlinedSite(inner.at, outer(inner.call));
      places.set(at, copy);
    }
    return copy;
  };
  const outer = (inner: InlinedCall): InlinedCall => {
    let copy = calls.get(inner);
    if (copy === undefined) calls.set(inner, copy = { ...inner, site: place(inner.site) });
    return copy;
  };
  return place;
}

/** Blocks plus live instructions (removed rows of an optimized body do not count), and what `extra` adds for an instruction. */
export function liveSize(body: MirBody, extra?: (i: number) => number): number {
  let n = 0;
  for (const b of body.blockOrder()) {
    n++;
    for (let i = body.firstInst(b); i >= 0; i = body.nextInst(i)) n += 1 + (extra?.(i) ?? 0);
  }
  return n;
}

/** Follow identity-preserving function conversions. A callability check
 * remains at its original site, including its exceptional edge. */
function closureOf(view: ProgramView, body: MirBody, operand: number): number {
  let v = body.stripWiden(operand, () => true);
  while (body.valueKind(v) === VK_INST && body.op(body.valueDef(v)) === OP_CONVERT_CHECK &&
      isPureCallableGuard(view.types, body.valueType(v))) {
    v = body.stripWiden(body.a(body.valueDef(v)), () => true);
  }
  if (body.valueKind(v) !== VK_INST) return -1;
  const op = body.op(body.valueDef(v));
  return op === OP_CLOSURE_STATIC || op === OP_CLOSURE_MAKE ? v : -1;
}

function inlineCallback(view: ProgramView, caller: MirInstance, target: MirInstance, call: number, env: number, budget: number, copied?: CopiedAllocation): number {
  const fn = target.func;
  if (view.types.getType(fn.retType)?.tag === TY_NEVER) return 0;
  const blocks = fn.body.blockOrder();
  const cost = liveSize(fn.body) + 2 * fn.params.length;
  if (cost > Math.min(fn.env >= 0 ? HOF_MAX_SIZE : INLINE_MAX_SIZE, budget) || fn.kind !== FK_NORMAL || fn.hasSelf || fn.coroStep || fn.localSlots.length) return 0;
  if (caller.extraShapeCopy && unsafeShapeCopy(view, fn.body)) return 0;
  const sig = funcSigOf(view.types, fn.declType);
  if (!sig || sig.params.some(p => p.optional)) return 0;
  // A callback without a result (forEach) defines the call's result as undefined, as the valueless returns of a `void` one do
  // (cloneCall); otherwise every return carries a value.
  const voidCallee = calleeSig(view, target.defKey, fn).ret === REP_VOID;
  if (repOfType(view.types, sig.ret) !== REP_VOID && blocks.some(b => fn.body.termOp(b) === T_RETURN && fn.body.termVal(b) < 0)) return 0;
  const body = caller.func.body;
  const all = body.listOperands(call);
  const args = (body.subop(call) & CALLC_THIS) !== 0 ? all.slice(1) : all;
  if (sig.params.length > args.length || fn.params.length !== sig.params.length) return 0;
  const checked = checkedClosureArgs(view, body, call, args, sig.params);
  cloneCall(view, caller, target, call, checked, env, voidCallee, [], copied);
  return cost;
}

export function checkedClosureArgs(view: ProgramView, body: MirBody, call: number, args: readonly number[], params: readonly ParameterInfo[]): number[] {
  // The closure thunk checks every boxed argument, including union-typed Value slots.
  const block = body.instBlock(call);
  const site = body.instSites.get(call);
  return params.map(({ type: t }, k) => {
    const arg = args[k]!;
    const boxed = body.newValue(VK_INST, MTY_UNKNOWN, -1);
    body.insertInstBefore(block, call, packWord0(OP_CONVERT_WIDEN), boxed, arg, MTY_UNKNOWN, site);
    return enters(view.types, body, t, boxed, (op, type, v) => {
      const result = body.newValue(VK_INST, type, -1);
      body.insertInstBefore(block, call, packWord0(op), result, v, type, site);
      return result;
    });
  });
}
