// Pass 6 `m3-instantiate`, the dev default instance: clones MIR₁ bodies and maps each LocalTypeId through AssembledProgram.types.toGlobalType
// to a ProgramTypeId (value table and SLOT_TYPE operands), MTY_* unchanged; the output satisfies STAGE_OPT. Dev does not substitute TPARAM
// (RepKey = DEFAULT_OPEN), so no convert.widen is upgraded to convert.check (checks of the shared default instance are on the rep.unbox
// that m4-legalize-rep inserts). Release clones by argument shape after the whole-program M2.

import type { MirFunc, MirModule } from "../ir/body.ts";
import { DECL_FUNC, DECL_FLAG_STATIC } from "../../hir/tree/segment.ts";
import { CheckedNameHashes } from "../../hir/shared/hash.ts";
import { shapeKey } from "../../hir/ids.ts";
import { FlowGraph, type ModuleSummary } from "../facts/m2-extract-summary.ts";
import type { CaptureBinding, ClosedWorldPlan, ReceiverSet, ShapeBinding, ShapeOrClass } from "../facts/m2-solve-tfa.ts";
import { specializeAccess } from "./m3-specialize-access.ts";
import { localKeys, lowerStaticAccess, shapeSlot } from "../legalization/m4-lower-open-poly.ts";
import {
  OP_CLASS_NEW, OP_CONVERT_WIDEN, OP_FIELD_GET, OP_FIELD_SET, OP_INSTANCEOF, OP_OBJ_NEW, OP_PROP_HAS, OP_PROP_SET, T_THROW,
} from "../ir/ops.ts";
import { unsafeShapeCopy, INLINE_MAX_SIZE, liveSize } from "./m3-inline.ts";
import type { FateLog } from "../analysis/escape-report.ts";
import { MirIce } from "../verification/ice.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import { LIT_NUMBER, LIT_BOOLEAN, LIT_STRING, TY_LIT, TY_OBJECT, TY_IFACE, MEM_OPTIONAL, literalMembers } from "../../hir/types/types.ts";
import { guardStorageAtoms } from "../analysis/type-guards.gen.ts";
import { type CfgInfo, computeCfg, computeUseCounts, pruneUnreachable } from "../analysis/derived.ts";
import { CLS_NULLISH, CLS_STRING, CLS_NUMBER, CLS_BOOLEAN, classOf, funcSigOf, guardCtxOf, repOfType } from "../ir/type-class.ts";
import { strictEqSense } from "./opt-rules.gen.ts";
import { foldBooleanOperand, toBool } from "./m3-gvn-fold.ts";
import { foldConstBranches, simplifyCfg } from "./m3-simplify-cfg.ts";
import { OP_CALL, OP_CONST_NUM, OP_TYPEOF, T_RETURN, REP_VALUE, REP_VOID, MTY_UNDEFINED, OP_PROP_GET, OP_CONVERT_CHECK, OP_CONST_BOOL, OP_CONST_STR, OP_CONST_UNDEF, OP_STRICT_EQ, OP_TRUTHY, OP_NULLISH_TEST, VK_PARAM, VK_INST, packWord0, SLOT_TYPE } from "../ir/ops.ts";
import { enters } from "../ir/enters.ts";
import { findAccessor, overrideProgramView, type DeclView, subtypeCtxOf, type ProgramView } from "../ir/program-view.ts";
import { isSubtypeOf } from "../../hir/types/subtype-driver.ts";

export const REPKEY_DEFAULT_OPEN = "default";

export interface MirInstance {
  /** The module that defines it (shares the string and DefKey side tables). */
  readonly module: MirModule;
  readonly func: MirFunc;
  readonly defKey: string;
  readonly repKey: string;
  readonly shape?: ShapeBinding;
  readonly extraShapeCopy?: boolean;
  /** A closure body specialized for its creation sites' captures (m3-capture-shapes.ts). */
  readonly captures?: CaptureBinding;
}

/** The canonical function an instance is a copy of (a shape or capture instance's base, else its own DefKey). */
export function baseOf(inst: MirInstance): string {
  return inst.shape?.base ?? inst.captures?.base ?? inst.defKey;
}

/** LocalTypeId -> ProgramTypeId (MTY_* and 0 unchanged). */
/** The front end gives a mapping for every LocalTypeId in a HIR segment; a missing one is a front-end bug and is an ICE. */
export function typeMapper(view: ProgramView, mod: MirModule): (t: number) => number {
  return (t: number): number => {
    if (t <= 0) return t;
    const g = view.toGlobalType(mod.moduleKey, t);
    if (g === 0) throw new MirIce(mod.moduleKey, -1, `m3-instantiate: local type t${t} has no program type (the front end maps every HIR type)`);
    return g;
  };
}

/** Declared type of a function (program type), mapped from its LocalTypeId; a coroutine step function has none (0; its signature is the fixed one of calleeSig). */
export function funcDeclType(view: ProgramView, mod: MirModule, fn: MirFunc): number {
  return fn.coroStep === true ? 0 : typeMapper(view, mod)(fn.declType);
}

