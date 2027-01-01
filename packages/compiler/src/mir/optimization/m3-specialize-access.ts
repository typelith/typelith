// Level 1 of pass 8 `m3-specialize-access` (release only): member dispatches proven monomorphic become direct calls.
// When M2 proves the member has one implementation on the possible classes of the receiver (ClosedWorldPlan in m2-solve-tfa.ts): first by
// type flow, where the receiver's source term (FlowGraph of m2-extract-summary.ts, across calls through M2's parameter / return facts)
// gives a finite set of concrete classes with a single implementation (uniqueImplOn); else by class hierarchy (the unique implementation
// uniqueImpl in the subtree of C, to which C itself resolves). Rewrites:
//   - `send(recv, m, args…)`            -> `call @impl(recv, args…)` (the rewrite m4-lower-open-poly does for private methods);
//   - `prop.get(recv, g)` (getter)      -> `call @getter(recv)`;
//   - `prop.set(recv, s, v)` (setter)   -> `call @setter(recv, v)`;
//   - `prop.get(recv, m)` (method value) -> `closure.static @impl` (the method value of one implementation is one static closure).
// Interface fields and literal keys are specialized by type flow; static class fields are left to lowerStaticAccess. When the receiver is
// null / undefined at run time (a field read before construction completes), the direct entry's self is REP_REF, m4-legalize-rep inserts
// a checked unbox, and TypeError is still thrown.
// Soundness:
//   - TS method / setter parameters are bivariant: an override may declare narrower parameters than the base (`handle(d: Dog)` overrides
//     `handle(a: Animal)`). The dispatch adapter entry checks arguments against the implementation's parameter types, the direct entry
//     does not; so when an argument's static type cannot be proven a subtype of the implementation's parameter type (hir/types/subtype.gen.ts),
//     `convert.check(arg, param type)` is inserted before the call. Implementations with a bare type parameter are not rewritten.
//   - By class hierarchy alone, an implementation that lives only in subclasses of the receiver's static class (the static class does not
//     resolve it, e.g. it is abstract) is not rewritten: the type of self cannot be proven. With type flow proving the receiver is exactly
//     one of the set it can be: all resolve to that implementation, so self is an instance of the implementing class (m4-legalize-rep still
//     does a checked unbox by the parameter type, so null / undefined still throw TypeError).
//   - A method value rewritten to closure.static no longer reads the receiver: `convert.check(recv, static type)` comes first, so undefined / null still throw TypeError.
// Level 2 (inline branches for 2-3 states) and knownStorage rewrites of arrays / buffers are not done.

import { FK_CTOR, type MirBody, type MirModule } from "../ir/body.ts";
import { dropDeadProbeKeys, flowUnshadowed, type MirInstance } from "./m3-instantiate.ts";
import { toBool } from "./m3-gvn-fold.ts";
import { checkedClosureArgs } from "./m3-inline.ts";
import { computeUseCounts } from "../analysis/derived.ts";
import { methodRead } from "../analysis/shape-uses.ts";
import { fieldRead, foldKey } from "../legalization/m4-lower-open-poly.ts";
import { returnsClaimedRef, slotRep } from "../legalization/m4-legalize-rep.ts";
import { readAs } from "./read-as.ts";
import { FlowGraph } from "../facts/m2-extract-summary.ts";
import { isSubclassOf, type CaptureFlow, type ClosedWorldPlan, type MemberKind, type ReceiverSet } from "../facts/m2-solve-tfa.ts";
import { OP_CLASS_NEW, OP_CONST_STR, OP_CONVERT_WIDEN, OP_ENV_GET, OP_FIELD_GET, OP_PROP_HAS, shapeBase, MTY_UNDEFINED, OP_CALL, OP_CLOSURE_STATIC, OP_CONVERT_CHECK, OP_PROP_GET, OP_PROP_SET, OP_SEND, REP_VALUE, SEND_SPREAD, VK_INST, packWord0 } from "../ir/ops.ts";
import { enters } from "../ir/enters.ts";
import { fieldDeletable } from "../ir/object-layout.ts";
import { uncovers } from "../ir/own-name.ts";
import { findAccessor, subtypeCtxOf, type ProgramView } from "../ir/program-view.ts";
import { classDefOf, funcSigOf, repOfType } from "../ir/type-class.ts";
import { TY_TPARAM, TY_UNDEFINED, TY_UNION, TY_VOID } from "../../hir/types/types.ts";
import { isSubtypeOf } from "../../hir/types/subtype-driver.ts";
import type { TypeContext } from "../../hir/types/template-match.ts";

