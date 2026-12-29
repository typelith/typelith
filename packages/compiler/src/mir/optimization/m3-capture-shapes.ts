// Closure bodies specialized for what their creation sites capture.
//
// A closure that the runtime invokes sees its captures only through their declared types, while the `closure.make` that
// created it often captured one literal class or `MirShape` (its creator was inlined at a literal call site). That fact is
// born at the creation site, so the closure *code* is cloned per distinct capture binding and each site is retargeted; the
// environment layout, the closure allocation and every captured allocation stay exactly what they were.
//
//   - Deferred targets: closure targets (own environment, not a coroutine) that use a capture as an object. They skip the
//     main M3 loop and are optimized here, creators first (a creation reachable through a direct call counts), so each body
//     is still optimized once and a nested closure sees the sites its specialized creators made. Targets on a creation
//     cycle (recursion) keep one entry.
//   - A slot's binding (CaptureFlow): one literal class or shape, never nullish, its openness from M2 (fixedKeys follows a
//     capture into the closure's environment reads and a hidden capture field into its class's members); for a literal class
//     allocated in the creator, also what its hidden capture fields hold (one construction-time store that precedes the
//     creation, and no other store of that field in the program); an own environment read of a capture instance uses that
//     instance's binding, which makes nested closures transitive.
//   - 1 ≤ groups ≤ SHAPE_SPEC_CAP (more: no copy, `cap-exceeded`); every group gets `base@capture:<hash>` from the unoptimized
//     body and the original, never bound, serves the rest. Copies beyond the first (or every copy, when the original stays)
//     draw on the shared CloneBudget (SHAPE_SPEC_BUDGET).
//   - A plain function (m3-instantiate's root rule) that creates a deferred closure and that inlining left unreferenced is not
//     emitted, so its creation sites neither count nor keep an original alive; an original no site refers to is dropped too
//     (and restored, optimized, if a later body refers to it after all). A restored body brings creation sites no decision
//     saw; they name the unbound originals (restored in turn), so the set of sites a binding was decided on need not be
//     complete.

import type { MirBody, MirFunc } from "../ir/body.ts";
import { FK_NORMAL, POS_A } from "../ir/body.ts";
import { DECL_FUNC, DECL_FLAG_STATIC } from "../../hir/tree/segment.ts";
import { compareLex, keyPart } from "../../hir/ids.ts";
import { CheckedNameHashes } from "../../hir/shared/hash.ts";
import { computeCfg, dominates, type CfgInfo } from "../analysis/derived.ts";
import type { FateLog } from "../analysis/escape-report.ts";
import { FlowGraph } from "../facts/m2-extract-summary.ts";
import type { CaptureBinding, CaptureFlow, ClosedWorldPlan } from "../facts/m2-solve-tfa.ts";
import { liveSize } from "./m3-inline.ts";
import { type CloneBudget, type MirInstance, property, REPKEY_DEFAULT_OPEN, SHAPE_SPEC_CAP, SHAPE_SPEC_MIN_SAVINGS, shapeOrClassKey, trial } from "./m3-instantiate.ts";
import { captureFlowOf } from "./m3-specialize-access.ts";
import {
  OP_CALL, OP_CLASS_NEW, OP_CLOSURE_MAKE, OP_ENV_GET, OP_ENV_SET, OP_FIELD_GET, OP_FIELD_SET,
  OP_PROP_GET, OP_PROP_HAS, OP_PROP_SET, OP_SEND, VK_INST,
} from "../ir/ops.ts";
import type { ProgramView } from "../ir/program-view.ts";
import { classDefOf } from "../ir/type-class.ts";

/** m3-inline-small re-specializes a capture instance's inlined getter bodies this many extra rounds (hidden field chains). */
export const CAPTURE_ROUNDS = 4;
/** How many hidden capture fields deep a binding records (a getter object holding a getter object holding the props). */
const FIELD_DEPTH = 3;

