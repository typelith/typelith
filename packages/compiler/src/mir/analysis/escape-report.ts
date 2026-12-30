// The release allocation-fate log behind `lith inspect facts --escape`.
//
// Every allocation site of the release MIR — obj.new (object literal), class.new, arr.new (array literal), closure.make, and
// each remaining call of the `objectRest` language item (a materialized `...rest` object) — gets one final fate:
//   sroa     a scalar-replacement pass deleted it (the pass calls `AllocationFates.scalarReplaced` right before removing it);
//   removed  some other pass deleted it (dead after inlining or folding; seen by the per-application diff below);
//   stack    the final body allocates it in the frame (alloc.stack, or obj.new with the STACK_SHAPE tag);
//   heap     with a structured `HeapWhy`, recorded by the pass that kept it on the heap (m3-stack-reuse today; m3-sroa-object
//            and the cross-call stack placement call the same `AllocationFates`), or, for kinds no pass
//            places on the stack (arrays, closures), the first escaping use found at report time.
// Facts are kept where the decisions are made: the log only records, it never decides, and a disabled or bisected-out pass
// leaves its sites `not-analyzed` rather than guessed. Nothing here costs anything when no log is passed (ReleaseOptions.fates).
//
// Source location: an allocation keeps the origin of the MIR₁ instruction it was copied from (m3-inline reports each copy
// through `FateLog.copied`), so a literal inlined into another module still points at where it was written (instSites are
// byte offsets of the defining module's file, so the copy's own site would be the call site). `argument` says whether that
// MIR₁ allocation was passed directly as an argument of a call (the audit tool derives its own categories from it).

import { OBJECT_REST_LANG } from "../../fe/assemble/stdlib.ts";
import { utf8OffsetToUtf16LineCol } from "../../fe/diag.ts";
import { splitDefKey, type DefKey } from "../../hir/ids.ts";
import { FK_INIT, type MirBody, type MirModule } from "../ir/body.ts";
import { intrinsicInfo } from "../lowering/intrinsics.ts";
import { baseOf, type MirInstance } from "../optimization/m3-instantiate.ts";
import {
  CALLC_THIS, OP_ALLOC_STACK, OP_ARR_GET, OP_ARR_LEN, OP_ARR_NEW, OP_BOX_NEW, OP_BOX_SET, OP_CALL, OP_CALL_CLOSURE, OP_CLASS_NEW,
  OP_CLOSURE_MAKE, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, OP_CORO_SAVE, OP_ENV_SET, OP_REP_BOX, OP_FIELD_GET, OP_FIELD_SET, OP_GLOBAL_SET, OP_INTRINSIC, OP_OBJ_NEW, OP_SEND,
  OP_SEND_TABLE, STACK_SHAPE, T_BR, T_RETURN, T_SWITCH, T_THROW, VK_INST, opInfo,
} from "../ir/ops.ts";
import type { ProgramView } from "../ir/program-view.ts";

export const ESCAPE_REPORT_SCHEMA = "lith.escape-report.v1";

export type AllocKind = "object-literal" | "class-new" | "array-literal" | "closure" | "object-rest";
export type Fate = "sroa" | "removed" | "stack" | "heap";
/** What an allocation escaped through (the first such use in block order). */
export type EscapeVia =
  | "return" | "throw" | "global" | "field-store" | "capture" | "coro-save" | "callee-param" | "receiver" | "dynamic-call" | "runtime-call"
  | "block-arg" | "cross-iteration" | "condition" | "operand";
/** The budgets an allocation can exceed (the stack ones are mir-cert-verify.gen.ts constants; SHAPE_SPEC_CAP belongs to shape specialization). */
export type CapName = "STACK_OBJECT_SLOTS" | "STACK_OBJECTS_MAX" | "STACK_FRAME_WORDS" | "SHAPE_SPEC_CAP";
/** Structural reasons a non-escaping allocation still is not placed in the frame. */
export type NotEligible = "module-init" | "inherited-fields" | "unknown-layout" | "layout-plan" | "no-stack-lowering";

