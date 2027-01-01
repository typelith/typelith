// The MIR part of the release pipeline (M2 and the M3 optimization passes; M1 and M4 are shared with dev through dev-pipeline.ts):
//   all modules m1 -> M2 (m2-extract-summary per module, one whole-program m2-solve-tfa) -> m3-instantiate per function (bounded cloning by argument shape) ->
//   M3 passes function by function, bottom up in the call graph (callees before callers; aliases flattened and STAGE_OPT verified after each) -> LATE_PASSES per instance (no later
//   inlining copies bodies into callers) -> the four M4 passes (legalizeInstance). Serial, no cache.
//
// `--opt-bisect-limit`: each "pass applied to a function" is one application, numbered from 1 in a fixed order (functions in bottomUp order:
// depth-first postorder over direct-call edges, roots by module initOrder and order within the module; passes in RELEASE_PASSES order); limit = K runs only applications numbered ≤ K (mandatory passes are not numbered and always run; K = 0 runs only those, -1 no limit).
// The granularity is a single function, so a miscompile bisects to one application. Passes can also be disabled by name.

import type { ReadableSeg } from "../../hir/tree/segment.ts";
import type { MirInstance } from "../optimization/m3-instantiate.ts";
import { addInstanceEntry, baseOf, CloneBudget, copiesView, type CopyEntry, instantiateDefault, instantiateShapes } from "../optimization/m3-instantiate.ts";
import { CAPTURE_ROUNDS, deferredTargets, specializeCaptures } from "../optimization/m3-capture-shapes.ts";
import { FK_INIT, type MirFunc, type MirBody, type MirModule } from "../ir/body.ts";
import { type ModuleMirInstances, legalizeInstance, lowerModuleMir1 } from "./dev-pipeline.ts";
import { bottomUp, solveEscape, type EscapeSummary } from "../facts/m2-escape.ts";
import { extractSummary } from "../facts/m2-extract-summary.ts";
import { returnsNothing } from "../facts/m2-void-returns.ts";
import { type ClosedWorldPlan, type TfaStats, solveTfa } from "../facts/m2-solve-tfa.ts";
import { inlineSmall } from "../optimization/m3-inline.ts";
import { planDrilling, scalarReplaceObjects } from "../optimization/m3-sroa-object.ts";
import { receiverIgnored, scalarReplaceArrays } from "../optimization/m3-sroa-array.ts";
import { stringBuilders } from "../optimization/m3-string-builder.ts";
import { gvnFold } from "../optimization/m3-gvn-fold.ts";
import { frozenConstArrays } from "../facts/m2-frozen-globals.ts";
import { licm } from "../optimization/m3-licm-bce.ts";
import { localKeys, lowerStaticAccess } from "../legalization/m4-lower-open-poly.ts";
import { stackAllocate } from "../optimization/m3-stack-reuse.ts";
import { narrowInts } from "../optimization/m3-narrow-int.ts";
import { dispatchInitializedCases, simplifyCfg } from "../optimization/m3-simplify-cfg.ts";
import { threadGuards } from "../optimization/m3-thread-guards.ts";
import { type SpecializeCounters, specializeAccess } from "../optimization/m3-specialize-access.ts";
import { overrideProgramView, type ProgramView } from "../ir/program-view.ts";
import { calleeSig, fieldRep } from "../legalization/m4-legalize-rep.ts";
import { intrinsicInfo } from "../lowering/intrinsics.ts";
import { type ProvenNarrow, provenNarrowOf } from "../facts/release-facts.ts";
import type { AllocationFates, FateLog } from "../analysis/escape-report.ts";
import { type CertOracles, STAGE_INSTANCE, STAGE_OPT, assertCertified, assertVerified, certOraclesOf, narrowFieldOracle } from "../verification/verify.ts";
import { F_TDZ_EARLY, F_TDZ_STATIC, OP_GLOBAL_GET, REP_BOOL, REP_F64, REP_REF, REP_VALUE, OP_INTRINSIC, OP_TDZ_CHECK } from "../ir/ops.ts";
import { splitDefKey, type DefKey } from "../../hir/ids.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

