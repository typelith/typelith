// Pass 4 `m2-solve-tfa` (release only): closed-world receiver type sets and unique member implementations. Three kinds of results:
//
// 1. Class hierarchy bound (CHA): for a value whose source the analysis cannot see, the arriving types are the upper bound of the declared
//    type (all concrete subtypes). The runtime class of a receiver of static class C is in the subtree of C (a type lie throws TypeError at
//    an adapter entry or a checked unbox and never gets here). If the member resolves to one implementation on that set, it can be called
//    directly (`uniqueImpl`).
// 2. Type flow: `m2-extract-summary` gives the source terms of each function's return value and of each direct-call argument (class / shape
//    allocation, parameter, direct-call result, TOP); here the least fixpoint is solved over the whole program:
//      - return fact ret(F) = union of the sources of the returns of F (flows to direct `call @F`; a callee without a visible body is TOP);
//      - parameter fact param(F, k) = union of the k-th argument of every `call @F`, only for "closed" functions: function declarations
//        (DECL_FUNC, not a static method, not an entry export; FK_NORMAL, no self, no environment, no coroutine step) without rest
//        parameters, never referenced other than by direct calls (function values, export as value, ... are in ModuleSummary.nonCallRefs),
//        and not a std language item (M4 / M5 insert calls to those, whose arguments M2 cannot see). Other parameters are TOP.
//    The lattice is a finite set of concrete classes and ordered shapes (with `open` and `nullish` flags) or TOP; a set over FLOW_SET_CAP
//    entries folds to TOP. It starts empty and only grows, so the iteration terminates. `open` marks an allocation whose key set may change.
//    "Exactly class C" comes only from `class.new C`: runtime clones and native class instances do not come from it, but they also never
//    flow along a tracked edge (fields, arrays, globals and dispatch results are TOP), so this is sound without an RTA set of instantiated classes.
//    `uniqueImplOn(set, …)` finds the unique implementation from each class's own resolution; `flowClasses(F, term)` evaluates a term under
//    the parameter facts of F (used by M3).
//
// 3. Integer ranges of hidden fields (`fieldIntRange`): `#x` (FieldView.hidden) is written only by `field.set` in its own class (no name,
//    reflective or dynamic-key write path). When stored in a Float64 slot (object-layout.ts fieldStorageRep; not read before the
//    constructor writes it), it can only hold the union of the ranges stored by all `field.set` writes in the program (plus the initial 0);
//    one unprovable write gives nothing. Visible fields are not handled: name writes (prop.set on a structural type) and runtime dynamic-key
//    writes (Object.assign, `o[k] = v`, Reflect.set) reach them, which needs object flow and escape facts first.
//
// Not done: flow through fields / array elements / closure targets, knownStorage, IPSCCP, instance planning by RepKey, narrowing method self.

import type { KeyUse } from "../analysis/shape-uses.ts";
import { FK_CTOR, FK_NORMAL } from "../ir/body.ts";
import { DECL_FUNC, DECL_FLAG_STATIC } from "../../hir/tree/segment.ts";
import type { Allocation, FlowTerm, FuncSummary, ModuleSummary } from "./m2-extract-summary.ts";
import { fieldNamed, findAccessor, type ClassView, type FieldView, type ProgramView } from "../ir/program-view.ts";
import { fieldStorageRep } from "../ir/object-layout.ts";
import { REP_F64 } from "../ir/ops.ts";
import type { IntRange } from "../optimization/opt-rules.gen.ts";
import { funcSigOf } from "../ir/type-class.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

export type MemberKind = "method" | "getter" | "setter";

/** A set with more concrete classes than this folds to TOP (with that many classes a unique implementation is mostly not found anyway). */
export const FLOW_SET_CAP = 16;