export type EscapeWhy = {
  readonly reason: "escapes";
  readonly via: EscapeVia;
  /** callee-param: the direct callee (canonical DefKey) and the argument index. */
  readonly callee?: string;
  readonly param?: number;
  /** runtime-call: the intrinsic; operand: the MIR op that is not an admitted use. */
  readonly op?: string;
};
export type HeapWhy =
  | EscapeWhy
  | { readonly reason: "cap-exceeded"; readonly cap: CapName; readonly limit: number; readonly need: number }
  | { readonly reason: "materialized-rest" }
  | { readonly reason: "not-eligible"; readonly detail: NotEligible }
  | { readonly reason: "not-analyzed" };

/** The per-instance sink a deciding pass writes to (`FateLog.sink`); `value` is the allocation's result value. */
export interface AllocationFates {
  /** Call right before deleting the allocation instruction. */
  scalarReplaced(value: number): void;
  placedOnStack(value: number): void;
  /** The allocation stays a heap allocation, for this reason. */
  keptOnHeap(value: number, why: HeapWhy): void;
}

/** A MIR₁ allocation passed directly as an argument: `callee` null = a dynamic call (call.closure / send). */
export interface ArgumentUse { readonly callee: string | null; readonly param: number }

interface Origin {
  readonly module: MirModule;
  readonly site: number;
  /** Canonical DefKey of the function the allocation is written in. */
  readonly fn: string;
  readonly kind: AllocKind;
  readonly argument?: ArgumentUse;
  readonly shapeCap?: HeapWhy;
  /** Set when a pass created the allocation (it has no MIR₁ instruction): the pass name. */
  readonly synthesized?: string;
}

interface Decision { readonly fate: "sroa" | "stack" | "heap"; readonly why?: HeapWhy; readonly pass: string }

/** One reported allocation (`EscapeReport.sites`). */
export interface EscapeSite {
  readonly module: string;
  /** Declaration path of the function the allocation is written in (the DISubprogram name). */
  readonly function: string;
  readonly defKey: string;
  /** The instance the allocation ended up in (differs from defKey when it was inlined). */
  readonly instance: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly kind: AllocKind;
  readonly fate: Fate;
  /** null exactly when fate is not "heap". */
  readonly reason: HeapWhy["reason"] | null;
  readonly via?: EscapeVia;
  readonly callee?: string;
  readonly param?: number;
  readonly op?: string;
  readonly cap?: CapName;
  readonly limit?: number;
  readonly need?: number;
  readonly detail?: NotEligible;
  /** The pass that decided (sroa / removed / stack / heap with a recorded reason). */
  readonly pass?: string;
  readonly argument?: ArgumentUse;
  readonly synthesized?: string;
  /** Whether the instance is emitted (closed-world live); counts use emitted sites only. */
  readonly emitted: boolean;
}

export interface EscapeReport {
  readonly schema: typeof ESCAPE_REPORT_SCHEMA;
  readonly sites: readonly EscapeSite[];
}

const ALLOC_OPS: ReadonlyMap<number, AllocKind> = new Map([
  [OP_OBJ_NEW, "object-literal"], [OP_CLASS_NEW, "class-new"], [OP_ALLOC_STACK, "class-new"], [OP_ARR_NEW, "array-literal"],
  [OP_CLOSURE_MAKE, "closure"],
]);

/** How many value conversions `useEscape` follows from an allocation to the use that lets it out. */
const CONVERSION_DEPTH = 4;

/**
 * How the use of an allocation as operand `k` of instruction `i` lets it out of the frame; undefined for the uses that keep
 * it local (field / element / length reads and writes on it, calling it). One labelling for every reporter: m3-stack-reuse
 * calls it for the operands its own (stricter) confinement rule rejects. A value conversion (convert.widen / convert.check /
 * rep.box) is followed to the first escaping use of its result; one whose result does not escape is reported as the
 * `operand` it is (the confinement rule does not look through conversions).
 */