interface PassCtx {
  escape?: EscapeSummary;
  readonly view: ProgramView;
  readonly plan: ClosedWorldPlan;
  readonly inlineCallbacks: boolean;
  readonly funcs: ReadonlyMap<string, MirInstance>;
  readonly specialize: SpecializeCounters;
  readonly bases: ReadonlySet<string>;
  drill?: ReturnType<typeof planDrilling>;
  /** The fate sink of the instance being optimized (only with ReleaseOptions.fates; escape-report.ts). */
  readonly fates: (inst: MirInstance) => AllocationFates | undefined;
  /** m3-inline's copy hook (FateLog.copied). */
  readonly copied: ((caller: MirInstance, copy: number, callee: MirInstance, src: number) => void) | undefined;
  /** m2-frozen-globals.ts: canonical DefKeys of never-written constant-array globals. */
  readonly frozen: ReadonlySet<string>;
  /** The narrow facts last asked for, kept until their body is edited. */
  narrow?: { readonly body: MirBody; readonly epoch: number; readonly narrow: ProvenNarrow };
  /** ReleaseOptions.verifyEachPass: a kept answer is compared with a new one. */
  readonly verify: boolean;
}

interface OptPass {
  readonly name: string;
  /** Always runs (not numbered for `--opt-bisect-limit`, cannot be disabled) but keeps its statistics. */
  readonly mandatory?: true;
  /** Uses binary64 comparisons (including LICM's first-trip test) or saturation proofs; skipped on 32-bit targets. */
  readonly binary64Only?: true;
  /** Returns the number of rewrites (for statistics; 0 means nothing changed). */
  readonly run: (ctx: PassCtx, inst: MirInstance) => number;
}

/**
 * The M3 optimization passes in order. Scalar replacement of boxes and the BCE half of m3-licm-bce are not here: what they depend on is not built yet.
 */
const PASSES: readonly OptPass[] = [
  { name: "m3-specialize-access", run: (ctx, inst) => specializeAccess(ctx.view, ctx.plan, inst, ctx.specialize) },
  { name: "m3-inline-hof", run: (ctx, inst) => inlineSmall(ctx.view, inst, ctx.funcs, () => narrowOf(ctx, inst), { hof: ctx.plan, copied: ctx.copied }) },
  // Inline copies (from m3-inline-hof and this pass) have concrete receivers: the same pass re-runs the access rewrite and
  // inlines the direct calls it makes there (there is no separate second pass)
  // A capture instance (m3-capture-shapes) also knows what the hidden fields of its captures hold: an inlined getter of one
  // exposes a read the binding resolves, so it repeats the rewrite on the getters it inlined (bounded).
  { name: "m3-inline-small", run: (ctx, inst) => {
    let n = inlineSmall(ctx.view, inst, ctx.funcs, () => narrowOf(ctx, inst), { inlineCallbacks: ctx.inlineCallbacks, copied: ctx.copied });
    for (let round = 0; round <= (inst.captures ? CAPTURE_ROUNDS : 0); round++) {
      const calls: number[] = [];
      n += specializeAccess(ctx.view, ctx.plan, inst, ctx.specialize, calls);
      if (calls.length === 0) break;
      n += inlineSmall(ctx.view, inst, ctx.funcs, () => narrowOf(ctx, inst), { only: new Set(calls), inlineCallbacks: ctx.inlineCallbacks, copied: ctx.copied });
    }
    return n;
  } },
  // Inline copies can expose a concrete receiver: resolve static accesses before SROA looks at the body, also when SROA is
  // bisected out (the same rewrite m4-lower-open-poly applies; here it runs on the M3 body).
  { name: "m3-lower-static-access", mandatory: true, run: (ctx, inst) => {
    const body = inst.func.body;
    const fixed = localKeys(inst.module, body);
    let n = 0;
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) if (lowerStaticAccess(ctx.view, inst.module, body, i, fixed)) n++;
    return n;
  } },
  { name: "m3-sroa-array", run: (ctx, inst) => scalarReplaceArrays(inst.func.body, ctx.view, () => narrowOf(ctx, inst), ctx.fates(inst),
    receiverIgnored(ctx.view, inst.module, inst.func.body)) },
  { name: "m3-gvn-fold", binary64Only: true, run: (ctx, inst) => gvnFold(inst.func.body, ctx.view, narrowOf(ctx, inst),
    (i) => ctx.frozen.has(ctx.view.canonical(inst.module.def(inst.func.body.a(i))))) },
  // After gvn (one check per value left); simplify-cfg then drops what the redirected edges made unreachable or uniform
  { name: "m3-thread-guards", run: (ctx, inst) => threadGuards(inst.func.body, ctx.view, () => narrowOf(ctx, inst)) },
  { name: "m3-simplify-cfg", run: (_ctx, inst) => simplifyCfg(inst.func.body) },
  { name: "m3-narrow-int", binary64Only: true, run: (ctx, inst) => {
    const { body } = inst.func;
    const mod = inst.module;
    return narrowInts(body, ctx.view, (i) => body.fixOperand(i, 0) < 0 ? undefined : ctx.plan.fieldIntRange(mod.def(body.fixOperand(i, 0)), mod.string(body.fixOperand(i, 1))));
  } },
  { name: "m3-licm-bce", binary64Only: true, run: (ctx, inst) => licm(inst.func.body, ctx.view, () => narrowOf(ctx, inst)) },
  { name: "m3-string-builder", run: (ctx, inst) => stringBuilders(inst.func.body, () => narrowOf(ctx, inst)) },
];