export interface CaptureContext {
  readonly view: ProgramView;
  readonly plan: ClosedWorldPlan;
  /** All instances by canonical DefKey (updated: copies added, dropped ones removed). */
  readonly funcs: Map<string, MirInstance>;
  readonly budget: CloneBudget;
  /** Canonical DefKeys referenced other than by a call (M2's nonCallRefs) or exported to the entry. */
  readonly roots: ReadonlySet<string>;
  /** Run the M3 optimization passes on one instance. */
  readonly optimize: (inst: MirInstance) => void;
  /** A new copy: its declaration entry and fate registration. */
  readonly added: (inst: MirInstance) => void;
  readonly log?: FateLog | undefined;
}

interface Site { readonly maker: MirInstance; readonly make: number }

/** The value a capture is, through value conversions. */
const strip = (body: MirBody, v: number): number => body.stripWiden(v, () => true, true);

/**
 * Environment slots the body uses as an object (a receiver, a call argument the inliner may open, a capture or a stored
 * value of a nested object): only those slots split the creation sites. Empty for a body that is not a deferred target.
 */
function objectSlots(inst: MirInstance): Set<number> {
  const { body, env, coroStep, kind } = inst.func;
  const out = new Set<number>();
  if (env < 0 || coroStep === true || kind !== FK_NORMAL) return out;
  const slots = new Map<number, number>();
  const e = body.resolve(env);
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    if (body.op(i) === OP_ENV_GET && body.resolve(body.a(i)) === e) slots.set(body.result(i), body.b(i));
  }
  if (!slots.size) return out;
  const slotOf = (v: number): number | undefined => slots.get(strip(body, v));
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    const op = body.op(i);
    let used: number[] = [];
    if (op === OP_PROP_GET || op === OP_PROP_HAS || op === OP_SEND || op === OP_FIELD_GET) used = [body.a(i)];
    else if (op === OP_PROP_SET) used = [body.a(i), body.fixOperand(i, 1)];
    else if (op === OP_FIELD_SET) used = [body.fixOperand(i, 2)];
    else if (op === OP_CALL || op === OP_CLOSURE_MAKE) used = body.listOperands(i);
    for (const v of used) {
      const k = slotOf(v);
      if (k !== undefined) out.add(k);
    }
  }
  return out;
}

function makeTarget(view: ProgramView, inst: MirInstance, i: number): string {
  return view.canonical(inst.module.def(inst.func.body.a(i)));
}

function forEachDef(view: ProgramView, inst: MirInstance, f: (def: string, i: number, pos: number) => void): void {
  const body = inst.func.body;
  for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
    body.forEachDef(i, (ref, pos) => f(view.canonical(inst.module.def(ref)), i, pos));
  }
}

/** A slot is absent, or one object followed by its hidden fields in name order. */
function flowKey(f: CaptureFlow | undefined): string {
  if (f === undefined) return "-";
  const id = shapeOrClassKey(f.objects[0]!);
  const fields = [...(f.fields ?? [])].sort(([a], [b]) => compareLex(a, b));
  const nested = fields.map(([name, g]) => keyPart(name) + flowKey(g)).join("");
  return keyPart((f.open ? "o" : "c") + keyPart(id) + nested);
}

/** (class, hidden field) pairs some instruction writes other than on a fresh allocation of that class in the same body. */
function rewrittenFields(view: ProgramView, insts: Iterable<MirInstance>): Set<string> {
  const out = new Set<string>();
  for (const inst of insts) {
    const body = inst.func.body;
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      const op = body.op(i);
      if (op !== OP_FIELD_SET && op !== OP_PROP_SET) continue;
      const r = strip(body, body.a(i));
      const d = body.valueKind(r) === VK_INST ? body.valueDef(r) : -1;
      const fresh = d >= 0 && body.op(d) === OP_CLASS_NEW ? view.canonical(inst.module.def(body.a(d))) : undefined;
      const owner = op === OP_FIELD_SET ? body.fixOperand(i, 0) : -1;
      const named = owner >= 0 ? inst.module.def(owner) : classDefOf(view.types, body.valueType(body.resolve(body.a(i))));
      const cls = named !== undefined ? view.canonical(named) : fresh;
      // A structural write (no class) never reaches a hidden field: hidden fields have no name-keyed access.
      if (cls === undefined) continue;
      if (fresh !== cls) out.add(cls + "\u0000" + inst.module.string(body.fixOperand(i, op === OP_FIELD_SET ? 1 : 0)));
    }
  }
  return out;
}