/** Counters of this pass: `flow` counts rewrites only type flow could prove (hierarchy bound not unique, or the static class does not resolve it). */
export interface SpecializeCounters {
  flow: number;
}

/** `calls`: receives the instructions rewritten to a direct call (m3-inline-small inlines at them after rewriting its copies). */
export function specializeAccess(view: ProgramView, plan: ClosedWorldPlan, inst: MirInstance, counters?: SpecializeCounters, calls?: number[]): number {
  const mod = inst.module;
  const body = inst.func.body;
  const fnKey = inst.captures?.base ?? inst.defKey;
  // A capture instance's creation sites prove what its environment (and the hidden fields of what it holds) contains.
  const flowOf = (v: number): ReceiverSet | undefined =>
    captureFlowOf(view, inst, v) ?? plan.flowClasses(fnKey, graph.termOf(v), inst.shape);
  const ctx = subtypeCtxOf(view);
  const graph = new FlowGraph(mod, body, inst.func.params, view.types);
  let changed = 0;
  let viaFlow = false;
  let uses: Map<number, number> | undefined;
  let aliased = false;
  const deadKeys: number[] = []; // detour-ok: function-local list of folded probe key operands discarded before return
  const shadowReadDef = view.langItem("shadowRead");
  const shadowReadKey = shadowReadDef === undefined ? undefined : view.canonical(shadowReadDef);
  const shadowedDef = view.langItem("shadowed");
  const shadowedKey = shadowedDef === undefined ? undefined : view.canonical(shadowedDef);
  /** The unique implementation of a member: first by the concrete class set from type flow, then by the subtree of the static class. */
  const implFor = (set: readonly string[] | undefined, cls: string | undefined, kind: MemberKind, name: string): string | undefined => {
    viaFlow = false;
    if (set?.length === 0) return undefined;
    const flowImpl = set !== undefined && set.length > 0 ? plan.uniqueImplOn(set, kind, name) : undefined;
    const cha = cls === undefined ? undefined : plan.uniqueImpl(cls, kind, name);
    const chaImpl = cls !== undefined && cha !== undefined && visibleOn(view, cls, kind, name, cha) ? cha : undefined;
    if (flowImpl !== undefined && flowImpl !== chaImpl) viaFlow = true;
    return flowImpl ?? chaImpl;
  };
  const count = (): void => {
    changed++;
    if (viaFlow && counters !== undefined) counters.flow++;
  };
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      if (code === OP_CALL && body.result(i) >= 0) {
        // M1 cannot see imported constructor bodies. Preserve the call and
        // its effects, but reuse the allocation if every return is self.
        const target = plan.summary(mod.def(body.a(i)));
        if (target?.kind === FK_CTOR) {
          const ret = target.returns;
          const self = body.resolve(body.listOperands(i)[0]!);
          if (!ret.top && !ret.nullish && !ret.allocations.length && !ret.results.length && !ret.checked?.length &&
              ret.params.length === 1 && ret.params[0] === 0 && body.valueKind(self) === VK_INST &&
              body.op(body.valueDef(self)) === OP_CLASS_NEW) {
            body.makeAlias(body.result(i), self);
            body.setResult(i, -1);
            aliased = true;
            uses = undefined;
            changed++;
            continue;
          }
        }
      }
      if (code === OP_CALL && (shadowReadKey !== undefined || shadowedKey !== undefined)) {
        const callee = view.canonical(mod.def(body.a(i)));
        if (callee === shadowReadKey || callee === shadowedKey) {
          const isShadowed = callee === shadowedKey;
          const args = body.listOperands(i);
          const recvArg = args[0];
          if (recvArg !== undefined && (isShadowed || args[2] !== undefined)) {
            const recv = body.resolve(recvArg);
            const flow = plan.flowClasses(inst.defKey, graph.termOf(recv), inst.shape);
            const key = args[1] === undefined ? -1 : body.resolve(args[1]);
            if (flow !== undefined && flowUnshadowed(view, mod, body, isShadowed, flow, key)) {
              if (key >= 0 && body.valueKind(key) === VK_INST && body.op(body.valueDef(key)) === OP_CONST_STR) deadKeys.push(key);
              if (isShadowed) {
                toBool(body, i, false);
              } else {
                const result = body.result(i);
                body.removeInst(i);
                if (result >= 0) { body.makeAlias(result, body.resolve(args[2]!)); aliased = true; uses = undefined; }
              }
              viaFlow = true;
              count();
            }
          }
          continue;
        }
      }
      const get = methodRead(body, i);
      if (get >= 0) {
        uses ??= computeUseCounts(body);
        const fn = body.result(get);
        const self = body.resolve(body.a(get));
        if (uses.get(fn) !== 1 || classDefOf(view.types, body.valueType(self)) !== undefined) continue;
        const flow = flowOf(self);
        if (!flow || flow.nullish) continue;
        const classes = flow.objects.filter((obj): obj is string => typeof obj === "string");
        if (classes.length !== flow.objects.length) continue;
        const impl = plan.uniqueImplOn(classes, "method", mod.string(body.b(get)));
        if (impl === undefined) continue;
        const target = ownerType(view, view.decl(impl)?.ownerDef);
        if (target === undefined) continue;
        // Keep the closure return contract (R1). A direct result is usable
        // only if the implementation proves the selected return type.
        const sig = funcSigOf(view.types, view.decl(impl)?.type ?? 0);
        const actual = body.listOperands(i).slice(1);
        if (!sig || sig.params.length !== actual.length || sig.params.some(p => p.optional) ||
            sig.params.some(p => view.types.getType(p.type)?.tag === TY_TPARAM)) continue;
        const want = body.result(i) < 0 ? 0 : body.valueType(body.result(i));
        if (want !== 0 && (want < 0 || !isSubtypeOf(ctx, sig.ret, want))) continue;
        const args = checkedClosureArgs(view, body, i, actual, sig.params);
        // Check the receiver where JS reads the method, before arguments.
        body.setOp(get, OP_CONVERT_CHECK, 0);
        body.setB(get, target);
        body.setValueType(fn, target);
        rewriteToCall(view, ctx, mod, body, i, impl, [fn, ...args]);
        calls?.push(i);
        viaFlow = true;
        count();
        continue;
      }
      if (code !== OP_PROP_HAS && code !== OP_SEND && code !== OP_PROP_GET && code !== OP_PROP_SET) continue;
      const recv = body.resolve(body.a(i));
      // Selecting the implementation may use the static type before an upcast / check to the parent, but that is no run-time proof (reads in Value representation):
      // the rewritten call passes the value checked to its own type (receiverFor; m3-gvn-fold removes the proven ones)
      const sel = body.stripWiden(recv, (src) => subclassSource(view, body, src, recv), true);
      const cls = classDefOf(view.types, body.valueType(sel));
      const flow = flowOf(sel);
      if (flow && flow.objects.length && !flow.nullish && (code === OP_PROP_GET || code === OP_PROP_HAS)) {
        const key = mod.string(body.b(i));
        if (literalAccess(view, mod, body, i, flow, key)) {
          viaFlow = true;
          count();
          continue;
        }
      }
      if (code === OP_PROP_HAS || (code === OP_PROP_SET && cls === undefined)) continue;
      const set = flow?.objects.filter((c): c is string => typeof c === "string");
      if (set?.length !== flow?.objects.length || (cls === undefined && (!set?.length || flow?.nullish))) continue;
      if (code === OP_SEND) {
        if ((body.subop(i) & SEND_SPREAD) !== 0) continue;
        const selector = mod.string(body.fixOperand(i, 0));
        const args = body.listOperands(i);
        const impl = implFor(set, cls, "method", selector);
        if (impl === undefined) continue;
        const target = cls === undefined ? ownerType(view, view.decl(impl)?.ownerDef) : undefined;
        if (cls === undefined && target === undefined) continue;
        const checked = checkedArgs(view, ctx, body, i, impl, args);
        if (checked === undefined) continue;
        rewriteToCall(view, ctx, mod, body, i, impl, [receiverFor(body, i, recv, sel, target), ...checked]);
        calls?.push(i);
        count();
        continue;
      }
      const name = mod.string(code === OP_PROP_GET ? body.b(i) : body.fixOperand(i, 0));
      if (code === OP_PROP_GET && cls !== undefined) {
        const method = implFor(set, cls, "method", name);
        if (method !== undefined) {
          // Check the receiver (undefined / null still throw); an implementation selected by the class of sel needs the check to sel's type
          const t = body.valueType(sel);
          const ck = body.newValue(VK_INST, t, -1);
          body.insertInstBefore(b, i, packWord0(OP_CONVERT_CHECK), ck, sel, t, body.instSites.get(i));
          body.setA(i, mod.internDef(method));
          body.setB(i, 0);
          body.setOp(i, OP_CLOSURE_STATIC, 0);
          count();
          continue;
        }
      }
      const kind: MemberKind = code === OP_PROP_GET ? "getter" : "setter";
      const acc = implFor(set, cls, kind, name);
      if (acc === undefined) continue;
      const target = cls === undefined ? ownerType(view, view.decl(acc)?.ownerDef) : undefined;
      if (cls === undefined && target === undefined) continue;
      const checked = checkedArgs(view, ctx, body, i, acc, code === OP_PROP_GET ? [] : [body.fixOperand(i, 1)]);
      if (checked === undefined) continue;
      rewriteToCall(view, ctx, mod, body, i, acc, [receiverFor(body, i, recv, sel, target), ...checked]);
      calls?.push(i);
      count();
    }
  }
  if (aliased) body.flattenAliases();
  dropDeadProbeKeys(body, deadKeys);
  return changed;
}