/** Statistics of the type-flow results (for the release report). */
export interface TfaStats {
  /** Number of closed functions (parameters can be narrowed). */
  readonly closedFuncs: number;
  /** Number of parameters narrowed to a finite class set (non-empty, not TOP). */
  readonly narrowedParams: number;
  /** Number of return values narrowed to a finite class set. */
  readonly narrowedReturns: number;
  /** Rounds of the fixpoint iteration. */
  readonly rounds: number;
}

/** Read-only results of M2; M3 reads whole-program facts only through this. */
export interface ClosedWorldPlan {
  summary(defKey: string): FuncSummary | undefined;
  /** Unique implementation (canonical DefKey) of instance member `name` on a receiver of static class `cls`; undefined if not unique or not that kind of member. */
  uniqueImpl(cls: string, kind: MemberKind, name: string): string | undefined;
  /** Unique implementation of `name` on a receiver whose runtime class is exactly in `classes` (canonical DefKeys); undefined if the set is empty, a class does not resolve, or it is not unique. */
  uniqueImplOn(classes: readonly string[], kind: MemberKind, name: string): string | undefined;
  /** The concrete classes (canonical DefKey) and ordered shapes (module-local string numbers resolved) of a term; undefined for TOP. */
  flowClasses(fn: string, term: FlowTerm, binding?: ShapeBinding): ReceiverSet | undefined;
  /** The integers that the hidden Float64 field named by a `field.get`/`field.set` (class DefKey, name) always holds; undefined if not provable. */
  fieldIntRange(cls: string, name: string): IntRange | undefined;
  readonly stats: TfaStats;
}

export type ShapeOrClass = string | readonly string[];

export interface ShapeBinding {
  readonly base: string;
  readonly param: number;
  readonly flow: ReceiverSet;
}

export interface ReceiverSet {
  readonly objects: readonly ShapeOrClass[];
  readonly open: boolean;
  readonly nullish: boolean;
}

/** What one environment slot of a capture instance holds at every one of its creation sites (one object, never nullish). */
export interface CaptureFlow extends ReceiverSet {
  /** A literal class's hidden capture fields (written once at construction): what each holds. */
  readonly fields?: ReadonlyMap<string, CaptureFlow>;
}

/** A closure body cloned for its creation sites' captures (m3-capture-shapes.ts): `base` is the canonical closure target. */
export interface CaptureBinding {
  readonly base: string;
  readonly slots: readonly (CaptureFlow | undefined)[];
}

type ObjectSet = ReceiverSet | "top";
const EMPTY: ReceiverSet = { objects: [], open: false, nullish: false };
const NULLISH: ReceiverSet = { ...EMPTY, nullish: true };

function sameObject(a: ShapeOrClass, b: ShapeOrClass): boolean {
  return a === b || (typeof a !== "string" && typeof b !== "string" &&
    a.length === b.length && a.every((name, i) => name === b[i]));
}

// Return the old fact by identity when nothing grew; avoid array allocations on no-op and empty-left joins.
function join(a: ObjectSet, b: ObjectSet): ObjectSet {
  if (a === b) return a;
  if (a === "top" || b === "top") return "top";
  if (b.objects.length === 0) {
    if ((!b.open || a.open) && (!b.nullish || a.nullish)) return a;
    if (a.objects.length === 0 && !a.open && !b.open) return NULLISH;
    return { objects: a.objects, open: a.open || b.open, nullish: a.nullish || b.nullish };
  }
  if (a.objects.length === 0 && (!a.open || b.open) && (!a.nullish || b.nullish)) return b;
  let added: ShapeOrClass[] | undefined;
  for (let i = 0; i < b.objects.length; i++) {
    const obj = b.objects[i]!;
    let exists = false;
    for (let j = 0; j < a.objects.length; j++) {
      if (sameObject(obj, a.objects[j]!)) { exists = true; break; }
    }
    if (!exists && added !== undefined) {
      for (let j = 0; j < added.length; j++) {
        if (sameObject(obj, added[j]!)) { exists = true; break; }
      }
    }
    if (!exists) {
      if (a.objects.length + (added?.length ?? 0) + 1 > FLOW_SET_CAP) return "top";
      if (added === undefined) added = [obj];
      else added.push(obj);
    }
  }
  if (added === undefined && (!b.open || a.open) && (!b.nullish || a.nullish)) return a;
  return {
    objects: added === undefined ? a.objects : [...a.objects, ...added],
    open: a.open || b.open,
    nullish: a.nullish || b.nullish,
  };
}