/** One creator body's facts, computed once: env.set patches and stores on each value. */
interface BodyFacts {
  readonly graph: FlowGraph;
  cfg?: CfgInfo;
  /** env.set of a made closure: the slots it patches. */
  readonly patched: Map<number, Set<number>>;
  /** field.set / prop.set by receiver value (stripped), with the field name. */
  readonly stores: Map<number, { name: string; at: number }[]>;
}

class Bindings {
  private readonly facts = new Map<MirBody, BodyFacts>();
  private readonly ctx: CaptureContext;
  private readonly rewritten: ReadonlySet<string>;

  constructor(ctx: CaptureContext, rewritten: ReadonlySet<string>) {
    this.ctx = ctx;
    this.rewritten = rewritten;
  }

  private factsOf(maker: MirInstance): BodyFacts {
    const body = maker.func.body;
    let f = this.facts.get(body);
    if (f) return f;
    f = { graph: new FlowGraph(maker.module, body, maker.func.params, this.ctx.view.types), patched: new Map(), stores: new Map() };
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      const op = body.op(i);
      if (op === OP_ENV_SET) {
        const c = strip(body, body.a(i));
        const set = f.patched.get(c) ?? new Set<number>();
        set.add(body.b(i));
        f.patched.set(c, set);
      } else if (op === OP_FIELD_SET || op === OP_PROP_SET) {
        const r = strip(body, body.a(i));
        const list = f.stores.get(r) ?? [];
        list.push({ name: maker.module.string(body.fixOperand(i, op === OP_FIELD_SET ? 1 : 0)), at: i });
        f.stores.set(r, list);
      }
    }
    this.facts.set(body, f);
    return f;
  }

  /** The bindings of one creation site, slots outside `used` left out; undefined when none is known. */
  site(site: Site, used: ReadonlySet<number>): (CaptureFlow | undefined)[] | undefined {
    const body = site.maker.func.body;
    const caps = body.listOperands(site.make);
    // A slot patched after birth (a recursive closure's own slot) holds something else than what was captured.
    const patched = this.factsOf(site.maker).patched.get(body.result(site.make));
    const slots = caps.map((v, k) => (used.has(k) && !patched?.has(k) ? this.flow(site.maker, v, site.make, 0) : undefined));
    return slots.some(s => s !== undefined) ? slots : undefined;
  }

  private flow(maker: MirInstance, v: number, at: number, depth: number): CaptureFlow | undefined {
    const { view, plan } = this.ctx;
    const bound = captureFlowOf(view, maker, v);
    if (bound !== undefined) return bound;
    const body = maker.func.body;
    const flow = plan.flowClasses(maker.captures?.base ?? maker.defKey, this.factsOf(maker).graph.termOf(v), maker.shape);
    if (!flow || flow.nullish || flow.objects.length !== 1) return undefined;
    const obj = flow.objects[0]!;
    const cls = typeof obj === "string" ? view.classInfo(obj) : undefined;
    if (typeof obj === "string" && !cls?.literalKeys) return undefined;
    if (!cls || depth >= FIELD_DEPTH) return flow;
    const alloc = strip(body, v);
    const d = body.valueKind(alloc) === VK_INST ? body.valueDef(alloc) : -1;
    if (d < 0 || body.op(d) !== OP_CLASS_NEW || view.canonical(maker.module.def(body.a(d))) !== cls.defKey) return flow;
    const fields = new Map<string, CaptureFlow>();
    for (const f of cls.fields) {
      if (!f.hidden || f.inherited !== undefined || this.rewritten.has(cls.defKey + "\u0000" + f.name)) continue;
      const stored = this.initialStore(maker, alloc, f.name, at);
      const inner = stored === undefined ? undefined : this.flow(maker, stored, at, depth + 1);
      if (inner !== undefined) fields.set(f.name, inner);
    }
    return fields.size ? { ...flow, fields } : flow;
  }

  /** The value of the one store of hidden field `name` on `alloc`, when it precedes instruction `at`. */
  private initialStore(maker: MirInstance, alloc: number, name: string, at: number): number | undefined {
    const body = maker.func.body;
    const facts = this.factsOf(maker);
    const writes = (facts.stores.get(alloc) ?? []).filter(s => s.name === name);
    if (writes.length !== 1) return undefined;
    const found = writes[0]!.at;
    const from = body.instBlock(found);
    const to = body.instBlock(at);
    if (from === to) {
      const order = body.instsOf(from);
      if (order.indexOf(found) > order.indexOf(at)) return undefined;
    } else {
      facts.cfg ??= computeCfg(body);
      if (!dominates(facts.cfg, from, to)) return undefined;
    }
    return body.fixOperand(found, body.op(found) === OP_FIELD_SET ? 2 : 1);
  }
}