/** How deep captureFlowOf follows hidden capture fields (a getter object holding a getter object holding the props). */
const CAPTURE_FIELD_DEPTH = 4;

/**
 * The binding of a capture instance (m3-capture-shapes.ts) for `v`: an own environment read, or a hidden capture field
 * read (`field.get` with the binding's literal class) of such a value, through value conversions. undefined otherwise.
 */
export function captureFlowOf(view: ProgramView, inst: MirInstance, v: number, depth = 0): CaptureFlow | undefined {
  const slots = inst.captures?.slots;
  const body = inst.func.body;
  if (slots === undefined || depth > CAPTURE_FIELD_DEPTH) return undefined;
  const u = body.resolve(v);
  if (body.valueKind(u) !== VK_INST) return undefined;
  const d = body.valueDef(u);
  if (d < 0) return undefined;
  const op = body.op(d);
  if (op === OP_CONVERT_WIDEN || op === OP_CONVERT_CHECK) return captureFlowOf(view, inst, body.a(d), depth);
  if (op === OP_ENV_GET) return body.resolve(body.a(d)) === body.resolve(inst.func.env) ? slots[body.b(d)] : undefined;
  if (op !== OP_FIELD_GET || body.fixOperand(d, 0) < 0) return undefined;
  const holder = captureFlowOf(view, inst, body.a(d), depth + 1);
  const cls = holder?.objects[0];
  if (typeof cls !== "string" || view.canonical(inst.module.def(body.fixOperand(d, 0))) !== cls) return undefined;
  return holder!.fields?.get(inst.module.string(body.fixOperand(d, 1)));
}