export function instantiateDefault(view: ProgramView, mod: MirModule, fn: MirFunc): MirInstance {
  const body = fn.body.clone();
  const map = typeMapper(view, mod);
  for (let v = 0; v < body.valueCount; v++) body.setValueType(v, map(body.valueType(v)));
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      body.forEachSlot(i, (kind, pos) => {
        if (kind === SLOT_TYPE) body.writeSlot(i, pos, map(body.readSlot(i, pos)));
      });
    }
  }
  foldUnshadowedProbes(view, mod, body);
  const func: MirFunc = { ...fn, declType: funcDeclType(view, mod, fn), retType: map(fn.retType), localSlots: fn.localSlots.map(map), body };
  const defKey = mod.def(fn.defIdx);
  if (!fn.overload) return { module: mod, func, defKey, repKey: REPKEY_DEFAULT_OPEN };
  const entry = specialize(view, mod, func, defKey);
  assertReachable(view, mod, entry.body, defKey);
  return { module: mod, func: entry, defKey, repKey: REPKEY_DEFAULT_OPEN };
}

/**
 * A sub-entry refers only to definitions the front end kept. The reachability walk decides branches from the same facts
 * (fe/assemble/overload-facts.ts); one it cut and `specialize` did not would otherwise surface as a missing symbol at link time.
 */
function assertReachable(view: ProgramView, mod: MirModule, body: MirFunc["body"], defKey: string): void {
  const reachable = view.reachableDefs;
  if (reachable === undefined) return;
  // m1 makes the step function of a coroutine; the front end has no declaration of it
  const steps = new Set(mod.funcs.filter(f => f.coroStep === true).map(f => f.defIdx));
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) body.forEachDef(i, ref => {
    if (steps.has(ref)) return;
    const key = view.canonical(mod.def(ref));
    if (!reachable.has(key)) throw new MirIce(mod.moduleKey, -1, `m3-instantiate: ${defKey} still refers to ${key}, which the reachability walk dropped`);
  });
}

/**
 * Folds shadow probes whose receiver is a local `obj.new` / `class.new` that cannot have gained any extension property
 * or escaped on any CFG path from its allocation to the probe. Purely intraprocedural, so it holds for both hot-dev
 * and release builds, including after inlining exposes a constructor or factory body.
 */
export function foldLocalUnshadowedProbes(view: ProgramView, mod: MirModule, body: MirFunc["body"]): number {
  return foldProbes(view, mod, body, false);
}

/**
 * A shadow probe whose literal key the program never writes as own data on a class object (ProgramView.mayShadow,
 * fe/assemble/shadow-writes.ts) — or whose receiver is locally provably unshadowed — has one answer:
 * `@lang shadowRead(o, key, read)` is `read`, `@lang shadowed(o, key)` is false.
 * Patchable views answer true for every key (an edit may add writes to another module) but still apply the
 * local allocation proof; remaining probes stay and the runtime flag guards them (std object.ts).
 */
export function foldUnshadowedProbes(view: ProgramView, mod: MirModule, body: MirFunc["body"]): number {
  return foldProbes(view, mod, body, view.mayShadow !== undefined);
}

/** The text of a literal probe key. */
function literalKey(mod: MirModule, body: MirFunc["body"], key: number): string | undefined {
  if (key < 0 || body.valueKind(key) !== VK_INST || body.op(body.valueDef(key)) !== OP_CONST_STR) return undefined;
  return mod.string(body.a(body.valueDef(key)));
}

/**
 * Whether a finite, closed receiver flow proves a shadow probe cannot observe a shadowing own data property:
 * every possible receiver has an empty extension table (`!flow.open`), no `inherited` prototype-default
 * slots, and for `@lang shadowed` the literal key is not an own data member of that shape/class.
 */
export function flowUnshadowed(
  view: ProgramView, mod: MirModule, body: MirFunc["body"], isShadowed: boolean, flow: ReceiverSet, key: number,
): boolean {
  if (flow.open || flow.objects.length === 0) return false;
  const keyName = isShadowed ? literalKey(mod, body, key) : undefined;
  if (isShadowed && keyName === undefined) return false;
  for (const obj of flow.objects) {
    if (typeof obj !== "string") {
      if (isShadowed && obj.includes(keyName!)) return false;
    } else {
      const cls = view.classInfo(obj);
      if (cls === undefined || cls.fields.some(f => f.inherited !== undefined)) return false;
      if (isShadowed && (cls.literalKeys !== undefined || cls.fields.some(f => f.name === keyName!))) return false;
    }
  }
  return true;
}

/** Remove `OP_CONST_STR` key operands that became unused after folding their shadow probe. */
export function dropDeadProbeKeys(body: MirFunc["body"], deadKeys: readonly number[]): void {
  if (deadKeys.length === 0) return;
  const uses = computeUseCounts(body);
  const seen = new Set<number>(); // detour-ok: local dedup of folded probe key values
  for (const k of deadKeys) {
    const r = body.resolve(k);
    if (seen.has(r)) continue;
    seen.add(r);
    if ((uses.get(r) ?? 0) === 0 && body.valueKind(r) === VK_INST) {
      const def = body.valueDef(r);
      if (def >= 0 && body.op(def) === OP_CONST_STR) body.removeInst(def);
    }
  }
}