/** The deferred targets: closures that use a capture as an object. */
export function deferredTargets(insts: readonly MirInstance[]): Set<MirInstance> {
  return new Set(insts.filter(inst => objectSlots(inst).size > 0));
}

/**
 * Optimize the deferred targets, creators first, each as an original and / or capture copies. `perModule` is rewritten in
 * place (copies follow their original; dropped functions leave).
 */
export function specializeCaptures(ctx: CaptureContext, perModule: MirInstance[][], deferred: ReadonlySet<MirInstance>): void {
  const { view, funcs } = ctx;
  const all = (): MirInstance[] => perModule.flat();
  const deferredKeys = new Set([...deferred].map(i => view.canonical(i.defKey)));
  const dropped = new Map<string, MirInstance>();
  dropDeadMakers(ctx, perModule, deferredKeys, dropped);

  // Creation sites in bodies that are final; deferred bodies contribute theirs once optimized.
  const sites = new Map<string, Site[]>();
  const rooted = new Set<string>();
  const index = (inst: MirInstance): void => {
    forEachDef(view, inst, (def, i, pos) => {
      if (!deferredKeys.has(def)) return;
      if (inst.func.body.op(i) === OP_CLOSURE_MAKE && pos === POS_A) {
        const list = sites.get(def) ?? [];
        list.push({ maker: inst, make: i });
        sites.set(def, list);
      } else rooted.add(def);
    });
  };
  for (const inst of all()) if (!deferred.has(inst) && dropped.get(view.canonical(inst.defKey)) !== inst) index(inst);

  const bindings = new Bindings(ctx, rewrittenFields(view, all()));
  const hashes = new CheckedNameHashes("capture instance");
  const replaced = new Map<MirInstance, MirInstance[]>();
  const { order, cyclic } = creationOrder(ctx, [...deferred]);
  for (const target of order) {
    const key = view.canonical(target.defKey);
    const list = sites.get(key) ?? [];
    const groups = new Map<string, { slots: (CaptureFlow | undefined)[]; sites: Site[] }>();
    let residual = 0;
    if (!cyclic.has(target)) {
      const used = objectSlots(target);
      for (const site of list) {
        const slots = bindings.site(site, used);
        if (slots === undefined) {
          residual++;
          continue;
        }
        const id = slots.map(flowKey).join("");
        const group = groups.get(id) ?? { slots, sites: [] };
        group.sites.push(site);
        groups.set(id, group);
      }
    } else residual = list.length;
    if (groups.size > SHAPE_SPEC_CAP) {
      for (const group of groups.values()) for (const site of group.sites) {
        const body = site.maker.func.body;
        body.listOperands(site.make).forEach((v, k) => {
          if (group.slots[k] !== undefined) ctx.log?.captureCap(site.maker, strip(body, v), SHAPE_SPEC_CAP, groups.size);
        });
      }
      residual += list.length - residual;
      groups.clear();
    }
    // An extra copy must remove at least one dynamic key access the shared body keeps (m3-instantiate's trial: the same
    // access rewrite and static-field lowering on scratch SSA); an unprofitable group stays on the original.
    if (groups.size > 1 || residual > 0 || rooted.has(key)) {
      const count = (body: MirBody): number => body.blockOrder().reduce((n, b) => n + body.instsOf(b).filter(i => property(body.op(i))).length, 0);
      const shared = count(trial(ctx.view, ctx.plan, target));
      for (const [id, group] of groups) {
        if (shared - count(trial(ctx.view, ctx.plan, { ...target, captures: { base: key, slots: group.slots } })) >= SHAPE_SPEC_MIN_SAVINGS) continue;
        residual += group.sites.length;
        groups.delete(id);
      }
    }
    const keep = residual > 0 || rooted.has(key);
    const size = liveSize(target.func.body);
    if (groups.size && !ctx.budget.take(size * (groups.size - (keep ? 0 : 1)))) groups.clear();
    if (!groups.size) {
      if (list.length || rooted.has(key)) finish(target);
      else dropped.set(key, target);
      continue;
    }
    // A bound body always has its own DefKey, never the original's: a creation site can still appear after this decision (a
    // dropped maker or original that a later body refers to comes back below, with the sites it makes), and such a site
    // names the original, which therefore stays the unbound body (dropped while nothing refers to it).
    const copies: MirInstance[] = [];
    for (const id of [...groups.keys()].sort()) {
      const group = groups.get(id)!;
      // The DefKey names the copy; its entries keep the default RepKey (a closure.make reaches the `default` closure thunk).
      const defKey = key + "@capture:" + hashes.hash(key + "\u0000" + id);
      const repKey = REPKEY_DEFAULT_OPEN;
      const func: MirFunc = {
        ...target.func,
        body: target.func.body.clone(),
        params: target.func.params.slice(),
        localSlots: target.func.localSlots.slice(),
        defIdx: target.module.internDef(defKey),
      };
      const binding: CaptureBinding = { base: key, slots: group.slots };
      const copy: MirInstance = { module: target.module, func, defKey, repKey, captures: binding };
      for (const { maker, make } of group.sites) maker.func.body.setA(make, maker.module.internDef(defKey));
      funcs.set(view.canonical(defKey), copy);
      ctx.added(copy);
      copies.push(copy);
    }
    replaced.set(target, keep ? [target, ...copies] : copies);
    if (keep) finish(target);
    else dropped.set(key, target);
    for (const copy of copies) finish(copy);
  }

  function finish(inst: MirInstance): void {
    ctx.optimize(inst);
    index(inst);
  }

  // Dropped originals a body still refers to come back (an order the creation graph did not foresee).
  for (let changed = true; changed;) {
    changed = false;
    const refs = new Set<string>();
    for (const list of perModule) for (const inst of list) for (const out of replaced.get(inst) ?? [inst]) {
      if (out !== inst || !dropped.has(view.canonical(inst.defKey))) forEachDef(view, out, def => refs.add(def));
    }
    for (const [key, inst] of dropped) {
      if (!refs.has(key)) continue;
      dropped.delete(key);
      if (deferred.has(inst)) {
        const kept = replaced.get(inst);
        replaced.set(inst, kept ? [inst, ...kept.filter(i => i !== inst)] : [inst]);
        finish(inst);
      }
      changed = true;
    }
  }
  for (const [key, inst] of dropped) {
    if (funcs.get(key) === inst) funcs.delete(key);
    if (!replaced.has(inst)) replaced.set(inst, []);
    ctx.log?.unregister(inst);
  }
  for (const list of perModule) {
    const next = list.flatMap(inst => replaced.get(inst) ?? [inst]);
    list.length = 0;
    list.push(...next);
  }
}