export function useEscape(view: ProgramView, mod: MirModule, body: MirBody, i: number, k: number, depth = 0): EscapeWhy | undefined {
  const op = body.op(i);
  switch (op) {
    case OP_CONVERT_WIDEN: case OP_CONVERT_CHECK: case OP_REP_BOX: {
      const through = k === 0 && depth < CONVERSION_DEPTH && body.result(i) >= 0 ? firstEscape(view, mod, body, body.result(i), depth + 1) : undefined;
      return through ?? { reason: "escapes", via: "operand", op: opInfo(op).name };
    }
    case OP_FIELD_GET: case OP_ARR_GET: case OP_ARR_LEN:
      return k === 0 ? undefined : { reason: "escapes", via: "operand", op: opInfo(op).name };
    case OP_FIELD_SET:
      return k === 0 ? undefined : { reason: "escapes", via: "field-store" };
    case OP_CALL:
      return { reason: "escapes", via: "callee-param", callee: view.canonical(mod.def(body.a(i))), param: k };
    case OP_CALL_CLOSURE: {
      if (k === 0) return undefined;
      const param = k - 1 - ((body.subop(i) & CALLC_THIS) !== 0 ? 1 : 0);
      return param < 0 ? { reason: "escapes", via: "receiver" } : { reason: "escapes", via: "dynamic-call", param };
    }
    case OP_SEND: case OP_SEND_TABLE:
      return k === 0 ? { reason: "escapes", via: "receiver" } : { reason: "escapes", via: "dynamic-call", param: k - 1 };
    case OP_GLOBAL_SET: return { reason: "escapes", via: "global" };
    case OP_CLOSURE_MAKE: case OP_ENV_SET: case OP_BOX_NEW: case OP_BOX_SET: return { reason: "escapes", via: "capture" };
    case OP_CORO_SAVE: return { reason: "escapes", via: "coro-save" };
    case OP_INTRINSIC: return { reason: "escapes", via: "runtime-call", op: intrinsicInfo(body.a(i))?.name ?? `intrinsic ${body.a(i)}` };
    case OP_OBJ_NEW: case OP_ARR_NEW: case OP_CLASS_NEW: return { reason: "escapes", via: "field-store" };
    default:
      return (opInfo(op).stores & (1 << k)) !== 0 ? { reason: "escapes", via: "field-store" } : { reason: "escapes", via: "operand", op: opInfo(op).name };
  }
}

/** The escape a block terminator gives its value operand (return / throw / branch condition). */
export function termEscape(term: number): EscapeWhy | undefined {
  if (term === T_RETURN) return { reason: "escapes", via: "return" };
  if (term === T_THROW) return { reason: "escapes", via: "throw" };
  if (term === T_BR || term === T_SWITCH) return { reason: "escapes", via: "condition" };
  return undefined;
}

const BLOCK_ARG: EscapeWhy = { reason: "escapes", via: "block-arg" };

/**
 * The release allocation-fate log (ReleaseOptions.fates). The release pipeline calls `register` once per instance before
 * the M3 passes, brackets every pass application with `begin` / `end` (the diff attributes deletions and new allocations),
 * hands passes `sink(inst)`, and m3-inline calls `copied` for every allocation it copies. `report` builds the sites.
 */
export class FateLog {
  private readonly view: ProgramView;
  private readonly origins = new Map<MirBody, Map<number, Origin>>();
  private readonly decisions = new Map<MirBody, Map<number, Decision>>();
  private readonly live = new Map<MirBody, Set<number>>();
  private readonly gone: { readonly inst: MirInstance; readonly origin: Origin; readonly fate: "sroa" | "removed"; readonly pass: string }[] = [];
  private pass = "";
  private readonly instances: MirInstance[] = [];

  constructor(view: ProgramView) {
    this.view = view;
  }

  private readonly shapeEntries = new Map<string, string>();
  shapeEntry(def: string, base: string): void {
    this.shapeEntries.set(def, base);
  }

  // Only the actual rejected edges qualify. Unknown arguments of the same
  // callee, and allocations escaping through another use, keep their own reason.
  private readonly shapeCaps = new Map<string, Map<number, Map<number, HeapWhy>>>();
  shapeCap(caller: MirInstance, call: number, param: number, limit: number, need: number): void {
    const key = this.view.canonical(caller.defKey);
    let sites = this.shapeCaps.get(key);
    if (!sites) this.shapeCaps.set(key, sites = new Map());
    let caps = sites.get(call);
    if (!caps) sites.set(call, caps = new Map());
    caps.set(param, { reason: "cap-exceeded", cap: "SHAPE_SPEC_CAP", limit, need });
  }