function foldProbes(view: ProgramView, mod: MirModule, body: MirFunc["body"], allowGlobal: boolean): number {
  const read = view.langItem("shadowRead"), shadowed = view.langItem("shadowed");
  if (read === undefined && shadowed === undefined) return 0;
  let cfg: CfgInfo | undefined;
  let aliasCache: Map<number, ReadonlySet<number>> | undefined;
  let aliased = false;
  let folded = 0;
  let foldedGuard = false;
  const deadKeys: number[] = []; // detour-ok: function-local list of folded probe key operands discarded before return

  const aliasesOf = (root: number): ReadonlySet<number> => {
    aliasCache ??= new Map(); // detour-ok: function-local alias memo discarded when foldProbes returns
    const hit = aliasCache.get(root);
    if (hit !== undefined) return hit;
    const set = new Set<number>([root]); // detour-ok: local convert chain of one allocation in this body
    for (let added = true; added;) {
      added = false;
      for (const b of body.blockOrder()) for (const j of body.instsOf(b)) {
        const op = body.op(j);
        if ((op === OP_CONVERT_WIDEN || op === OP_CONVERT_CHECK) && set.has(body.resolve(body.a(j)))) {
          const r = body.result(j);
          if (r >= 0 && !set.has(r)) { set.add(r); added = true; }
        }
      }
    }
    aliasCache.set(root, set);
    return set;
  };

  const localUnshadowed = (i: number, isShadowed: boolean, recv: number, key: number): boolean => {
    const root = body.stripWiden(recv, () => true, true);
    if (body.valueKind(root) !== VK_INST) return false;
    const alloc = body.valueDef(root);
    const allocOp = body.op(alloc);
    if (allocOp !== OP_OBJ_NEW && allocOp !== OP_CLASS_NEW) return false;

    const shape = allocOp === OP_OBJ_NEW ? body.fixOperand(alloc, 0) : -1;
    const obj = allocOp === OP_OBJ_NEW ? mod.shapeNames(shape) : view.canonical(mod.def(body.a(alloc)));
    if (!flowUnshadowed(view, mod, body, isShadowed, { objects: [obj], open: false, nullish: false }, key)) return false;
    const cls = typeof obj === "string" ? view.classInfo(obj) : undefined;

    const aliases = aliasesOf(root);
    const safeInst = (j: number): boolean => {
      const ops = body.valueOperands(j);
      let usesAlias = false;
      for (let k = 0; k < ops.length; k++) {
        if (aliases.has(body.resolve(ops[k]!))) { usesAlias = true; break; }
      }
      if (!usesAlias) return true;
      const op = body.op(j);
      switch (op) {
        case OP_CONVERT_WIDEN:
        case OP_CONVERT_CHECK:
        case OP_TRUTHY:
        case OP_NULLISH_TEST:
        case OP_TYPEOF:
        case OP_STRICT_EQ:
        case OP_INSTANCEOF:
        case OP_PROP_HAS:
        case OP_FIELD_GET:
          return true;
        case OP_FIELD_SET:
          return aliases.has(body.resolve(body.a(j))) && !aliases.has(body.resolve(body.fixOperand(j, 2)));
        case OP_PROP_GET:
          return cls === undefined || findAccessor(cls, "getter", mod.string(body.b(j))) === undefined;
        case OP_PROP_SET: {
          if (!aliases.has(body.resolve(body.a(j))) || aliases.has(body.resolve(body.fixOperand(j, 1)))) return false;
          if (cls === undefined) return shapeSlot(mod, shape, body.fixOperand(j, 0)) > 0;
          const name = mod.string(body.fixOperand(j, 0));
          return cls.fields.some(f => f.name === name) && findAccessor(cls, "setter", name) === undefined;
        }
        case OP_CALL: {
          const target = view.canonical(mod.def(body.a(j)));
          if (target !== read && target !== shadowed) return false;
          const callArgs = body.listOperands(j);
          for (let k = 1; k < callArgs.length; k++) {
            if (aliases.has(body.resolve(callArgs[k]!))) return false;
          }
          return true;
        }
        default:
          return false;
      }
    };
    const edgesSafe = (b: number): boolean => {
      if (body.termOp(b) === T_THROW && body.termVal(b) >= 0 && aliases.has(body.resolve(body.termVal(b)))) return false;
      for (const e of body.edges(b)) {
        for (const a of e.args) if (aliases.has(body.resolve(a))) return false;
      }
      return true;
    };

    const bAlloc = body.instBlock(alloc);
    const bProbe = body.instBlock(i);
    if (bAlloc === bProbe) {
      const insts = body.instsOf(bAlloc);
      const from = insts.indexOf(alloc);
      const to = insts.indexOf(i);
      if (from < 0 || to <= from) return false;
      for (let idx = from + 1; idx < to; idx++) if (!safeInst(insts[idx]!)) return false;
      return true;
    }

    cfg ??= computeCfg(body);
    const visited = new Set<number>(); // detour-ok: CFG backward-walk visited blocks local to this check
    const stack = [...(cfg.preds.get(bProbe) ?? [])];
    let reachedAlloc = false;
    let probeInLoop = false;
    while (stack.length > 0) {
      const p = stack.pop()!;
      if (p === bProbe) probeInLoop = true;
      if (p === bAlloc) { reachedAlloc = true; continue; }
      if (visited.has(p)) continue;
      visited.add(p);
      for (const pred of cfg.preds.get(p) ?? []) stack.push(pred);
    }
    if (!reachedAlloc) return false;

    const allocInsts = body.instsOf(bAlloc);
    const from = allocInsts.indexOf(alloc);
    if (from < 0) return false;
    for (let idx = from + 1; idx < allocInsts.length; idx++) if (!safeInst(allocInsts[idx]!)) return false;
    if (!edgesSafe(bAlloc)) return false;

    for (const p of visited) {
      if (p === bProbe) continue;
      for (const j of body.instsOf(p)) if (!safeInst(j)) return false;
      if (!edgesSafe(p)) return false;
    }

    const probeInsts = body.instsOf(bProbe);
    if (probeInLoop) {
      for (const j of probeInsts) if (!safeInst(j)) return false;
      if (!edgesSafe(bProbe)) return false;
    } else {
      const to = probeInsts.indexOf(i);
      if (to < 0) return false;
      for (let idx = 0; idx < to; idx++) if (!safeInst(probeInsts[idx]!)) return false;
    }
    return true;
  };

  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    if (body.op(i) !== OP_CALL) {
      if (foldedGuard) foldBooleanOperand(body, i);
      continue;
    }
    const callee = view.canonical(mod.def(body.a(i)));
    if (callee !== read && callee !== shadowed) continue;
    const isShadowed = callee === shadowed;
    const args = body.listOperands(i);
    if (args[0] === undefined || (!isShadowed && args[2] === undefined)) continue;
    const key = args[1] === undefined ? -1 : body.resolve(args[1]);
    const literal = literalKey(mod, body, key);
    const globalSafe = allowGlobal && literal !== undefined && !view.mayShadow!(literal);
    if (!globalSafe && !localUnshadowed(i, isShadowed, args[0], key)) continue;
    folded++;
    if (literal !== undefined) deadKeys.push(key);
    if (isShadowed) { toBool(body, i, false); foldedGuard = true; continue; }
    const result = body.result(i);
    body.removeInst(i);
    if (result >= 0) { body.makeAlias(result, body.resolve(args[2]!)); aliased = true; }
  }
  if (aliased) body.flattenAliases();
  // T5 selects both the method value and the call with !shadowed. Discard the impossible arms
  // before shape flow and legalization. The shared argument setup stays on the chosen path.
  if (foldedGuard && foldConstBranches(body) !== 0) pruneUnreachable(body);
  dropDeadProbeKeys(body, deadKeys);
  return folded;
}