/** Unreferenced plain functions that create deferred closures (inlined everywhere): dropped before sites are collected. */
function dropDeadMakers(ctx: CaptureContext, perModule: MirInstance[][], deferredKeys: ReadonlySet<string>, dropped: Map<string, MirInstance>): void {
  const { view } = ctx;
  const lang = view.langDefs();
  const droppable = new Set<MirInstance>();
  for (const inst of perModule.flat()) {
    const key = view.canonical(inst.defKey);
    const decl = view.decl(inst.defKey);
    const fn = inst.func;
    if (deferredKeys.has(key)) {
      droppable.add(inst);
      continue;
    }
    if (!decl || decl.kind !== DECL_FUNC || (decl.flags & DECL_FLAG_STATIC) || decl.entryExport || lang.has(key) || ctx.roots.has(key)) continue;
    if (fn.kind !== FK_NORMAL || fn.hasSelf || fn.env >= 0 || fn.coroStep === true) continue;
    let makes = false;
    forEachDef(view, inst, (def, i, pos) => {
      if (pos === POS_A && deferredKeys.has(def) && fn.body.op(i) === OP_CLOSURE_MAKE) makes = true;
    });
    if (makes) droppable.add(inst);
  }
  if (!droppable.size) return;
  const byKey = new Map(perModule.flat().map(i => [view.canonical(i.defKey), i]));
  const live = new Set<MirInstance>();
  const work = perModule.flat().filter(i => !droppable.has(i));
  while (work.length) {
    const inst = work.pop()!;
    if (live.has(inst)) continue;
    live.add(inst);
    // A deferred body is still unoptimized: what it calls now it may inline. A maker it still calls afterwards comes back.
    if (deferredKeys.has(view.canonical(inst.defKey))) continue;
    forEachDef(view, inst, def => {
      const target = byKey.get(def);
      if (target && !live.has(target)) work.push(target);
    });
  }
  // They stay in the lists (and callable by the inliner) until the end, unless a body refers to them again.
  for (const inst of droppable) if (!live.has(inst) && !deferredKeys.has(view.canonical(inst.defKey))) dropped.set(view.canonical(inst.defKey), inst);
}