function ownerType(view: ProgramView, owner: string | undefined): number | undefined {
  if (owner === undefined) return undefined;
  const t = view.decl(owner)?.type ?? 0;
  const cls = classDefOf(view.types, t);
  return cls !== undefined && view.canonical(cls) === view.canonical(owner) ? t : undefined;
}

function literalAccess(view: ProgramView, mod: MirModule, body: MirBody, i: number, flow: ReceiverSet, name: string): boolean {
  if (!flow.open) {
    let absent = true;
    let data = true;
    let own = true;
    for (const obj of flow.objects) {
      const cls = typeof obj === "string" ? view.classInfo(obj) : undefined;
      const keys = typeof obj === "string" ? cls?.literalKeys : obj;
      if (keys === undefined || cls?.fields.some(f => f.hidden && f.name === name)) return false;
      const present = keys.includes(name); // detour-ok: exact membership in an array of own keys, no name parsing
      if (present) absent = false;
      else own = false;
      if (!present || (cls && !cls.index.field.has(name))) data = false;
    }
    // `k in o` needs only an own key (an accessor counts); a read folds only for an absent key.
    const has = body.op(i) === OP_PROP_HAS;
    if ((absent || data || (has && own)) && foldKey(view, body, i, name, !absent)) return true;
  }
  if (body.op(i) !== OP_PROP_GET) return false;
  const first = flow.objects[0]!;
  if (typeof first !== "string") {
    if (flow.objects.length !== 1 || !first.includes(name) || uncovers(view, undefined, name)) return false;
    const shape = mod.internShape(first.map(key => mod.internString(key)));
    fieldRead(body, i, shapeBase(body.allocExtra([shape])));
    return true;
  }
  const recv = body.resolve(body.a(i));
  if (classDefOf(view.types, body.valueType(recv)) !== undefined) return false;
  const field = view.classInfo(first)?.index.field.get(name);
  if (!field || field.hidden || field.inherited !== undefined) return false;
  for (const obj of flow.objects) {
    if (typeof obj !== "string") return false;
    const other = view.classInfo(obj)?.index.field.get(name);
    if (!other || other.ownerDef !== field.ownerDef || other.slot !== field.slot || (fieldDeletable(view, other) && uncovers(view, view.classInfo(obj), name))) return false;
  }
  const target = ownerType(view, field.ownerDef);
  if (target === undefined) return false;
  body.setA(i, receiverFor(body, i, recv, recv, target));
  fieldRead(body, i, mod.internDef(field.ownerDef));
  return true;
}