// The selected signature is in the caller's type table. Only after mapping to
// program types can the clone use it for its direct ABI and parameter facts.
function specialize(view: ProgramView, mod: MirModule, fn: MirFunc, defKey: string): MirFunc {
  const declType = view.decl(defKey)!.type;
  const sig = funcSigOf(view.types, declType)!;
  const body = fn.body;
  const literals = new Map<number, string | boolean | number | undefined>();
  const records = new Set<number>();
  const nullishTypeof = new Set<number>();
  const ctx = subtypeCtxOf(view);
  fn.params.forEach((v, index) => {
    const t = sig.params[index]?.type;
    if (t === undefined) {
      body.setValueKind(v, VK_INST);
      body.insertInstBefore(body.entryBlock, body.firstInst(body.entryBlock), packWord0(OP_CONST_UNDEF), v, 0, 0);
      literals.set(v, undefined);
    } else if (!sig.params[index]?.optional) {
      body.setValueType(v, t);
      const ty = view.types.getType(t);
      if (literalMembers(ty, id => view.types.getType(id)) !== undefined) records.add(v);
      if (ty?.tag === TY_LIT && (ty.lit.kind === LIT_STRING || ty.lit.kind === LIT_BOOLEAN || ty.lit.kind === LIT_NUMBER)) literals.set(v, ty.lit.value);
    }
  });
  const fresh = (v: number): number => {
    if (records.has(v)) return v;
    if (body.valueKind(v) !== VK_INST) return -1;
    const d = body.valueDef(v);
    return body.op(d) === OP_CONVERT_CHECK && records.has(body.a(d)) ? body.a(d) : -1;
  };
  // The call site passed a fresh object literal whose literal members are literal data properties (t5-calls.ts directCall).
  // Its contents are known only while nothing can write it: every use of the record (and of a check of it) reads a property or
  // tests the object itself (readOnlyRecords). A record that is written, passed on, captured, stored or returned keeps its reads.
  // Never infer a mutable object's contents.
  // A member read that an own data property could shadow is `@lang shadowRead(o, key, read)` (t5-containers readMember).
  // A fresh literal record has only its literal's own data properties, so the shadow lookup selects exactly `read`.
  const shadow = view.langItem("shadowRead");
  const shadowRead = (i: number): boolean => shadow !== undefined && body.op(i) === OP_CALL && mod.def(body.a(i)) === shadow;
  for (;;) {
    const uses = records.size ? computeUseCounts(body) : undefined;
    const readOnly = records.size ? readOnlyRecords(body, records, shadowRead) : undefined;
    /** checks of a record some folded read consumed while other reads still used them */
    const drained = new Set<number>();
    let folded = false;
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      const op = body.op(i);
      if (op === OP_TYPEOF && body.valueKind(body.a(i)) === VK_PARAM) {
        const index = body.valueDef(body.a(i));
        const cls = classOf(view.types, sig.params[index]!.type);
        if (cls === CLS_NULLISH) nullishTypeof.add(body.result(i));
        const name = cls === CLS_STRING ? "string" : cls === CLS_NUMBER ? "number" : cls === CLS_BOOLEAN ? "boolean" : undefined;
        if (name !== undefined && !sig.params[index]?.optional) literals.set(body.result(i), name);
      }
      // A fresh object literal is neither null nor callable, whatever type the implementation declares for the parameter.
      if (op === OP_TYPEOF && fresh(body.resolve(body.a(i))) >= 0) literals.set(body.result(i), "object");
      if (op === OP_CONST_NUM) literals.set(body.result(i), joinF64(body.a(i), body.b(i)));
      if (op === OP_CONST_STR) literals.set(body.result(i), mod.string(body.a(i)));
      if (op === OP_CONST_BOOL) literals.set(body.result(i), body.a(i) !== 0);
      if (op === OP_CONST_UNDEF) literals.set(body.result(i), undefined);
      // m1 checks a flow-narrowed read of a parameter against its narrowed type (`p === "a" || p === "b"`: the second read is
      // `Exclude<…, "a">`). A literal parameter inside that type passes the check unchanged, so the read is the literal itself.
      if (op === OP_CONVERT_CHECK) {
        const v = body.resolve(body.a(i));
        const target = body.b(i);
        if (literals.has(v) && body.valueKind(v) === VK_PARAM && target > 0 && isSubtypeOf(ctx, body.valueType(v), target)) {
          const result = body.result(i);
          body.removeInst(i);
          body.makeAlias(result, v);
          folded = true;
        }
        continue;
      }
      if (shadowRead(i) && readOnly !== undefined) {
        const [recv, , read] = body.listOperands(i);
        const root = recv === undefined ? -1 : fresh(body.resolve(recv));
        if (root >= 0 && readOnly.has(root) && read !== undefined && body.result(i) >= 0) {
          const result = body.result(i);
          body.removeInst(i);
          body.makeAlias(result, read);
          folded = true;
        }
        continue;
      }
      if (op !== OP_STRICT_EQ && op !== OP_TRUTHY && op !== OP_NULLISH_TEST && op !== OP_PROP_GET) continue;
      const a = body.resolve(body.a(i));
      const root = fresh(a);
      if (op === OP_PROP_GET && root >= 0 && readOnly?.has(root) === true) {
        const obj = view.types.getType(body.valueType(root));
        if (obj?.tag !== TY_OBJECT) continue;
        const member = obj.members.find(m => !m.sym && m.name === mod.string(body.b(i)));
        if (!member || (member.flags & MEM_OPTIONAL)) continue;
        const t = view.types.getType(member.type);
        if (t?.tag !== TY_LIT) continue;
        if (t.lit.kind === LIT_BOOLEAN) toBool(body, i, t.lit.value);
        if (t.lit.kind === LIT_STRING) {
          body.setOp(i, OP_CONST_STR, 0);
          body.setA(i, mod.internString(t.lit.value));
          body.setB(i, 0);
        }
        if (t.lit.kind === LIT_STRING || t.lit.kind === LIT_BOOLEAN) {
          // The only consumer of this check was the folded read. Fresh
          // literal objects satisfy an object guard, never assume that for
          // class, tuple or intersection guards.
          if (a !== root && uses?.get(a) !== 1) drained.add(a);
          else if (a !== root) {
            const guard = guardStorageAtoms(guardCtxOf(view.types), [], body.valueType(a));
            if (!guard.errors.length && guard.flags.includes("obj")) body.removeInst(body.valueDef(a));
          }
          literals.set(body.result(i), t.lit.value);
          folded = true;
        }
        continue;
      }
      if (op === OP_TRUTHY && (literals.has(a) || root >= 0)) toBool(body, i, root >= 0 || !!literals.get(a));
      if (op === OP_NULLISH_TEST && (literals.has(a) || root >= 0)) toBool(body, i, root < 0 && literals.get(a) === undefined);
      if (op === OP_STRICT_EQ) {
        const right = body.resolve(body.b(i));
        const eq = strictEqSense(body.subop(i));
        if (eq === undefined) continue;
        if (literals.has(a) && literals.has(right)) toBool(body, i, eq === (literals.get(a) === literals.get(right)));
        else if (nullishTypeof.has(a) && literals.has(right) && literals.get(right) !== "undefined" && literals.get(right) !== "object") toBool(body, i, !eq);
        else if ((root >= 0 && literals.has(right)) || (fresh(right) >= 0 && literals.has(a))) toBool(body, i, !eq);
        else continue;
      }
      if (body.op(i) === OP_CONST_BOOL) {
        literals.set(body.result(i), body.a(i) !== 0);
        folded = true;
      }
    }
    // A check of a record whose reads all folded is left without consumers (several reads shared it): drop it under the same
    // rule as above, a fresh literal object satisfies an object guard.
    if (drained.size) {
      const after = computeUseCounts(body);
      for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
        if (body.op(i) !== OP_CONVERT_CHECK || !drained.has(body.result(i)) || (after.get(body.result(i)) ?? 0) !== 0) continue;
        drained.delete(body.result(i));
        const guard = guardStorageAtoms(guardCtxOf(view.types), [], body.valueType(body.result(i)));
        if (!guard.errors.length && guard.flags.includes("obj")) body.removeInst(i);
      }
    }
    const changes = simplifyCfg(body);
    body.flattenAliases();
    if (!changes && !folded) break;
  }
  // A residual branch may still return a different arm of the implementation
  // union. Preserve a checked boundary instead of asking M4 to bitcast it.
  const ret = repOfType(view.types, sig.ret);
  if (ret !== REP_VALUE && ret !== REP_VOID) for (const b of body.blockOrder()) {
    if (body.termOp(b) !== T_RETURN) continue;
    let v = body.termVal(b);
    if (v < 0) {
      v = body.newValue(VK_INST, MTY_UNDEFINED, -1);
      body.appendInst(b, packWord0(OP_CONST_UNDEF), v, 0, 0);
    }
    if (repOfType(view.types, body.valueType(v)) === ret) continue;
    body.setTermVal(b, enters(view.types, body, sig.ret, v, (op, type, x) => {
      const checked = body.newValue(VK_INST, type, -1);
      body.appendInst(b, packWord0(op), checked, x, type);
      return checked;
    }));
  }
  return { ...fn, declType, params: fn.params.slice(0, sig.params.length), retType: sig.ret };
}