/** Narrow-representation facts of the current body of this instance (release-facts.ts); parameter representations come from the direct entry signature (the same calleeSig as m4-legalize-rep). */
function narrowOf(ctx: PassCtx, inst: MirInstance): ProvenNarrow {
  const { body } = inst.func;
  const last = ctx.narrow;
  const held = last !== undefined && last.body === body && last.epoch === body.editEpoch ? last.narrow : undefined;
  if (held !== undefined && !ctx.verify) return held;
  const narrow = computeNarrow(ctx.view, inst);
  if (held !== undefined) {
    // A missed edit shows as an answer that differs; the running pass gets facts nothing has asked yet, as without the slot
    for (let v = 0; v < body.valueCount; v++) {
      if (held(v) !== narrow(v)) throw new Error(`stale narrow facts of ${inst.defKey}: v${v}`);
    }
  }
  const fresh = held === undefined ? narrow : computeNarrow(ctx.view, inst);
  ctx.narrow = { body, epoch: body.editEpoch, narrow: fresh };
  return fresh;
}

function computeNarrow(view: ProgramView, inst: MirInstance): ProvenNarrow {
  const fn = inst.func;
  const body = fn.body;
  const mod = inst.module;
  const narrowField = narrowFieldOracle(view);
  return provenNarrowOf(view, body, fn.params, calleeSig(view, inst.defKey, fn).params, (i) => {
    if (body.fixOperand(i, 0) < 0) return false;
    const cls = mod.def(body.fixOperand(i, 0));
    const name = mod.string(body.fixOperand(i, 1));
    const rep = fieldRep(view, cls, name);
    // a Value slot of a narrow-storage field unboxes without a check (m4-legalize-rep provenField, the same oracle)
    return rep !== REP_VALUE || narrowField(cls, name, REP_REF, undefined) || narrowField(cls, name, REP_F64, undefined) || narrowField(cls, name, REP_BOOL, undefined);
  });
}

/**
 * Passes run per instance after PASSES of all functions: the alloc.stack of m3-stack-reuse is valid only in its own function (the certificate checks the frame budget),
 * so it must not be copied into a caller by inlining afterwards.
 */
