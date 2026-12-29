// The only implementation of module evaluation order. InnerModuleEvaluation of the ES spec is a post-order DFS from the entry
// over each module's requests (`import` / `export ... from`) in source order; cycles break as first-reached-first. The checker writes
// SEC_IMPORTS in statement order, so it must not be re-sorted by key. The assembly index (decls.ts) and reachability.ts both call this.
// Evaluation edges come from source segments (the checker TIR) only. Imports that t2..t6 append to SEC_IMPORTS (t5 binding member
// accesses and re-exported references to the declaring module, std language items of t4/t5) are reachability edges, not
// module requests; reading them into the evaluation order would reverse the DFS post-order inside a cycle.
import type { ModuleKey } from "../../hir/ids.ts";
import { IMP_TYPE, EXP_TYPE_ONLY, isImportDefRef, defRefIndex, type ReadableSeg } from "../../hir/tree/segment.ts";

/** Runtime module requests of a module in source order: value imports (type imports are erased), then non-type-only `export ... from`. May repeat; callers deduplicate by visiting. */
export function moduleRequests(seg: ReadableSeg): ModuleKey[] {
  const out: ModuleKey[] = [];
  for (let i = 0; i < seg.importCount; i++) {
    const imp = seg.getImport(i);
    if (imp.kind !== IMP_TYPE && imp.moduleKey !== seg.moduleKey) out.push(imp.moduleKey);
  }
  for (let i = 0; i < seg.exportCount; i++) {
    const exp = seg.getExport(i);
    if ((exp.flags & EXP_TYPE_ONLY) !== 0) continue;
    let mod = exp.reexportModule;
    if (mod === undefined && isImportDefRef(exp.targetDef)) {
      const idx = defRefIndex(exp.targetDef);
      if (idx >= 0 && idx < seg.importCount) mod = seg.getImport(idx).moduleKey;
    }
    if (mod !== undefined && mod !== seg.moduleKey) out.push(mod);
  }
  return out;
}

/** Whether the evaluation of a module of `segments` (TIR) evaluates another one, by the module requests of the sources. */
export class RequestGraph {
  private readonly segments: ReadonlyMap<ModuleKey, ReadableSeg>;
  private readonly requests = new Map<ModuleKey, readonly ModuleKey[]>();
  // The walk from the module asked about last: its questions come together, and most end near the start
  private from: ModuleKey | undefined;
  private seen = new Set<ModuleKey>();
  private queue: ModuleKey[] = [];
  private next = 0;

  constructor(segments: ReadonlyMap<ModuleKey, ReadableSeg>) {
    this.segments = segments;
  }

  reaches(from: ModuleKey, target: ModuleKey): boolean {
    if (this.from !== from) {
      this.from = from;
      this.seen = new Set<ModuleKey>();
      this.queue = [from];
      this.next = 0;
    }
    while (!this.seen.has(target) && this.next < this.queue.length) {
      for (const mod of this.requestsOf(this.queue[this.next++]!)) {
        if (this.seen.has(mod)) continue;
        this.seen.add(mod);
        this.queue.push(mod);
      }
    }
    return this.seen.has(target);
  }

  private requestsOf(mod: ModuleKey): readonly ModuleKey[] {
    let list = this.requests.get(mod);
    if (list === undefined) {
      const seg = this.segments.get(mod);
      this.requests.set(mod, list = seg === undefined ? [] : moduleRequests(seg));
    }
    return list;
  }
}

/**
 * Evaluation edges: the structured module requests of source segment `seg` (static value imports, non-type-only re-exports,
 * dynamic `import()` recorded by the checker in SEC_IMPORTS), limited to `knownModules`. `seg` must be the pre-t2 source segment (TIR); imports added later are not module requests.
 */
export function evalRequests(seg: ReadableSeg, knownModules: ReadonlyMap<ModuleKey, unknown>): ModuleKey[] {
  return moduleRequests(seg).filter((d) => knownModules.has(d));
}

/**
 * Post-order DFS: starts from `starts` in order, follows each module's edges in the order `depsOf` gives; modules for which `admit` is false are neither listed nor expanded.
 * Explicit frame stack (no stack overflow on deep graphs). Back edges (modules on the stack) are skipped: in a cycle the module reached first finishes last.
 */
export function moduleEvalOrder(
  starts: readonly ModuleKey[],
  depsOf: (mod: ModuleKey) => readonly ModuleKey[],
  admit: (mod: ModuleKey) => boolean,
): ModuleKey[] {
  const order: ModuleKey[] = [];
  const seen = new Set<ModuleKey>();
  const mods: ModuleKey[] = [];
  const depLists: (readonly ModuleKey[])[] = [];
  const indices: number[] = [];
  for (let s = 0; s < starts.length; s++) {
    const start = starts[s]!;
    if (seen.has(start) || !admit(start)) continue;
    seen.add(start);
    mods.push(start); depLists.push(depsOf(start)); indices.push(0);
    while (mods.length > 0) {
      const top = mods.length - 1;
      const deps = depLists[top]!;
      const pos = indices[top]!;
      if (pos >= deps.length) {
        order.push(mods.pop()!); depLists.pop(); indices.pop();
        continue;
      }
      indices[top] = pos + 1;
      const dep = deps[pos]!;
      if (seen.has(dep) || !admit(dep)) continue;
      seen.add(dep);
      mods.push(dep); depLists.push(depsOf(dep)); indices.push(0);
    }
  }
  return order;
}

/**
 * The module order of each program entry (the main one, then the Workers). `prelude` holds the setup modules of the macro packages
 * (finalize), which nothing imports. They start the main order. A Worker is an isolate with its own module state, so the setup runs
 * there too, before the Worker's modules, but only if the Worker runs a module the setup is for (`refersTo`): one that uses
 * nothing of the package keeps its own order.
 */
export function entryOrders(
  entryModules: readonly ModuleKey[],
  main: readonly ModuleKey[],
  prelude: readonly ModuleKey[],
  refersTo: (setup: ModuleKey) => Iterable<ModuleKey>,
  orderFrom: (starts: readonly ModuleKey[]) => ModuleKey[],
): ModuleKey[][] {
  return entryModules.map((entry, i) => {
    if (i === 0) return orderFrom([...prelude, ...main]);
    const own = orderFrom([entry]), runs = new Set(own);
    const setups = prelude.filter((setup) => [...refersTo(setup)].some((mod) => runs.has(mod)));
    return setups.length === 0 ? own : orderFrom([...setups, entry]);
  });
}