  // A captured allocation whose closure had more capture shapes than SHAPE_SPEC_CAP.
  private readonly captureCaps = new Map<MirBody, Map<number, HeapWhy>>();
  captureCap(maker: MirInstance, value: number, limit: number, need: number): void {
    const body = maker.func.body;
    if (body.valueKind(value) !== VK_INST || !ALLOC_OPS.has(body.op(body.valueDef(value)))) return;
    let caps = this.captureCaps.get(body);
    if (!caps) this.captureCaps.set(body, caps = new Map());
    caps.set(body.resolve(value), { reason: "cap-exceeded", cap: "SHAPE_SPEC_CAP", limit, need });
  }

  /** The MIR₁ allocations of an instance (its body is still the MIR₁ clone). */
  register(inst: MirInstance): void {
    const body = inst.func.body;
    if (this.origins.has(body)) return;
    this.instances.push(inst);
    const own = new Map<number, Origin>();
    this.origins.set(body, own);
    const fn = this.view.canonical(baseOf(inst));
    const args = argumentUses(this.view, inst, this.shapeEntries, this.shapeCaps.get(fn));
    for (const v of allocations(body)) {
      const use = args.get(v) ?? {};
      own.set(v, { ...placeOf(inst, body.valueDef(v)), fn, kind: ALLOC_OPS.get(body.op(body.valueDef(v)))!, ...use });
    }
    this.live.set(body, new Set(own.keys()));
  }

  /** Start one pass application on `inst`. */
  begin(_inst: MirInstance, pass: string): void {
    this.pass = pass;
  }

  /** End the application: deleted allocations without a decision are `removed` by this pass; new ones without an origin are synthesized. */
  end(inst: MirInstance): void {
    const body = inst.func.body;
    const before = this.live.get(body) ?? new Set<number>();
    const after = new Set(allocations(body));
    const own = this.originsOf(inst);
    for (const v of before) {
      if (after.has(v)) continue;
      const origin = own.get(v);
      if (origin === undefined) continue;
      const decided = this.decisions.get(body)?.get(v);
      this.gone.push({ inst, origin, fate: decided?.fate === "sroa" ? "sroa" : "removed", pass: decided?.fate === "sroa" ? decided.pass : this.pass });
    }
    for (const v of after) {
      if (before.has(v) || own.has(v)) continue;
      const i = body.valueDef(v);
      own.set(v, { ...placeOf(inst, i), fn: this.view.canonical(inst.defKey), kind: ALLOC_OPS.get(body.op(i))!, synthesized: this.pass });
    }
    this.live.set(body, after);
  }

  /**
   * The instance is not emitted (m3-capture-shapes: nothing refers to it after inlining, or capture copies replace it). Its
   * allocations are reported where their copies are (inline copies keep their origin), not here.
   */
  unregister(inst: MirInstance): void {
    const k = this.instances.indexOf(inst);
    if (k >= 0) this.instances.splice(k, 1);
    this.unregistered.add(inst);
  }
  private readonly unregistered = new Set<MirInstance>();

  /** The sink for the pass application now running on `inst`. */
  sink(inst: MirInstance): AllocationFates {
    const body = inst.func.body;
    const record = (value: number, d: Decision): void => {
      let m = this.decisions.get(body);
      if (m === undefined) this.decisions.set(body, m = new Map());
      m.set(body.resolve(value), d);
    };
    return {
      scalarReplaced: (value) => record(value, { fate: "sroa", pass: this.pass }),
      placedOnStack: (value) => record(value, { fate: "stack", pass: this.pass }),
      keptOnHeap: (value, why) => {
        const origin = this.originsOf(inst).get(body.resolve(value));
        const cap = origin?.shapeCap && why.reason === "escapes" && why.via === "callee-param" && why.callee &&
          origin.argument?.callee === (this.shapeEntries.get(why.callee) ?? why.callee) && origin.argument.param === why.param
          ? origin.shapeCap : undefined;
        const captured = !cap && why.reason === "escapes" && why.via === "capture" ? this.captureCaps.get(body)?.get(body.resolve(value)) : undefined;
        record(value, { fate: "heap", why: cap ?? captured ?? why, pass: cap ? "m3-instantiate" : captured ? "m3-capture-shapes" : this.pass });
      },
    };
  }