const LATE_PASSES: readonly OptPass[] = [
  // Finish specialization and getter inlining in *every* closure before
  // changing shared environments. Finish drilling before promoting parents.
  { name: "m3-drill-captures", run: (ctx, inst) =>
    (ctx.drill ??= planDrilling(ctx.view, ctx.funcs, ctx.bases, i => narrowOf(ctx, i)))(inst) },
  { name: "m3-sroa-object", run: (ctx, inst) =>
    scalarReplaceObjects(ctx.view, inst, ctx.bases, () => narrowOf(ctx, inst), ctx.fates(inst)) },
  { name: "m3-stack-reuse", run: (ctx, inst) => stackAllocate(ctx.view, inst, ctx.fates(inst), ctx.escape) },
];

export const RELEASE_PASSES: readonly string[] = [...PASSES, ...LATE_PASSES].map((p) => p.name);
/** Passes that always run (statistics only; not numbered for bisection, not disableable). */
export const MANDATORY_PASSES: readonly string[] = [...PASSES, ...LATE_PASSES].filter((p) => p.mandatory === true).map((p) => p.name);

export interface ReleaseOptions {
  /** Run only pass applications numbered ≤ limit; undefined or -1 = no limit. */
  readonly optBisectLimit?: number | undefined;
  /** Passes disabled altogether (names from RELEASE_PASSES). */
  readonly disabled?: ReadonlySet<string> | undefined;
  /** One line per application (`BISECT: running pass (N) <pass> on <DefKey>` / `NOT running`), for reading the numbers while bisecting. */
  readonly trace?: ((line: string) => void) | undefined;
  /** Record every allocation's fate (`lith inspect facts --escape`, escape-report.ts); costs nothing when absent. */
  readonly fates?: FateLog | undefined;
  /** Run `assertVerified` after every intermediate M3/M4 pass (forced `true` by `LITH_VERIFY=mir` in gates; boundary `assertVerified` + `assertCertified` always run). */
  readonly verifyEachPass?: boolean | undefined;
}

export interface PassStat {
  /** Number of applications actually run. */
  applied: number;
  /** Number skipped by limit or disabled. */
  skipped: number;
  /** Sum of rewrite counts. */
  rewrites: number;
}

export interface ReleaseResult {
  readonly modules: ModuleMirInstances[];
  readonly stats: ReadonlyMap<string, PassStat>;
  /** Total number of numbered applications (the upper bound for bisecting). */
  readonly applications: number;
  /** Statistics of the M2 type flow, plus the rewrites of m3-specialize-access only type flow could prove. */
  readonly tfa: TfaStats & { readonly flowRewrites: number };
}

/** Exclude dead functions before summaries, TFA and optimization; retain synthesized callees by real MIR edges. */
function reachableModules(view: ProgramView, mods: readonly MirModule[]): void {
  if (view.reachableDefs === undefined) return;
  const all = new Map<string, { mod: MirModule; fn: MirFunc }>();
  const pending: string[] = [];
  for (const mod of mods) for (const fn of mod.funcs) {
    const key = view.canonical(mod.def(fn.defIdx));
    all.set(key, { mod, fn });
    if (fn.kind === FK_INIT || view.reachableDefs.has(key)) pending.push(key);
  }
  const live = new Set<string>();
  while (pending.length > 0) {
    const key = pending.pop()!;
    if (live.has(key)) continue;
    live.add(key);
    const entry = all.get(key);
    if (entry === undefined) continue;
    const { mod, fn } = entry;
    for (const block of fn.body.blockOrder()) for (const inst of fn.body.instsOf(block)) {
      if (fn.body.op(inst) === OP_INTRINSIC) {
        // m4-lower-open-poly lowers coroutine intrinsics (e.g. IN_CORO_ASYNC_AWAIT emitted by m1-corosplit
        // for `async function*` yields) into direct calls to their `@lang` function after reachableModules runs.
        const lang = intrinsicInfo(fn.body.a(inst))?.lang;
        const def = lang === undefined ? undefined : view.langItem(lang);
        if (def !== undefined) pending.push(view.canonical(def));
      }
      fn.body.forEachDef(inst, (ref) => pending.push(view.canonical(mod.def(ref))));
    }
  }
  for (const mod of mods) {
    const kept = mod.funcs.filter(fn => live.has(view.canonical(mod.def(fn.defIdx))));
    mod.funcs.length = 0;
    pushAll(mod.funcs, kept);
  }
}