/**
 * The specialized records (fresh literal parameters) no instruction can write or let escape: every use reads a property of it
 * (`prop.get` with it as the object, or the receiver of a `shadowRead` of that read), tests it (`truthy`, `nullish.test`, `===`, `typeof`), or is a `convert.check` of it whose own uses
 * all read or test. Anything else (a call argument, a receiver, a store, a capture, a block argument, a return, `prop.set`)
 * drops the record. Computed before any rewrite in the round, so a fold never sees a half-updated body.
 */
function readOnlyRecords(body: MirFunc["body"], records: ReadonlySet<number>, shadowRead: (i: number) => boolean): Set<number> {
  const out = new Set(records);
  const owner = new Map<number, number>();
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    if (body.op(i) !== OP_CONVERT_CHECK) continue;
    const root = body.resolve(body.a(i));
    if (records.has(root)) owner.set(body.result(i), root);
  }
  const rootOf = (v: number): number | undefined => {
    const r = body.resolve(v);
    return records.has(r) ? r : owner.get(r);
  };
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      const op = body.op(i);
      const operands = body.valueOperands(i);
      for (let k = 0; k < operands.length; k++) {
        const root = rootOf(operands[k]!);
        if (root === undefined) continue;
        const reads = op === OP_PROP_GET || op === OP_TRUTHY || op === OP_NULLISH_TEST || op === OP_STRICT_EQ || op === OP_TYPEOF ||
          (op === OP_CONVERT_CHECK && records.has(body.resolve(operands[k]!))) || (k === 0 && shadowRead(i));
        if (!reads) out.delete(root);
      }
    }
    const tv = body.termVal(b);
    const atTerm = tv >= 0 ? rootOf(tv) : undefined;
    if (atTerm !== undefined) out.delete(atTerm);
    for (const e of body.edges(b)) for (const v of e.args) {
      const root = rootOf(v);
      if (root !== undefined) out.delete(root);
    }
  }
  return out;
}