  /** m3-inline copied `srcValue`'s allocation of `callee` into `caller` as `copy`: the copy keeps the original's origin. */
  copied(caller: MirInstance, copy: number, callee: MirInstance, srcValue: number): void {
    const origin = this.originsOf(callee).get(srcValue) ?? this.ownOrigin(callee, srcValue);
    if (origin !== undefined) this.originsOf(caller).set(copy, origin);
  }

  /**
   * The sites of every registered instance after M4. `emitted` says which instances the closed-world emitter keeps
   * (pipeline.ts liveInstances); `sources` turns byte offsets into UTF-16 columns (FrontendOutput.sourceBytes).
   */
  report(emitted?: ReadonlySet<MirInstance>, sources?: ReadonlyMap<string, Uint8Array>): EscapeReport {
    const sites: EscapeSite[] = [];
    const at = (o: Origin): { line: number | null; column: number | null } => {
      if (o.site < 0 || o.module.lineStarts === undefined) return { line: null, column: null };
      const p = utf8OffsetToUtf16LineCol(o.module.lineStarts, sources?.get(o.module.moduleKey), o.site);
      return { line: p.line, column: p.col };
    };
    const row = (inst: MirInstance, o: Origin, fate: Fate, kind: AllocKind, why: HeapWhy | undefined, pass: string | undefined): EscapeSite => ({
      module: o.module.moduleKey, function: splitDefKey(o.fn as DefKey).declPath, defKey: o.fn, instance: this.view.canonical(inst.defKey),
      ...at(o), kind, fate, reason: why?.reason ?? null, ...flatWhy(why), ...(pass !== undefined ? { pass } : {}),
      ...(o.argument ? { argument: o.argument } : {}), ...(o.synthesized !== undefined ? { synthesized: o.synthesized } : {}),
      emitted: emitted === undefined || emitted.has(inst),
    });
    for (const g of this.gone) if (!this.unregistered.has(g.inst)) sites.push(row(g.inst, g.origin, g.fate, g.origin.kind, undefined, g.pass));
    const rest = this.view.langItem(OBJECT_REST_LANG);
    for (const inst of this.instances) {
      const body = inst.func.body;
      const own = this.originsOf(inst);
      const decided = this.decisions.get(body);
      for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
        const op = body.op(i);
        if (op === OP_CALL && rest !== undefined && this.view.canonical(inst.module.def(body.a(i))) === rest) {
          const o: Origin = { ...placeOf(inst, i), fn: this.view.canonical(inst.defKey), kind: "object-rest" };
          sites.push(row(inst, o, "heap", "object-rest", { reason: "materialized-rest" }, undefined));
          continue;
        }
        const kind = ALLOC_OPS.get(op);
        const v = body.result(i);
        if (kind === undefined || v < 0) continue;
        const o = own.get(v) ?? this.ownOrigin(inst, v)!;
        if (op === OP_ALLOC_STACK || (op === OP_OBJ_NEW && body.subop(i) === STACK_SHAPE)) {
          sites.push(row(inst, o, "stack", o.kind, undefined, decided?.get(v)?.pass));
          continue;
        }
        const d = decided?.get(v);
        if (d?.fate === "heap") sites.push(row(inst, o, "heap", o.kind, d.why, d.pass));
        else sites.push(row(inst, o, "heap", o.kind, this.unrecorded(inst, v, kind), undefined));
      }
    }
    return { schema: ESCAPE_REPORT_SCHEMA, sites };
  }

  /** A heap allocation no pass gave a reason for: arrays and closures have no stack lowering; the rest were not analyzed. */
  private unrecorded(inst: MirInstance, v: number, kind: AllocKind): HeapWhy {
    if (kind === "object-literal" || kind === "class-new") {
      return inst.func.kind === FK_INIT ? { reason: "not-eligible", detail: "module-init" } : { reason: "not-analyzed" };
    }
    return firstEscape(this.view, inst.module, inst.func.body, v, 0) ?? { reason: "not-eligible", detail: "no-stack-lowering" };
  }

  private originsOf(inst: MirInstance): Map<number, Origin> {
    let m = this.origins.get(inst.func.body);
    if (m === undefined) this.origins.set(inst.func.body, m = new Map());
    return m;
  }

  private ownOrigin(inst: MirInstance, v: number): Origin | undefined {
    const body = inst.func.body;
    const kind = ALLOC_OPS.get(body.op(body.valueDef(v)));
    return kind === undefined ? undefined : { ...placeOf(inst, body.valueDef(v)), fn: this.view.canonical(inst.defKey), kind };
  }
}