/** Whether the static class of src (one step of stripWiden) is a subclass of that of v. */
function subclassSource(view: ProgramView, body: MirBody, src: number, v: number): boolean {
  const from = classDefOf(view.types, body.valueType(src));
  const to = classDefOf(view.types, body.valueType(v));
  return from !== undefined && to !== undefined && isSubclassOf(view, view.canonical(from), view.canonical(to));
}

/**
 * The receiver of a direct call: when the implementation was selected by the class of sel, pass sel checked to sel's type (convert.check
 * before instruction i): the static class of sel is only static, and recv checked only to the parent may be an object of another subclass. When sel is recv it is passed as is.
 */
function receiverFor(body: MirBody, i: number, recv: number, sel: number, target?: number): number {
  if (sel === recv && target === undefined) return recv;
  const t = target ?? body.valueType(sel);
  const ck = body.newValue(VK_INST, t, -1);
  body.insertInstBefore(body.blockOf(i), i, packWord0(OP_CONVERT_CHECK), ck, sel, t, body.instSites.get(i));
  return ck;
}

function visibleOn(view: ProgramView, cls: string, kind: MemberKind, name: string, impl: string): boolean {
  const info = view.classInfo(cls);
  if (info === undefined) return false;
  const own = kind === "method" ? info.methods.find((m) => m.name === name && !m.isStatic)?.defKey : findAccessor(info, kind, name)?.defKey;
  return own !== undefined && view.canonical(own) === impl;
}