export const SHAPE_SPEC_CAP = 8;
// Whole program, in the inliner's units. Room for eight 2K bodies, or
// ~300 just above threshold. Charge even a clone replacing a dead default.
export const SHAPE_SPEC_BUDGET = 16 * 1024;

/** The one whole-program clone budget (SHAPE_SPEC_BUDGET), shared by shape instances and capture instances. */
export class CloneBudget {
  remaining = SHAPE_SPEC_BUDGET;
  /** Take `units` if they fit. */
  take(units: number): boolean {
    if (units > this.remaining) return false;
    this.remaining -= units;
    return true;
  }
}

/** Direct entries keep the original ABI (including generic Value slots).
 * Share a read-only overlay with M4 and M5, leaving the assembled program untouched. */
export function instanceView(view: ProgramView, modules: readonly { readonly instances: readonly MirInstance[] }[]): ProgramView {
  const entries = new Map<string, CopyEntry>();
  const nothing = new Set<string>();
  for (const mod of modules) for (const inst of mod.instances) {
    addInstanceEntry(view, entries, inst);
    if (inst.func.returnsNothing) nothing.add(view.canonical(inst.defKey));
  }
  if (entries.size === 0 && nothing.size === 0) return view;
  return overrideProgramView(copiesView(view, entries), { returnsNothing: key => nothing.has(view.canonical(key)) });
}