export function isSubclassOf(view: ProgramView, sub: string, sup: string): boolean {
  const target = view.canonical(sup);
  for (let c: string | undefined = view.canonical(sub); c !== undefined; c = view.classInfo(c)?.superDef) {
    if (view.canonical(c) === target) return true;
  }
  return false;
}

/** `instanceBase`: the canonical function an M3 instance key (a shape or capture copy, release-pipeline) copies, so that the
 * allocation facts follow a call or capture into a copy as into its base. */
export function solveTfa(view: ProgramView, summaries: readonly ModuleSummary[] = [], instanceBase?: (key: string) => string | undefined): ClosedWorldPlan {
  const children = new Map<string, string[]>();
  const classes = view.allClasses();
  for (const c of classes) {
    if (c.superDef === undefined) continue;
    const sup = view.canonical(c.superDef);
    const list = children.get(sup) ?? [];
    list.push(c.defKey);
    children.set(sup, list);
  }
  const subtree = (cls: string): ClassView[] => {
    const out: ClassView[] = [];
    const work = [view.canonical(cls)];
    const seen = new Set<string>();
    while (work.length > 0) {
      const k = work.pop()!;
      if (seen.has(k)) continue;
      seen.add(k);
      const info = view.classInfo(k);
      if (info === undefined) return [];
      out.push(info);
      pushAll(work, children.get(view.canonical(info.defKey)) ?? []);
    }
    return out;
  };
  /** How class c itself (not its subclasses) resolves a member: the canonical DefKey; "abstract" = an abstract member (the class cannot be instantiated); undefined = not a directly callable member of this kind. */
  const implOf = (c: ClassView, kind: MemberKind, name: string): string | "abstract" | undefined => {
    // A field of the same name (closure field, data property of a literal class) is read by the dispatch table and then called: not a unique implementation
    if (c.fields.some((f) => f.name === name)) return undefined;
    const getter = findAccessor(c, "getter", name);
    const setter = findAccessor(c, "setter", name);
    const method = c.methods.find((m) => m.name === name && !m.isStatic);
    if (kind === "method") {
      if (getter !== undefined || setter !== undefined) return undefined;
      if (method === undefined || method.isPrivate) return undefined;
      // A class resolving to an abstract method is abstract and never instantiated (program-view.ts MethodView.isAbstract)
      return method.isAbstract ? "abstract" : view.canonical(method.defKey);
    }
    if (method !== undefined) return undefined;
    const acc = kind === "getter" ? getter : setter;
    // Abstract accessors are left out of the class table: a class missing the implementation may be abstract or may read undefined; neither allows a direct call
    return acc === undefined ? undefined : view.canonical(acc.defKey);
  };
  const resolve = (cls: string, kind: MemberKind, name: string): string | undefined => {
    const classes = subtree(cls);
    if (classes.length === 0) return undefined;
    const impls = new Set<string>();
    for (const c of classes) {
      const impl = implOf(c, kind, name);
      if (impl === undefined) return undefined;
      if (impl !== "abstract") impls.add(impl);
    }
    return impls.size === 1 ? [...impls][0] : undefined;
  };
  const memo = new Map<string, string | undefined>();

  const flow = solveFlow(view, summaries, instanceBase);
  const fieldRanges = solveFieldRanges(view, summaries, classes);
  return {
    summary: key => flow.funcs.get(view.canonical(key)),
    uniqueImpl(cls: string, kind: MemberKind, name: string): string | undefined {
      const key = `${view.canonical(cls)}\u0000${kind}\u0000${name}`;
      if (!memo.has(key)) memo.set(key, resolve(cls, kind, name));
      return memo.get(key);
    },
    uniqueImplOn(classes: readonly string[], kind: MemberKind, name: string): string | undefined {
      let found: string | undefined;
      for (const cls of classes) {
        const info = view.classInfo(cls);
        // The class of `class.new` is exactly itself: resolving to an abstract member (abstract classes are not new'ed) or not being in the class table rewrites nothing
        const impl = info === undefined ? undefined : implOf(info, kind, name);
        if (impl === undefined || impl === "abstract" || (found !== undefined && impl !== found)) return undefined;
        found = impl;
      }
      return found;
    },
    flowClasses(fn: string, term: FlowTerm, binding?: ShapeBinding): ReceiverSet | undefined {
      const s = flow.evalTerm(binding?.base ?? view.canonical(fn), term, binding);
      return s === "top" ? undefined : s;
    },
    fieldIntRange(cls: string, name: string): IntRange | undefined {
      const key = hiddenF64Field(view, cls, name);
      return key === undefined ? undefined : fieldRanges.get(key) ?? undefined;
    },
    stats: flow.stats,
  };
}