export function runReleasePasses(view: ProgramView, mods: readonly MirModule[], options: ReleaseOptions = {}): ReleaseResult {
  for (const name of options.disabled ?? []) {
    if (!RELEASE_PASSES.includes(name)) throw new Error(`unknown release pass "${name}" (passes: ${RELEASE_PASSES.join(", ")})`);
    if (MANDATORY_PASSES.includes(name)) throw new Error(`release pass "${name}" is mandatory`);
  }
  reachableModules(view, mods);
  if (view.reachableDefs !== undefined) {
    const full = view;
    const reachable = view.reachableDefs;
    view = overrideProgramView(full, {
      allClasses: () => full.allClasses().filter(c => reachable.has(c.defKey)),
    });
  }
  const full = view, nothing = returnsNothing(view, mods);
  view = overrideProgramView(view, { returnsNothing: key => nothing.has(full.canonical(key)) });
  for (const mod of mods) mod.funcs.forEach((fn, k) => {
    if (nothing.has(view.canonical(mod.def(fn.defIdx)))) mod.funcs[k] = { ...fn, returnsNothing: true };
  });
  const limit = options.optBisectLimit ?? -1;
  const summaries = mods.map(mod => extractSummary(mod, view.target));
  const funcs = new Map<string, MirInstance>();
  // Allocation facts follow a call or a capture into a shape or capture copy as into its base.
  const plan = solveTfa(view, summaries, key => {
    const inst = funcs.get(key);
    return inst === undefined || baseOf(inst) === inst.defKey ? undefined : view.canonical(baseOf(inst));
  });
  // R8: the inliner copies a callee's current body, and callees go first (bottomUp), so a callee
  // has already had its own small calls inlined when a caller copies it.
  const defaults = mods.map(mod => mod.funcs.map(fn => instantiateDefault(view, mod, fn)));
  const budget = new CloneBudget();
  const perModule = options.disabled?.has("m3-specialize-access")
    ? defaults : instantiateShapes(view, defaults, plan, summaries, options.fates, budget);
  // Copies' own entries (m3-instantiate's shape instances now, m3-capture-shapes' capture instances later).
  const entries = new Map<string, CopyEntry>();
  const program = view;
  for (const list of perModule) for (const inst of list) addInstanceEntry(program, entries, inst);
  view = copiesView(program, entries);
  for (const list of perModule) for (const inst of list) assertVerified(inst.module, [inst.func], STAGE_OPT, "m3-instantiate");
  for (const list of perModule) for (const inst of list) funcs.set(view.canonical(inst.defKey), inst);
  const log = options.fates;
  for (const inst of log === undefined ? [] : perModule.flat()) log!.register(inst);
  const ctx: PassCtx = {
    bases: new Set(view.allClasses().flatMap(c => c.superDef ? [c.superDef] : [])),
    view, funcs, inlineCallbacks: options.disabled?.has("m3-inline-hof") !== true, plan, specialize: { flow: 0 }, frozen: frozenConstArrays(view, mods),
    fates: (inst) => log?.sink(inst), verify: options.verifyEachPass ?? false, copied: log === undefined ? undefined : (caller, copy, callee, src) => log.copied(caller, copy, callee, src),
  };
  const stats = new Map<string, PassStat>(RELEASE_PASSES.map((name) => [name, { applied: 0, skipped: 0, rewrites: 0 }]));
  let counter = 0;
  const apply = (pass: OptPass, inst: MirInstance): void => {
    const stat = stats.get(pass.name)!;
    const n = pass.mandatory === true ? 0 : ++counter;
    const supported = !pass.binary64Only || view.target?.pointerWidth !== 32;
    const run = pass.mandatory === true || (supported && (limit < 0 || n <= limit) && options.disabled?.has(pass.name) !== true);
    if (pass.mandatory !== true) options.trace?.(`BISECT: ${run ? "" : "NOT "}running pass (${n}) ${pass.name} on ${inst.defKey}`);
    if (!run) {
      stat.skipped++;
      return;
    }
    stat.applied++;
    log?.begin(inst, pass.name);
    const rewrites = pass.run(ctx, inst);
    stat.rewrites += rewrites;
    log?.end(inst);
    const verifyMid = options.verifyEachPass ?? false;
    if (rewrites > 0 || verifyMid) inst.func.body.flattenAliases();
    if (verifyMid) assertVerified(inst.module, [inst.func], STAGE_OPT, pass.name);
  };
  // m3-capture-shapes: closures that use a capture as an object wait until their creators are optimized.
  const deferred = options.disabled?.has("m3-specialize-access") ? new Set<MirInstance>() : deferredTargets(perModule.flat());
  for (const inst of bottomUp(view, perModule.flat(), funcs)) {
    if (deferred.has(inst)) continue;
    for (const pass of PASSES) apply(pass, inst);
  }
  if (deferred.size) {
    const roots = new Set(summaries.flatMap(m => m.nonCallRefs.map(r => view.canonical(r))));
    for (const inst of perModule.flat()) if (view.decl(inst.defKey)?.entryExport) roots.add(view.canonical(inst.defKey));
    for (const m of view.stdOwnerMembers?.() ?? []) roots.add(m.defKey);
    specializeCaptures({
      view, plan, funcs, budget, roots, log,
      optimize: inst => { for (const pass of PASSES) apply(pass, inst); },
      added: inst => {
        addInstanceEntry(program, entries, inst);
        log?.register(inst);
        assertVerified(inst.module, [inst.func], STAGE_OPT, "m3-capture-shapes");
      },
    }, perModule, deferred);
  }
  for (const pass of LATE_PASSES) {
    if (pass.name === "m3-stack-reuse" && !options.disabled?.has(pass.name)) {
      const refs = new Set(summaries.flatMap(m => m.nonCallRefs.map(r => view.canonical(r)))); // detour-ok: canonicalize M2 non-call references for this solve only
      ctx.escape = solveEscape(view, perModule.flat(), funcs, refs);
    }
    for (const inst of perModule.flat()) apply(pass, inst);
  }
  const oracles = { ...certOraclesOf(view), escape: ctx.escape };
  const verifyMid = options.verifyEachPass ?? false;
  const modules = mods.map((mir1, k) => {
    for (const inst of perModule[k]!) {
      log?.begin(inst, "m4");
      legalizeInstance(view, inst, oracles, verifyMid);
      log?.end(inst);
    }
    return { mir1, instances: perModule[k]! };
  });
  // After M4 all references of the program are explicit (language item calls are inserted by m4-lower-open-poly): modules not entered early drop the tdz.check
  // the front end added only for "may be entered early" (F_TDZ_EARLY)
  const early = modulesEnteredEarly(view, perModule.flat());
  const orders = entryPositions(view);
  for (const inst of perModule.flat()) {
    const own = inst.module.moduleKey;
    if (early.has(own)) continue;
    // An imported variable also requires its module to initialize before this one (true for every entry that runs this module)
    const running = orders.filter((order) => order.has(own));
    const initialized = (def: number, allowOwn: boolean): boolean => {
      const m = splitDefKey(view.canonical(inst.module.def(def)) as DefKey).moduleKey;
      return (allowOwn && m === own) || (running.length > 0 && running.every((order) => (order.get(m) ?? Infinity) < order.get(own)!));
    };
    finishCertifiedInstance(view, inst, initialized, oracles);
  }
  return { modules, stats, applications: counter, tfa: { ...ctx.plan.stats, flowRewrites: ctx.specialize.flow } };
}