/** `view` with the entries of copied instances. A copy is the same JS function as its base: `name`, `length` and `prototype`
 * (fnInfo) are the base declaration's, whatever key the copy is emitted under. */
export function copiesView(view: ProgramView, entries: ReadonlyMap<string, CopyEntry>): ProgramView {
  return overrideProgramView(view, {
    decl: key => entries.get(key)?.decl ?? view.decl(key),
    fnInfo: key => view.fnInfo(entries.get(key)?.base ?? key),
    returnsNothing: key => view.returnsNothing?.(entries.get(key)?.base ?? key) === true,
  });
}

/** A copied instance's own entry and the function it copies. */
export interface CopyEntry { readonly base: string; readonly decl: DeclView }

/** The declaration of a copied instance's own entry (its base's, under the instance's DefKey). */
export function addInstanceEntry(view: ProgramView, entries: Map<string, CopyEntry>, inst: MirInstance): void {
  const base = baseOf(inst);
  if (base === inst.defKey) return;
  const decl = view.decl(base)!;
  entries.set(inst.defKey, { base, decl: { ...decl, defKey: inst.defKey, entryExport: false } });
}

interface Site {
  readonly caller: MirInstance;
  readonly call: number;
}

interface ShapeGroup {
  flow: ReceiverSet;
  readonly sites: Site[];
}

interface Candidate {
  readonly size: number;
  readonly params: Map<number, Map<string, ShapeGroup>>;
  calls: number;
}

// One eliminated dispatch is the smallest observable static win. An extra
// body must also be free of residual dispatch, object construction and tuple guards.
export const SHAPE_SPEC_MIN_SAVINGS = 1;

function shapeFunc(view: ProgramView, fn: MirFunc, shape: ShapeBinding, body = fn.body.clone()): MirFunc {
  const obj = shape.flow.objects[0]!;
  const type = typeof obj === "string" ? view.decl(obj)?.type : undefined;
  if (type) body.setValueType(fn.params[shape.param]!, type);
  return { ...fn, body, params: fn.params.slice(), localSlots: fn.localSlots.slice() };
}

/** One class or ordered shape, shared by parameter and capture specialization. */
export function shapeOrClassKey(obj: ShapeOrClass): string {
  return typeof obj === "string" ? "class:" + obj : shapeKey(obj);
}

/** The ops a shape or capture instance exists to remove (dynamic key reads, tests and writes). */
export function property(op: number): boolean {
  return op === OP_PROP_GET || op === OP_PROP_HAS || op === OP_PROP_SET;
}

// Run the same receiver and static-field decisions as release on scratch SSA.
// Compare instruction identities so a fold elsewhere cannot pay for this param.
export function trial(view: ProgramView, plan: ClosedWorldPlan, inst: MirInstance, shape?: ShapeBinding) {
  const func = shape
    ? shapeFunc(view, inst.func, shape)
    : { ...inst.func, body: inst.func.body.clone(), params: inst.func.params.slice(), localSlots: inst.func.localSlots.slice() };
  const { body } = func;
  specializeAccess(view, plan, shape ? { ...inst, func, shape } : { ...inst, func });
  const fixed = localKeys(inst.module, body);
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) lowerStaticAccess(view, inst.module, body, i, fixed);
  return body;
}

/** Plan over the original graph exactly once. Patch ALL edges before copying
 * any body: even a recursive SCC can only refer to this finite set of entries.
 * A mixed or unknown edge still calls the shared entry. */