/**
 * Creators first: U before T when T is created in U's body or in a body U's direct calls may inline (transitively, through the
 * already optimized callees). Targets on a cycle come last and are not specialized.
 */
function creationOrder(ctx: CaptureContext, targets: readonly MirInstance[]): { order: MirInstance[]; cyclic: Set<MirInstance> } {
  const { view, funcs } = ctx;
  const keys = new Map(targets.map(t => [view.canonical(t.defKey), t]));
  const reach = new Map<MirInstance, Set<string>>();
  const reachOf = (inst: MirInstance, stack: Set<MirInstance>): Set<string> => {
    const known = reach.get(inst);
    if (known) return known;
    const out = new Set<string>();
    if (stack.has(inst)) return out;
    stack.add(inst);
    const body = inst.func.body;
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      const op = body.op(i);
      if (op === OP_CLOSURE_MAKE) {
        const t = makeTarget(view, inst, i);
        if (keys.has(t)) out.add(t);
      } else if (op === OP_CALL) {
        const callee = funcs.get(makeTarget(view, inst, i));
        if (callee && !keys.has(view.canonical(callee.defKey))) for (const t of reachOf(callee, stack)) out.add(t);
      }
    }
    stack.delete(inst);
    reach.set(inst, out);
    return out;
  };
  const indegree = new Map<MirInstance, number>(targets.map(t => [t, 0]));
  const edges = new Map<MirInstance, MirInstance[]>();
  for (const t of targets) {
    const out = [...reachOf(t, new Set())].map(k => keys.get(k)!);
    edges.set(t, out);
    for (const u of out) indegree.set(u, indegree.get(u)! + 1);
  }
  const order: MirInstance[] = [];
  const ready = targets.filter(t => indegree.get(t) === 0);
  while (ready.length) {
    const t = ready.shift()!;
    order.push(t);
    for (const u of edges.get(t)!) {
      const n = indegree.get(u)! - 1;
      indegree.set(u, n);
      if (n === 0) ready.push(u);
    }
  }
  const cyclic = new Set(targets.filter(t => indegree.get(t)! > 0));
  for (const t of targets) if (cyclic.has(t)) order.push(t);
  return { order, cyclic };
}