/**
 * The seam of the driver's MIR stage (the `lowerMir` parameter of emitDevUnits in driver/pipeline.ts): release HIR -> MIRᵢ. `onResult` receives the statistics.
 */
export function releaseLowering(options: ReleaseOptions = {}, onResult?: (r: ReleaseResult) => void): (view: ProgramView, hirModules: ReadonlyMap<string, ReadableSeg>) => ModuleMirInstances[] {
  return (view, hirModules) => {
    const mods: MirModule[] = [];
    for (const key of view.initOrder) {
      const seg = hirModules.get(key);
      if (seg !== undefined) mods.push(lowerModuleMir1(seg, view));
    }
    const r = runReleasePasses(view, mods, options);
    onResult?.(r);
    return r.modules;
  };
}

/**
 * The release rewrites after the M4 certificate: drop the early-entry TDZ checks, then turn
 * initialized-global dispatch chains into switches. Whenever either changed the body, the verifier and
 * the certificate run again on the final body, the one M5 emits (verify.ts `assertCertified`). Returns
 * whether the body changed.
 */
export function finishCertifiedInstance(view: ProgramView, inst: MirInstance,
  initialized: (def: number, allowOwn: boolean) => boolean, oracles: CertOracles): boolean {
  const body = inst.func.body;
  const dropped = dropEarlyTdzChecks(body, def => initialized(def, true));
  const dispatched = dispatchInitializedCases(view, inst.module, body, def => initialized(def, false));
  if (!dropped && !dispatched) return false;
  assertVerified(inst.module, [inst.func], STAGE_INSTANCE, "release post-M4");
  assertCertified(inst.module, [inst.func], view.types, "release post-M4", oracles, view.certScratch);
  return true;
}