export function instantiateShapes(view: ProgramView, defaults: MirInstance[][], plan: ClosedWorldPlan,
    summaries: readonly ModuleSummary[], log?: FateLog, budget = new CloneBudget()): MirInstance[][] {
  const roots = new Set<string>();
  for (const m of summaries) for (const key of m.nonCallRefs) roots.add(view.canonical(key));
  const candidates = new Map<string, Candidate>();
  const lang = view.langDefs();
  for (const list of defaults) for (const inst of list) {
    const key = view.canonical(inst.defKey);
    const summary = plan.summary(key);
    if (!summary || summary.opaqueParams || !summary.paramCount || lang.has(key)) continue;
    const decl = view.decl(key);
    if (!decl || decl.kind !== DECL_FUNC || (decl.flags & DECL_FLAG_STATIC)) continue;
    const sig = funcSigOf(view.types, decl.type);
    if (!sig || sig.params.some(p => p.rest) || sig.params.length !== inst.func.params.length) continue;
    const params = new Map<number, Map<string, ShapeGroup>>();
    sig.params.forEach((p, k) => {
      const tag = view.types.getType(p.type)?.tag;
      if (tag === TY_OBJECT || tag === TY_IFACE) params.set(k, new Map());
    });
    if (!params.size) continue;
    const size = liveSize(inst.func.body);
    if (size <= INLINE_MAX_SIZE) continue;
    if (decl.entryExport) roots.add(key);
    candidates.set(key, { size, params, calls: 0 });
  }
  if (!candidates.size) return defaults;
  for (const list of defaults) for (const caller of list) {
    const { body, params } = caller.func;
    let graph: FlowGraph | undefined;
    for (const b of body.blockOrder()) for (const call of body.instsOf(b)) {
      if (body.op(call) !== OP_CALL) continue;
      const target = candidates.get(view.canonical(caller.module.def(body.a(call))));
      if (!target) continue;
      target.calls++;
      graph ??= new FlowGraph(caller.module, body, params, view.types);
      const args = body.listOperands(call);
      for (const [k, groups] of target.params) {
        const arg = args[k];
        if (arg === undefined) continue;
        const flow = plan.flowClasses(caller.defKey, graph.termOf(arg));
        if (!flow || flow.nullish || flow.objects.length !== 1) continue;
        const obj = flow.objects[0]!;
        if (typeof obj === "string" && !view.classInfo(obj)?.literalKeys) continue;
        const id = shapeOrClassKey(obj);
        let group = groups.get(id);
        if (!group) groups.set(id, group = { flow, sites: [] });
        // Same layout, different allocations: absence needs every alias closed.
        if (flow.open) group.flow = flow;
        group.sites.push({ caller, call });
      }
    }
  }

  const hashes = new CheckedNameHashes("shape instance");
  const copies = new Map<MirInstance, { shape: ShapeBinding; repKey: string; defKey: string }[]>();
  for (const list of defaults) for (const inst of list) {
    const base = view.canonical(inst.defKey);
    const target = candidates.get(base);
    if (!target) continue;
    // One dimension per function, most covered calls first, then lowest
    // parameter index. Never form a Cartesian product or truncate for budget.
    let count = 0;
    let shared: MirFunc["body"] | undefined;
    const { body, params } = inst.func;
    const graph = new FlowGraph(inst.module, body, params, view.types);
    let best: { param: number; groups: Map<string, ShapeGroup> } | undefined;
    for (const [param, groups] of target.params) {
      if (groups.size > SHAPE_SPEC_CAP) {
        if (log) for (const group of groups.values()) for (const { caller, call } of group.sites)
          log.shapeCap(caller, call, param, SHAPE_SPEC_CAP, groups.size);
        continue;
      }
      if (!groups.size || groups.size * target.size > budget.remaining) continue;
      const accesses: number[] = [];
      for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
        if (property(body.op(i)) && graph.termOf(body.a(i)).params.includes(param)) accesses.push(i);
      }
      if (!accesses.length) continue;
      // A sole entry replacing the original does not duplicate any work.
      // For extra bodies subtract what class-based specialization already resolves on the shared path.
      const extra = groups.size > 1 || roots.has(base) || groups.values().next().value!.sites.length < target.calls;
      if (extra) shared ??= trial(view, plan, inst);
      const dynamic = extra ? accesses.filter(i => property(shared!.op(i))) : accesses;
      if (dynamic.length < SHAPE_SPEC_MIN_SAVINGS) continue;
      const profitable = new Map<string, ShapeGroup>();
      let covered = 0;
      for (const [id, group] of groups) {
        const result = trial(view, plan, inst, { base, param, flow: group.flow });
        if (extra && unsafeShapeCopy(view, result)) continue;
        const saved = dynamic.filter(i => !property(result.op(i))).length;
        if (saved < SHAPE_SPEC_MIN_SAVINGS) continue;
        profitable.set(id, group);
        covered += group.sites.length;
      }
      if (covered <= count) continue;
      count = covered;
      best = { param, groups: profitable };
    }
    if (!best) continue;
    budget.take(target.size * best.groups.size);
    if (count < target.calls) roots.add(base);
    const { param, groups } = best;
    copies.set(inst, [...groups.keys()].sort().map(id => {
      const { flow, sites } = groups.get(id)!;
      const repKey = "shape:" + param + ":" + hashes.hash(id);
      const defKey = base + "@" + repKey;
      log?.shapeEntry(defKey, base);
      for (const { caller, call } of sites) caller.func.body.setA(call, caller.module.internDef(defKey));
      return { shape: { base, param, flow }, repKey, defKey };
    }));
  }
  return defaults.map(list => list.flatMap(inst => {
    const selected = copies.get(inst);
    if (!selected) return [inst];
    const keep = roots.has(view.canonical(inst.defKey));
    const extra = keep || selected.length > 1;
    const out: MirInstance[] = keep ? [inst] : [];
    for (const { shape, repKey, defKey } of selected) {
      const func = { ...shapeFunc(view, inst.func, shape, extra ? undefined : inst.func.body), defIdx: inst.module.internDef(defKey) };
      out.push({ module: inst.module, func, defKey, repKey, shape, extraShapeCopy: extra });
    }
    return out;
  }));
}