/** When (class, name) resolves through fieldNamed (the same resolution as the emitter and narrowFieldOracle) to a hidden Float64 slot, its key (canonical owner, name). */
function hiddenF64Field(view: ProgramView, cls: string, name: string): string | undefined {
  const info = view.classInfo(view.canonical(cls));
  return hiddenF64Key(view, info === undefined ? undefined : fieldNamed(info, name));
}

function hiddenF64Key(view: ProgramView, f: FieldView | undefined): string | undefined {
  if (f === undefined || !f.hidden || fieldStorageRep(view, f) !== REP_F64) return undefined;
  return `${view.canonical(f.ownerDef)}\u0000${f.name}`;
}

/**
 * Hidden Float64 field -> union of the ranges of all writes (including the initial 0); null = some write is not provably an integer. A
 * prop.set on a non-class receiver counts as a write to every hidden Float64 field of that name (conservative).
 */
function solveFieldRanges(view: ProgramView, summaries: readonly ModuleSummary[], classes: readonly ClassView[]): ReadonlyMap<string, IntRange | null> {
  // An unknown receiver can reach every hidden Float64 slot with that name.
  // Index the declaring class only, preserving fieldNamed's shadowing rules.
  const named = new Map<string, string[]>();
  for (const c of classes) {
    for (const field of c.fields) {
      if (field.ownerDef !== c.defKey) continue;
      const key = hiddenF64Key(view, field);
      if (key === undefined) continue;
      const keys = named.get(field.name);
      if (keys === undefined) named.set(field.name, [key]);
      else keys.push(key);
    }
  }
  const out = new Map<string, IntRange | null>();
  const record = (key: string, range: IntRange | undefined): void => {
    const prev = out.get(key);
    if (prev === null) return;
    out.set(key, range === undefined ? null : { lo: Math.min(prev?.lo ?? 0, range.lo), hi: Math.max(prev?.hi ?? 0, range.hi) });
  };
  for (const m of summaries) {
    for (const f of m.funcs) {
      for (const w of f.fieldWrites) {
        if (w.cls === undefined) {
          for (const key of named.get(w.name) ?? []) record(key, w.range);
          continue;
        }
        const key = hiddenF64Field(view, w.cls, w.name);
        if (key !== undefined) record(key, w.range);
      }
    }
  }
  return out;
}

interface FlowSolution {
  readonly funcs: ReadonlyMap<string, FuncSummary>;
  evalTerm(fn: string, term: FlowTerm, binding?: ShapeBinding): ObjectSet;
  readonly stats: TfaStats;
}