/** Deletes the tdz.checks that exist only because a module may be entered early (F_TDZ_EARLY) where `initialized(def of the global)` is true; returns whether the body changed. */
function dropEarlyTdzChecks(body: MirBody, initialized: (def: number) => boolean): boolean {
  let changed = false;
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      if ((body.flags(i) & F_TDZ_EARLY) === 0 || !initialized(body.a(i))) continue;
      if (body.op(i) === OP_TDZ_CHECK) {
        body.removeInst(i);
        changed = true;
      } else if (body.op(i) === OP_GLOBAL_GET) {
        body.setFlags(i, (body.flags(i) & ~F_TDZ_EARLY) | F_TDZ_STATIC);
        changed = true;
      }
    }
  }
  return changed;
}

/** Evaluation order of each entry: module -> position. */
function entryPositions(view: ProgramView): ReadonlyMap<string, number>[] {
  return view.entryInitOrders.map((order) => new Map(order.map((k, i) => [k, i])));
}

/**
 * Modules that may be called into before they initialize: by the order of some entry, an earlier module A references a later M (code of A may run before M initializes and call into M),
 * or a module that may be entered early references M (its code may run at any time). A reference is any DefKey operand of an instruction (call, object creation, global read / write, function value,
 * field, ...; after M4 language item calls too): getting a function value or instance of another module always goes through one. An import without a reference makes no edge.
 */
export function modulesEnteredEarly(view: ProgramView, insts: readonly MirInstance[]): Set<string> {
  const orders = entryPositions(view);
  const refs = new Map<string, Set<string>>();
  for (const inst of insts) {
    const from = inst.module.moduleKey;
    const set = refs.get(from) ?? new Set<string>();
    refs.set(from, set);
    const body = inst.func.body;
    for (const b of body.blockOrder()) {
      for (const i of body.instsOf(b)) {
        body.forEachDef(i, (d) => {
          const to = splitDefKey(view.canonical(inst.module.def(d)) as DefKey).moduleKey;
          if (to !== from) set.add(to);
        });
      }
    }
  }
  const early = new Set<string>();
  const work: string[] = [];
  for (const [from, tos] of refs) {
    for (const to of tos) {
      if (!early.has(to) && orders.some((order) => (order.get(from) ?? Infinity) < (order.get(to) ?? -1))) { early.add(to); work.push(to); }
    }
  }
  while (work.length > 0) {
    for (const to of refs.get(work.pop()!) ?? []) if (!early.has(to)) { early.add(to); work.push(to); }
  }
  return early;
}