/** Where the instruction was written: that of a copied function is in the file of that function. */
function placeOf(inst: MirInstance, i: number): Pick<Origin, "module" | "site"> {
  const site = inst.func.body.instSites.get(i), copy = inst.func.body.inlinedSite(site);
  return copy === undefined ? { module: inst.module, site } : { module: copy.call.module, site: copy.at };
}

function flatWhy(why: HeapWhy | undefined): Partial<EscapeSite> {
  if (why === undefined) return {};
  switch (why.reason) {
    case "escapes": return { via: why.via, ...(why.callee !== undefined ? { callee: why.callee } : {}), ...(why.param !== undefined ? { param: why.param } : {}), ...(why.op !== undefined ? { op: why.op } : {}) };
    case "cap-exceeded": return { cap: why.cap, limit: why.limit, need: why.need };
    case "not-eligible": return { detail: why.detail };
    default: return {};
  }
}

/** The allocation result values of a body, in block order. */
function allocations(body: MirBody): number[] {
  const out: number[] = [];
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    if (ALLOC_OPS.has(body.op(i)) && body.result(i) >= 0) out.push(body.result(i));
  }
  return out;
}

/** MIR₁ allocations passed (through widening conversions only) as an argument of a call. */
function argumentUses(view: ProgramView, inst: MirInstance, entries: ReadonlyMap<string, string>,
    caps: ReadonlyMap<number, ReadonlyMap<number, HeapWhy>> | undefined): Map<number, Pick<Origin, "argument" | "shapeCap">> {
  const body = inst.func.body;
  const out = new Map<number, Pick<Origin, "argument" | "shapeCap">>();
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    const op = body.op(i);
    if (op !== OP_CALL && op !== OP_CALL_CLOSURE && op !== OP_SEND && op !== OP_SEND_TABLE) continue;
    const target = op === OP_CALL ? view.canonical(inst.module.def(body.a(i))) : null;
    const callee = target === null ? null : entries.get(target) ?? target;
    const skip = op === OP_CALL_CLOSURE && (body.subop(i) & CALLC_THIS) !== 0 ? 1 : 0;
    body.listOperands(i).forEach((arg, k) => {
      if (k < skip) return;
      const v = body.stripWiden(arg, () => true);
      if (body.valueKind(v) !== VK_INST || !ALLOC_OPS.has(body.op(body.valueDef(v))) || out.has(v)) return;
      const shapeCap = caps?.get(i)?.get(k);
      out.set(v, { argument: { callee, param: k - skip }, ...(shapeCap ? { shapeCap } : {}) });
    });
  }
  return out;
}

/** The first use (block order) that lets `v` out of its frame. */
function firstEscape(view: ProgramView, mod: MirModule, body: MirBody, v: number, depth: number): EscapeWhy | undefined {
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      const ops = body.valueOperands(i);
      for (let k = 0; k < ops.length; k++) {
        if (ops[k] !== v) continue;
        const e = useEscape(view, mod, body, i, k, depth);
        if (e !== undefined) return e;
      }
    }
    if (body.termVal(b) >= 0 && body.resolve(body.termVal(b)) === v) {
      const e = termEscape(body.termOp(b));
      if (e !== undefined) return e;
    }
    for (const e of body.edges(b)) if (e.args.some(a => body.resolve(a) === v)) return BLOCK_ARG;
  }
  return undefined;
}