function solveFlow(view: ProgramView, summaries: readonly ModuleSummary[], instanceBase?: (key: string) => string | undefined): FlowSolution {
  const baseKey = (key: string): string => {
    const c = view.canonical(key);
    return instanceBase?.(c) ?? c;
  };
  const funcs = new Map<string, FuncSummary>();
  const refd = new Set<string>();
  for (const m of summaries) {
    for (const f of m.funcs) funcs.set(view.canonical(f.defKey), f);
    for (const r of m.nonCallRefs) refd.add(view.canonical(r));
  }
  const lang = view.langDefs();
  const shadowReadDef = view.langItem("shadowRead");
  const shadowReadKey = shadowReadDef === undefined ? undefined : view.canonical(shadowReadDef);
  const shadowedDef = view.langItem("shadowed");
  const shadowedKey = shadowedDef === undefined ? undefined : view.canonical(shadowedDef);
  const closed = new Set<string>();
  for (const [def, f] of funcs) {
    // Static methods are FK_NORMAL too, but can be dispatched by name through the class object (`const K = C; K.m(x)`) with no DefKey reference in MIR: only function declarations count
    const decl = view.decl(def);
    if (decl === undefined || decl.kind !== DECL_FUNC || decl.entryExport || (decl.flags & DECL_FLAG_STATIC) !== 0) continue;
    if (f.kind !== FK_NORMAL || f.opaqueParams || refd.has(def) || lang.has(def)) continue;
    const sig = funcSigOf(view.types, decl.type);
    if (sig === undefined || sig.params.some(p => p.rest) || sig.params.length !== f.paramCount) continue;
    closed.add(def);
  }
  // A returned alias remains closed only if every caller is visible and
  // every use of its result also preserves the keys.
  const callers = new Map<string, { fn: string; uses: readonly KeyUse[] }[]>(); // detour-ok: reverse call edges local to solveFlow for tracing returned aliases
  for (const [fn, f] of funcs) for (const call of f.calls) {
    const callee = view.canonical(call.callee);
    if (!closed.has(callee)) continue;
    const list = callers.get(callee) ?? [];
    list.push({ fn, uses: call.resultUses });
    callers.set(callee, list);
  }
  const fixedKeys = (origin: Allocation, fn: string): boolean => {
    const cls = typeof origin.object === "string" ? view.classInfo(origin.object) : undefined;
    if (typeof origin.object === "string" && cls?.literalKeys === undefined) return false;
    const work: { fn: string; uses: readonly KeyUse[]; discarded?: boolean }[] = [{ fn, uses: origin.uses }];
    // A visit with a discarded result covers only non-return uses. Revisit
    // once if another edge observes the result, even in recursive calls.
    const seen = new Map<readonly KeyUse[], boolean>(); // detour-ok: cycle guard for one allocation traversal
    while (work.length) {
      const current = work.pop()!;
      const observed = seen.get(current.uses);
      if (observed || (observed === false && current.discarded)) continue;
      seen.set(current.uses, !current.discarded);
      for (const use of current.uses) {
        if (use.kind === "open") return false;
        if (use.kind === "set") {
          // The generated constructor initializes data slots. Captures
          // are hidden slot stores emitted at the allocation site.
          const field = cls?.fields.find(f => f.name === use.name);
          if (!field || (!field.hidden && (cls?.ctorDefKey !== current.fn || funcs.get(current.fn)?.kind !== FK_CTOR))) return false;
          continue;
        }
        if (use.kind === "return") {
          if (current.discarded) continue;
          const sites = callers.get(current.fn);
          if (!sites) return false;
          pushAll(work, sites);
          continue;
        }
        if (use.kind === "init") {
          // An inlined constructor store writes a declared field: an own key the literal class already has.
          if (!cls?.fields.some(f => f.name === use.name)) return false;
          continue;
        }
        if (use.kind === "capture") {
          // A captured value is read through the closure's own environment reads (its summary), nowhere else.
          const target = funcs.get(baseKey(use.callee));
          const uses = target?.envUses;
          if (!uses) return false;
          const slot = uses[use.index];
          if (slot) work.push({ fn: baseKey(use.callee), uses: slot });
          continue;
        }
        if (use.kind === "store") {
          // A hidden capture field of a literal class is read only by that class's own members (`this.#cap`).
          const owner = use.cls === undefined ? undefined : view.classInfo(view.canonical(use.cls));
          if (!owner?.literalKeys || !owner.fields.some(f => f.hidden && f.name === use.name && f.inherited === undefined)) return false;
          for (const member of [...owner.methods, ...owner.accessors, ...(owner.ctorDefKey ? [{ defKey: owner.ctorDefKey }] : [])]) {
            const key = view.canonical(member.defKey);
            const f = funcs.get(key);
            // A member that is not reachable (reachableModules left it out) never runs.
            if (!f && view.reachableDefs !== undefined && !view.reachableDefs.has(key)) continue;
            if (!f?.selfReads) return false;
            for (const read of f.selfReads) if (read.name === use.name) work.push({ fn: key, uses: read.uses });
          }
          continue;
        }
        let callee: string;
        let index = 0;
        if (use.kind === "call") {
          callee = baseKey(use.callee);
          index = use.index;
          // Shadow probes only inspect the receiver's own keys; they never add keys or let it escape.
          if (index === 0 && (callee === shadowReadKey || callee === shadowedKey)) continue;
        } else if (use.kind === "get") {
          const getter = cls && findAccessor(cls, "getter", use.name);
          if (!getter) continue;
          callee = view.canonical(getter.defKey);
        } else if (use.kind === "send") {
          const method = cls?.index.method.get(use.name);
          if (!method) return false;
          callee = view.canonical(method.defKey);
        } else return false;
        const target = funcs.get(callee);
        const uses = target?.paramUses[index];
        if (!uses || funcSigOf(view.types, view.decl(callee)?.type ?? 0)?.params.some(p => p.rest)) return false;
        // A direct call that discards its result cannot leak this argument
        // through the return (e.g. a literal initializer returning self).
        // Keep every other use, including writes and calls on the receiver.
        const discarded = use.kind === "call" && use.discarded;
        work.push({ fn: callee, uses, discarded });
      }
    }
    return true;
  };
  const fixedCache = new WeakMap<Allocation, boolean>(); // detour-ok: memoize immutable allocation fixedKeys verdict across TFA evaluations
  const isFixedKeys = (origin: Allocation, fn: string): boolean => {
    const hit = fixedCache.get(origin);
    if (hit !== undefined) return hit;
    const ok = fixedKeys(origin, fn);
    fixedCache.set(origin, ok);
    return ok;
  };
  const params = new Map<string, ObjectSet[]>(); // detour-ok: existing TFA parameter lattice, now includes shapes
  for (const def of closed) params.set(def, Array.from({ length: funcs.get(def)!.paramCount }, () => EMPTY));
  const rets = new Map<string, ObjectSet>(); // detour-ok: existing TFA return lattice, now includes shapes
  for (const def of funcs.keys()) rets.set(def, EMPTY);

  const evalTerm = (fn: string, term: FlowTerm, binding?: ShapeBinding): ObjectSet => {
    if (term.top) return "top";
    let acc: ObjectSet = term.nullish ? NULLISH : EMPTY;
    for (const origin of term.allocations) {
      const obj = typeof origin.object === "string" ? view.canonical(origin.object) : origin.object;
      acc = join(acc, { objects: [obj], open: !isFixedKeys(origin, fn), nullish: false });
      if (acc === "top") return acc;
    }
    const own = params.get(fn);
    for (const k of term.params) {
      const p = binding?.param === k ? binding.flow : own?.[k];
      if (p === undefined) return "top";
      acc = join(acc, p);
      if (acc === "top") return acc;
    }
    for (const r of term.results) {
      const s = rets.get(view.canonical(r));
      if (s === undefined) return "top";
      acc = join(acc, s);
      if (acc === "top") return acc;
    }
    for (const check of term.checked ?? []) {
      const source = evalTerm(fn, check.source, binding);
      if (source === "top") return "top";
      acc = join(acc, { ...source, objects: source.objects.filter(cls => typeof cls === "string" && isSubclassOf(view, cls, check.target)) });
      if (acc === "top") return acc;
    }
    return acc;
  };

  // Worklist propagation: evaluate all functions once in deterministic summary order, then re-evaluate only
  // callees whose parameter facts grew or callers whose referenced return facts grew.
  const collectResults = (term: FlowTerm, out: Set<string>): void => {
    if (term.top) return;
    for (const r of term.results) out.add(view.canonical(r));
    if (term.checked) for (const c of term.checked) collectResults(c.source, out);
  };
  interface FuncNode {
    readonly def: string;
    readonly summary: FuncSummary;
    readonly closedCalls: readonly { readonly callee: string; readonly args: readonly FlowTerm[] }[];
  }
  const nodes = new Map<string, FuncNode>(); // detour-ok: pre-canonicalized summary nodes for worklist TFA
  const retConsumers = new Map<string, string[]>(); // detour-ok: reverse return-value dependency edges for worklist TFA
  let wave: string[] = []; // detour-ok: current TFA worklist wave
  for (const m of summaries) {
    for (const f of m.funcs) {
      const def = view.canonical(f.defKey);
      if (nodes.has(def)) continue;
      const deps = new Set<string>(); // detour-ok: deduplicated return dependencies of one function
      collectResults(f.returns, deps);
      const closedCalls: { readonly callee: string; readonly args: readonly FlowTerm[] }[] = [];
      for (const call of f.calls) {
        const callee = view.canonical(call.callee);
        if (!params.has(callee)) continue;
        closedCalls.push({ callee, args: call.args });
        for (const arg of call.args) collectResults(arg, deps);
      }
      for (const dep of deps) {
        let list = retConsumers.get(dep);
        if (list === undefined) { list = []; retConsumers.set(dep, list); }
        list.push(def);
      }
      nodes.set(def, { def, summary: f, closedCalls });
      wave.push(def);
    }
  }
  let rounds = wave.length === 0 ? 1 : 0;
  while (wave.length > 0) {
    rounds++;
    const nextWave: string[] = []; // detour-ok: next TFA worklist wave
    const scheduled = new Set<string>(); // detour-ok: deduplicate nextWave entries
    const schedule = (target: string): void => {
      if (!scheduled.has(target) && nodes.has(target)) {
        scheduled.add(target);
        nextWave.push(target);
      }
    };
    for (const def of wave) {
      const node = nodes.get(def)!;
      const prevRet = rets.get(def)!;
      const nextRet = join(prevRet, evalTerm(def, node.summary.returns));
      if (prevRet !== nextRet) {
        rets.set(def, nextRet);
        for (const consumer of retConsumers.get(def) ?? []) schedule(consumer);
      }
      for (const call of node.closedCalls) {
        const ps = params.get(call.callee)!;
        // A missing argument is undefined; an extra argument has no parameter to take it (closed functions have no rest)
        let calleeChanged = false;
        for (let k = 0; k < ps.length; k++) {
          const next = join(ps[k]!, k < call.args.length ? evalTerm(def, call.args[k]!) : NULLISH);
          if (ps[k] !== next) {
            ps[k] = next;
            calleeChanged = true;
          }
        }
        if (calleeChanged) schedule(call.callee);
      }
    }
    wave = nextWave;
  }
  const finite = (s: ObjectSet): boolean => s !== "top" && s.objects.length > 0;
  let narrowedParams = 0;
  for (const ps of params.values()) narrowedParams += ps.filter(finite).length;
  const stats: TfaStats = { closedFuncs: closed.size, narrowedParams, narrowedReturns: [...rets.values()].filter(finite).length, rounds };
  return { funcs, evalTerm, stats };
}