/**
 * Returns the arguments (maybe with inserted checks) when the direct entry can take them positionally: the callee has no rest parameter
 * (the dispatch adapter entry packs rest arguments, the direct entry does not), no more arguments than parameters (missing ones are filled
 * with undefined by padDirectCalls of m4-lower-open-poly), and no parameter is a bare type parameter. When an argument's static type cannot be
 * proven a subtype of the parameter type, `convert.check(arg, param type)` is inserted before instruction i (bivariant parameters). Returns undefined when it cannot be called directly.
 */
function checkedArgs(view: ProgramView, ctx: TypeContext<number>, body: MirBody, i: number, def: string, args: readonly number[]): number[] | undefined {
  const sig = funcSigOf(view.types, view.decl(def)?.type ?? 0);
  if (sig === undefined || sig.params.some(p => p.rest) || args.length > sig.params.length) return undefined;
  if (args.some((_, k) => view.types.getType(sig.params[k]!.type)?.tag === TY_TPARAM)) return undefined;
  const fits = (have: number, want: number): boolean => have === want || (have > 0 && want > 0 && isSubtypeOf(ctx, have, want));
  const undef = (t: number): boolean => {
    if (t === MTY_UNDEFINED) return true;
    const tag = t > 0 ? view.types.getType(t)?.tag : undefined;
    return tag === TY_UNDEFINED || tag === TY_VOID;
  };
  // Atomic: first walk every argument and decide (no MirBody mutation); only when all are specializable insert the checks.
  const out: number[] = []; // detour-ok: ordered operand list returned to the caller for this single direct call
  const pending: { slot: number; arg: number; want: number }[] = []; // detour-ok: conversion list, applied after the whole walk succeeds
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!;
    const want = sig.params[k]!.type;
    const have = body.valueType(a);
    if (fits(have, want)) { out.push(a); continue; }
    if (sig.params[k]!.optional === true) {
      // An optional (or defaulted) parameter's direct entry is a Value and takes undefined (calleeSig): only the rest of the
      // argument's type must fit. A check to the declared type would reject the undefined the callee itself handles.
      const e = have > 0 ? view.types.getType(have) : undefined;
      if (undef(have) || (e?.tag === TY_UNION && e.members.every((m) => undef(m) || fits(m, want)))) { out.push(a); continue; }
      return undefined;
    }
    pending.push({ slot: out.length, arg: a, want });
    out.push(a);
  }
  for (const p of pending) out[p.slot] = enters(view.types, body, p.want, p.arg, body.blockOf(i), i, body.instSites.get(i));
  return out;
}

/**
 * Turns instruction `i` into a direct call. Its result has the return type of the implementation, which an override may have narrowed
 * down to a primitive; the uses go on at the type they were written for.
 */
function rewriteToCall(view: ProgramView, ctx: TypeContext<number>, mod: MirModule, body: MirBody, i: number, def: string, args: readonly number[]): void {
  body.setA(i, mod.internDef(def));
  body.setB(i, body.allocExtra([args.length, ...args]));
  body.setOp(i, OP_CALL, 0);
  const result = body.result(i);
  const ret = funcSigOf(view.types, view.decl(def)?.type ?? 0)?.ret;
  if (result < 0 || ret === undefined) return;
  const current = body.valueType(result);
  // An open return type (`T`) says less than the call site, whose type then checks the boxed result as for any direct call.
  if (current <= 0 || ret === current || (!isSubtypeOf(ctx, ret, current) && (slotRep(repOfType(view.types, ret)) === REP_VALUE || returnsClaimedRef(view.types, ret)))) return;
  const own = body.newValue(VK_INST, ret, i);
  body.setResult(i, own);
  readAs(view, body, body.instBlock(i), body.nextInst(i), result, own, body.instSites.get(i));
}
