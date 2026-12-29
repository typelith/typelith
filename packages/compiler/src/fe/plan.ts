import type { HirMetadata } from "./base.ts";
import { compareLex as compareModuleKeys } from "../hir/ids.ts";
// @typelith/compiler/fe symmetric TIR/HIR cache key formulas and the bottom-up incremental planner with early cutoff on semantic declHash (no mutable module state)

import { Sha256 } from "../hir/shared/hash.ts";
import type { CompilerCacheVersion, Sha256Hex, ModuleKey } from "../hir/ids.ts";
import { COMPILER_HIR_VERSION, type FileRole } from "./base.ts";
import type { MacroInput } from "./macro-input.ts";
import type { SubtypeDivergence } from "../hir/verify/verify.ts";
import { isPosixAbsolute } from "../hir/tree/logical-path.ts";
import { pushAll } from "../hir/tree/arrays.ts";
import { IntVec } from "../hir/types/int-tuples.ts";
import { stronglyConnected } from "../hir/shared/scc.ts";

// ---- Canonical ordering and symmetric persistent cache keys (ValidityKey & HirCacheKey) ----


function canonicalizeDepHashes(
  pairs: ReadonlyArray<readonly [string, string]>,
): ReadonlyArray<readonly [string, string]> {
  if (pairs.length === 0) return [];
  const sorted = pairs.slice().sort((a, b) => compareModuleKeys(a[0], b[0]));
  const deduped: Array<readonly [string, string]> = [];
  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i]!;
    const prev = deduped[deduped.length - 1];
    if (prev !== undefined && prev[0] === cur[0]) {
      if (prev[1] !== cur[1]) {
        throw new Error(`Conflicting declHash for dependency ${cur[0]}: ${prev[1]} vs ${cur[1]}`);
      }
      continue;
    }
    deduped.push(cur);
  }
  return deduped;
}

export interface TirValidityKeyParams {
  readonly logicalPath?: string;
  readonly checkerVersion: string;
  readonly sourceHash: Sha256Hex;
  readonly moduleKey: ModuleKey;
  readonly role: FileRole;
  readonly depDeclHashes: ReadonlyArray<readonly [ModuleKey, Sha256Hex]>;
  /**
   * For a module in a multi-module import cycle (SCC): source hashes of the other members. Members' declHashes exist only after the whole cycle is settled, so they cannot be in the key;
   * the cycle's TIR is determined by all member sources and the declHashes of external dependencies, so partners record source hashes and depDeclHashes records the cycle's external dependencies.
   */
  readonly sccPartnerSources?: ReadonlyArray<readonly [ModuleKey, Sha256Hex]> | undefined;
}

/**
 * Computes the persistent TIR cache key ValidityKey:
 * H("tir", checkerVersion, logicalPath ?? moduleKey, moduleKey, role, sourceHash, sortedUnique(depDeclHashes), sortedUnique(sccPartnerSources))
 */
export function computeTirValidityKey(params: TirValidityKeyParams): Sha256Hex {
  const sha = new Sha256();
  sha.updateFramedUtf8("tir");
  sha.updateFramedUtf8(params.checkerVersion);
  const path = params.logicalPath ?? params.moduleKey;
  if (isPosixAbsolute(path)) throw new Error("absolute path in tir key");
  sha.updateFramedUtf8(path);
  sha.updateFramedUtf8(params.moduleKey);
  sha.updateFramedUtf8(params.role);
  sha.updateFramedUtf8(params.sourceHash);

  const deps = canonicalizeDepHashes(params.depDeclHashes);
  sha.updateU32LE(deps.length >>> 0);
  for (let i = 0; i < deps.length; i++) {
    const pair = deps[i]!;
    sha.updateFramedUtf8(pair[0]);
    sha.updateFramedUtf8(pair[1]);
  }
  const partners = canonicalizeDepHashes(params.sccPartnerSources ?? []);
  sha.updateU32LE(partners.length >>> 0);
  for (let i = 0; i < partners.length; i++) {
    const pair = partners[i]!;
    sha.updateFramedUtf8(pair[0]);
    sha.updateFramedUtf8(pair[1]);
  }
  return sha.digestHex();
}

export interface HirCacheKeyParams {
  readonly compilerHirVersion?: CompilerCacheVersion | undefined;
  readonly tirContentHash: Sha256Hex;
  /** Module keys with their declHash, and the files macros read with their content hash. */
  readonly depAndMacroDeclHashes: ReadonlyArray<readonly [string, string]>;
  readonly macroImplHash: Sha256Hex;
}

/**
 * Computes the persistent HIR cache key HirCacheKey:
 * H("hir", compilerHirVersion, tirContentHash, macroImplHash, sortedUnique(depAndMacroDeclHashes))
 */
export function computeHirCacheKey(params: HirCacheKeyParams): Sha256Hex {
  const sha = new Sha256();
  sha.updateFramedUtf8("hir");
  sha.updateFramedUtf8(params.compilerHirVersion ?? COMPILER_HIR_VERSION);
  sha.updateFramedUtf8(params.tirContentHash);
  sha.updateFramedUtf8(params.macroImplHash);

  const deps = canonicalizeDepHashes(params.depAndMacroDeclHashes);
  sha.updateU32LE(deps.length >>> 0);
  for (let i = 0; i < deps.length; i++) {
    const pair = deps[i]!;
    sha.updateFramedUtf8(pair[0]);
    sha.updateFramedUtf8(pair[1]);
  }
  return sha.digestHex();
}

function computeEffectiveExportHash(
  rawDeclHash: Sha256Hex,
  reExportHashes: ReadonlyArray<readonly [ModuleKey, Sha256Hex]>,
): Sha256Hex {
  if (reExportHashes.length === 0) {
    return rawDeclHash;
  }
  const sha = new Sha256();
  sha.updateFramedUtf8("lith:effective-decl");
  sha.updateFramedUtf8(rawDeclHash);
  const canon = canonicalizeDepHashes(reExportHashes);
  sha.updateU32LE(canon.length >>> 0);
  for (let i = 0; i < canon.length; i++) {
    const pair = canon[i]!;
    sha.updateFramedUtf8(pair[0]);
    sha.updateFramedUtf8(pair[1]);
  }
  return sha.digestHex();
}

// ---- Session incremental state table and bottom-up wavefront early-cutoff scheduler ----

export interface StoredModulePlanEntry<TTirRef extends object = object, THirRef extends object = object> {
  readonly moduleKey: ModuleKey;
  readonly sourceHash: Sha256Hex;
  readonly declHash: Sha256Hex;
  /** Effective export hash including the semantic digests of re-export targets (export * / export { x } from) */
  readonly effectiveDeclHash: Sha256Hex;
  readonly externalDeps: readonly ModuleKey[];
  readonly reExportDeps: readonly ModuleKey[];
  readonly macroDeps: readonly ModuleKey[];
  /** The macroDeps that the evaluation of this module evaluated: a macro may import a value only from those. */
  readonly macroRequests: readonly ModuleKey[];
  readonly macroInputs: readonly MacroInput[];
  readonly tirSegRef: TTirRef | undefined;
  readonly metadata: HirMetadata | undefined;
  readonly hirSegRef: THirRef | undefined;
  /** The divergences found when verifyFull checked this very result; undefined when it was never fully checked. */
  readonly verified: readonly SubtypeDivergence[] | undefined;
}

export interface PlanModuleSpec {
  readonly moduleKey: ModuleKey;
  readonly sourceHash: Sha256Hex;
  /** Current static import dependencies from the module graph (the checker lithModuleGraph; optional, omitted incrementally means last round's externalDeps) */
  readonly staticDeps?: readonly ModuleKey[] | undefined;
  /** Current re-export target modules of the module graph (export * / export { x } from; omitted means last round's reExportDeps) */
  readonly reExportDeps?: readonly ModuleKey[] | undefined;
}

export interface RecordTirResultInput<TTirRef extends object = object> {
  readonly newDeclHash: Sha256Hex;
  readonly externalDeps: readonly ModuleKey[];
  readonly reExportDeps?: readonly ModuleKey[] | undefined;
  readonly tirSegRef?: TTirRef | undefined;
}

export interface RecordHirResultInput<THirRef extends object = object> {
  readonly macroDeps?: readonly ModuleKey[] | undefined;
  readonly macroRequests?: readonly ModuleKey[] | undefined;
  /** Project files the macros of this module read when this HIR was produced (reused with hirSegRef; if they change the session does not reuse the segment as is) */
  readonly macroInputs?: readonly MacroInput[] | undefined;
  readonly metadata?: HirMetadata | undefined;
  readonly hirSegRef?: THirRef | undefined;
  readonly verified?: readonly SubtypeDivergence[] | undefined;
}

export interface TirPropagationOutcome {
  readonly moduleKey: ModuleKey;
  /** true when newEffectiveDeclHash === oldEffectiveDeclHash (early cutoff) */
  readonly earlyCutoff: boolean;
  readonly effectiveDeclHash: Sha256Hex;
  /** Downstream modules newly queued for TIR recomputation because this declHash changed */
  readonly newlyTirDirty: readonly ModuleKey[];
  /** Modules marked HIR-only dirty (TIR not recomputed) because their macroDeps hit this declHash change */
  readonly newlyHirOnlyDirty: readonly ModuleKey[];
}

/** Result of recordTirResult: the modules settled by this call (SCC members settle together once all are recorded) */
export interface TirSettlement {
  readonly settled: readonly TirPropagationOutcome[];
}

export interface PlanRoundSummary {
  readonly initialTirDirty: readonly ModuleKey[];
  readonly evaluatedTirModules: readonly ModuleKey[];
  readonly reusedTirModules: ReadonlySet<ModuleKey>;
  readonly hirDirtyModules: readonly ModuleKey[];
  readonly reusedHirModules: ReadonlySet<ModuleKey>;
}

interface SccTopology {
  readonly sccCount: number;
  readonly sccOf: ReadonlyMap<ModuleKey, number>;
  /** Members of each SCC (lexicographic ModuleKey order) */
  readonly sccMembers: ReadonlyArray<readonly ModuleKey[]>;
  readonly sccDeps: ReadonlyArray<readonly number[]>;
  readonly topoOrder: readonly ModuleKey[];
}

function uniqueFilteredModules(
  items: readonly ModuleKey[],
  universe: ReadonlySet<ModuleKey>,
  selfKey: ModuleKey,
): ModuleKey[] {
  if (items.length === 0) return [];
  const seen = new Set<ModuleKey>();
  const out: ModuleKey[] = [];
  for (let i = 0; i < items.length; i++) {
    const dep = items[i]!;
    if (dep !== selfKey && universe.has(dep) && !seen.has(dep)) {
      seen.add(dep);
      out.push(dep);
    }
  }
  out.sort(compareModuleKeys);
  return out;
}

function sameSortedModules(a: readonly ModuleKey[], b: readonly ModuleKey[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Tarjan SCC condensation: yields the DAG bottom-up (dependency leaves get SCC number 0, root entries come last),
 * so legal ESM import cycles do not deadlock, and whether a module has an unevaluated dirty ancestor is decided in O(V + E).
 */
function buildSccTopology(
  sortedModules: readonly ModuleKey[],
  graphDeps: ReadonlyMap<ModuleKey, readonly ModuleKey[]>,
): SccTopology {
  const ids = new Map<ModuleKey, number>(sortedModules.map((m, i) => [m, i + 1]));
  const edgeOffsets = new Int32Array(sortedModules.length + 2);
  const edges = new IntVec(sortedModules.length * 2 + 8);
  for (let v = 1; v <= sortedModules.length; v++) {
    edgeOffsets[v] = edges.len;
    for (const dep of graphDeps.get(sortedModules[v - 1]!) ?? []) edges.push(ids.get(dep)!);
  }
  edgeOffsets[sortedModules.length + 1] = edges.len;

  const sccOf = new Map<ModuleKey, number>();
  const sccMembers = stronglyConnected(sortedModules.length, edgeOffsets, edges.buf).sccs.map((comp, sccId) => {
    const members = comp.map((v) => sortedModules[v - 1]!);
    for (const m of members) sccOf.set(m, sccId);
    return members.sort(compareModuleKeys);
  });

  const sccCount = sccMembers.length;
  const sccDeps: number[][] = [];
  const topoOrder: ModuleKey[] = [];

  for (let s = 0; s < sccCount; s++) {
    const members = sccMembers[s]!;
    const depSet = new Set<number>();
    for (let i = 0; i < members.length; i++) {
      const m = members[i]!;
      topoOrder.push(m);
      const deps = graphDeps.get(m) ?? [];
      for (let j = 0; j < deps.length; j++) {
        const uScc = sccOf.get(deps[j]!)!;
        if (uScc !== s) {
          depSet.add(uScc);
        }
      }
    }
    const depList = Array.from(depSet);
    depList.sort((a, b) => a - b);
    sccDeps.push(depList);
  }

  return { sccCount, sccOf, sccMembers, sccDeps, topoOrder };
}

interface WorkingModuleNode<TTirRef extends object, THirRef extends object> {
  readonly moduleKey: ModuleKey;
  readonly sourceHash: Sha256Hex;
  declHash: Sha256Hex | undefined;
  effectiveDeclHash: Sha256Hex | undefined;
  externalDeps: ModuleKey[];
  reExportDeps: ModuleKey[];
  macroDeps: ModuleKey[];
  macroRequests: readonly ModuleKey[];
  macroInputs: readonly MacroInput[];
  tirSegRef: TTirRef | undefined;
  metadata: HirMetadata | undefined;
  hirSegRef: THirRef | undefined;
  verified: readonly SubtypeDivergence[] | undefined;
}

/**
 * Wavefront incremental planning context of one compile round (made by IncrementalPlanState.beginRound):
 * the driver loop calls `nextTirBatch()` for the dirty modules whose upstream dirty ancestors are ready, computes TIR (concurrently or from cache) and calls `recordTirResult()`.
 */
export class IncrementalPlanRound<TTirRef extends object = object, THirRef extends object = object> {
  private readonly prevEntries: ReadonlyMap<ModuleKey, StoredModulePlanEntry<TTirRef, THirRef>>;
  private readonly onCommit: (nextEntries: Map<ModuleKey, StoredModulePlanEntry<TTirRef, THirRef>>) => void;
  private readonly currentSet = new Set<ModuleKey>();
  private readonly nodes = new Map<ModuleKey, WorkingModuleNode<TTirRef, THirRef>>();
  private readonly graphDeps = new Map<ModuleKey, readonly ModuleKey[]>();
  private topology: SccTopology;

  private initialDirtyList: readonly ModuleKey[] = [];
  private readonly tirPending = new Set<ModuleKey>();
  private readonly tirEvaluated = new Set<ModuleKey>();
  private readonly evaluatedOrder: ModuleKey[] = [];
  private readonly hirDirty = new Set<ModuleKey>();
  private committed = false;

  constructor(
    specs: readonly PlanModuleSpec[],
    prevEntries: ReadonlyMap<ModuleKey, StoredModulePlanEntry<TTirRef, THirRef>>,
    onCommit: (nextEntries: Map<ModuleKey, StoredModulePlanEntry<TTirRef, THirRef>>) => void,
  ) {
    this.prevEntries = prevEntries;
    this.onCommit = onCommit;
    this.topology = buildSccTopology([], this.graphDeps);
    this.admit(specs);
  }

  /**
   * Appends modules to the round (std modules added by the program closure): they depend only on modules already in the round or appended with them, and existing modules do not depend on them through import edges
   * (the module graph is closed under import). Dirtiness uses the same rule as at round start (reuse if present last round with unchanged source and dependencies); topology and SCCs are rebuilt on the larger graph;
   * already evaluated modules are unaffected.
   */
  addModules(specs: readonly PlanModuleSpec[]): void {
    if (this.committed) throw new Error("IncrementalPlanRound.addModules after commit()");
    this.admit(specs);
  }

  private admit(specs: readonly PlanModuleSpec[]): void {
    const universe = this.currentSet;
    for (let i = 0; i < specs.length; i++) {
      const key = specs[i]!.moduleKey;
      if (universe.has(key)) {
        throw new Error(`Duplicate moduleKey in IncrementalPlanRound: ${key}`);
      }
      universe.add(key);
    }

    const prevEntries = this.prevEntries;
    const added: ModuleKey[] = [];
    for (let i = 0; i < specs.length; i++) {
      const spec = specs[i]!;
      const m = spec.moduleKey;
      const prev = prevEntries.get(m);
      added.push(m);

      const extDeps = uniqueFilteredModules(spec.staticDeps ?? prev?.externalDeps ?? [], universe, m);
      const reExpDeps = uniqueFilteredModules(spec.reExportDeps ?? prev?.reExportDeps ?? [], universe, m);
      // Macro edges may target std modules admitted after the initial TIR wave.
      // Decide whether an edge was deleted against the complete round in summarize().
      const macroDeps = prev?.macroDeps.slice() ?? [];
      const combinedGraphDeps = uniqueFilteredModules([...extDeps, ...reExpDeps], universe, m);
      this.graphDeps.set(m, combinedGraphDeps);

      this.nodes.set(m, {
        moduleKey: m,
        sourceHash: spec.sourceHash,
        declHash: prev?.declHash,
        effectiveDeclHash: prev?.effectiveDeclHash,
        externalDeps: extDeps,
        reExportDeps: reExpDeps,
        macroDeps,
        macroRequests: prev?.macroRequests ?? [],
        macroInputs: prev?.macroInputs ?? [],
        tirSegRef: prev?.tirSegRef,
        metadata: prev?.metadata,
        hirSegRef: prev?.hirSegRef,
        verified: prev?.verified,
      });

      const hadDeletedTirDep =
        prev !== undefined &&
        (prev.externalDeps.some((d) => !universe.has(d)) || prev.reExportDeps.some((d) => !universe.has(d)));
      const reExportsChanged =
        prev !== undefined &&
        spec.reExportDeps !== undefined &&
        !sameSortedModules(reExpDeps, uniqueFilteredModules(prev.reExportDeps, universe, m));

      if (
        prev === undefined ||
        prev.sourceHash !== spec.sourceHash ||
        hadDeletedTirDep ||
        reExportsChanged
      ) {
        this.tirPending.add(m);
        this.hirDirty.add(m);
      }
    }

    this.topology = buildSccTopology(Array.from(universe).sort(compareModuleKeys), this.graphDeps);
    // If any member of a cycle must be recomputed, the whole cycle is (L1 keys and effective hashes are per cycle).
    for (const m of Array.from(this.tirPending)) {
      for (const p of this.sccMembersOf(m)) {
        this.tirPending.add(p);
        this.hirDirty.add(p);
      }
    }
    const addedSet = new Set(added);
    this.initialDirtyList = [
      ...this.initialDirtyList,
      ...this.topology.topoOrder.filter((m) => addedSet.has(m) && this.tirPending.has(m)),
    ];
  }

  get initialTirDirty(): readonly ModuleKey[] {
    return this.initialDirtyList;
  }

  /**
   * Other members of the import cycle (SCC) of a module, in lexicographic ModuleKey order (empty if not in a cycle). Cycles follow the module graph at round start (the checker static import and re-export edges);
   * their TIR is settled as a whole; see sccPartnerSources of computeTirValidityKey for the cache key.
   */
  sccPartners(mod: ModuleKey): readonly ModuleKey[] {
    const s = this.topology.sccOf.get(mod);
    if (s === undefined) throw new Error(`Unknown moduleKey in sccPartners: ${mod}`);
    const members = this.topology.sccMembers[s]!;
    return members.length > 1 ? members.filter((m) => m !== mod) : [];
  }

  /**
   * Next batch of TIR-dirty modules whose upstream dirty dependencies are all evaluated (deterministic: topological, then ModuleKey order).
   * `[]` means all TIR evaluation and early-cutoff propagation of the round has converged.
   */
  nextTirBatch(): readonly ModuleKey[] {
    if (this.tirPending.size === 0) return [];

    const { sccCount, sccOf, sccDeps, topoOrder } = this.topology;
    const sccHasPending = new Uint8Array(sccCount);
    for (const m of this.tirPending) {
      const s = sccOf.get(m);
      if (s !== undefined) {
        sccHasPending[s] = 1;
      }
    }

    const sccBlocked = new Uint8Array(sccCount);
    for (let s = 0; s < sccCount; s++) {
      const deps = sccDeps[s]!;
      for (let i = 0; i < deps.length; i++) {
        const u = deps[i]!;
        if (sccHasPending[u] === 1 || sccBlocked[u] === 1) {
          sccBlocked[s] = 1;
          break;
        }
      }
    }

    const batch: ModuleKey[] = [];
    for (let i = 0; i < topoOrder.length; i++) {
      const m = topoOrder[i]!;
      if (this.tirPending.has(m)) {
        const s = sccOf.get(m)!;
        if (sccBlocked[s] === 0) {
          batch.push(m);
        }
      }
    }
    return batch;
  }

  /**
   * Records the new TIR result of module mod (raw declHash, dependencies, re-exports). Effective export hash and early cutoff are computed only when all members of mod's SCC have this round's raw declHash:
   * re-exports inside a cycle point both ways, so the first recorded member cannot read its partner's new hash (absent cold, stale incrementally).
   * Returns the modules this call settled (mod itself for a single-module SCC; the last member of a cycle settles the whole cycle; empty while the cycle is incomplete).
   */
  recordTirResult(mod: ModuleKey, input: RecordTirResultInput<TTirRef>): TirSettlement {
    const node = this.nodes.get(mod);
    if (node === undefined) {
      throw new Error(`Unknown moduleKey in recordTirResult: ${mod}`);
    }

    this.tirPending.delete(mod);
    if (!this.tirEvaluated.has(mod)) {
      this.tirEvaluated.add(mod);
      this.evaluatedOrder.push(mod);
    }
    this.hirDirty.add(mod);

    node.declHash = input.newDeclHash;
    node.externalDeps = uniqueFilteredModules(input.externalDeps, this.currentSet, mod);
    if (input.reExportDeps !== undefined) {
      node.reExportDeps = uniqueFilteredModules(input.reExportDeps, this.currentSet, mod);
    }
    if (input.tirSegRef !== undefined) {
      node.tirSegRef = input.tirSegRef;
    }

    const members = this.topology.sccMembers[this.topology.sccOf.get(mod)!]!;
    if (members.some((m) => this.tirPending.has(m))) return { settled: [] };

    // All raw declHashes of the cycle are from this round: compute the effective hashes of the cycle first (reading only raw hashes and settled effective hashes outside, so record order is irrelevant), then decide early cutoff one by one.
    const inScc = new Set(members);
    const effective = members.map((m) => this.sccEffectiveHash(m, inScc));
    const settled: TirPropagationOutcome[] = [];
    for (let i = 0; i < members.length; i++) {
      const m = members[i]!;
      this.nodes.get(m)!.effectiveDeclHash = effective[i]!;
    }
    for (let i = 0; i < members.length; i++) {
      settled.push(this.propagate(members[i]!, effective[i]!, inScc));
    }
    return { settled };
  }

  /**
   * Effective export hash of module m: H(raw declHash, modules reachable by re-export edges with their hashes). Reachable modules inside the cycle contribute their raw declHash and their re-exports are followed
   * (no infinite recursion in cycles); targets outside the cycle contribute their settled effective hash (which covers their own re-export closure) and are not expanded.
   */
  private sccEffectiveHash(m: ModuleKey, inScc: ReadonlySet<ModuleKey>): Sha256Hex {
    const node = this.nodes.get(m)!;
    const pairs: Array<readonly [ModuleKey, Sha256Hex]> = [];
    const seen = new Set<ModuleKey>([m]);
    const work = [...node.reExportDeps];
    while (work.length > 0) {
      const t = work.pop()!;
      if (seen.has(t)) continue;
      seen.add(t);
      const tn = this.nodes.get(t);
      if (tn === undefined) continue;
      if (inScc.has(t)) {
        if (tn.declHash !== undefined) pairs.push([t, tn.declHash]);
        pushAll(work, tn.reExportDeps);
      } else {
        const h = tn.effectiveDeclHash ?? tn.declHash;
        if (h !== undefined) pairs.push([t, h]);
      }
    }
    return computeEffectiveExportHash(node.declHash!, pairs);
  }

  /** Early-cutoff decision and downstream propagation after settling (mod's SCC partners are all evaluated this round and are not queued again) */
  private propagate(mod: ModuleKey, newEffectiveHash: Sha256Hex, inScc: ReadonlySet<ModuleKey>): TirPropagationOutcome {
    const prev = this.prevEntries.get(mod);
    if (prev !== undefined && prev.effectiveDeclHash === newEffectiveHash) {
      return { moduleKey: mod, earlyCutoff: true, effectiveDeclHash: newEffectiveHash, newlyTirDirty: [], newlyHirOnlyDirty: [] };
    }

    const newlyTirDirty: ModuleKey[] = [];
    const newlyHirOnlyDirty: ModuleKey[] = [];

    for (let i = 0; i < this.topology.topoOrder.length; i++) {
      const candidateKey = this.topology.topoOrder[i]!;
      if (candidateKey === mod || inScc.has(candidateKey)) continue;
      const candidate = this.nodes.get(candidateKey)!;

      const dependsOnTir =
        candidate.externalDeps.includes(mod) || candidate.reExportDeps.includes(mod);
      const dependsOnMacro = candidate.macroDeps.includes(mod);

      if (dependsOnTir) {
        this.hirDirty.add(candidateKey);
        // A downstream module in a cycle makes the whole cycle recompute (keys and effective hashes are per cycle).
        for (const m of this.sccMembersOf(candidateKey)) {
          if (!this.tirEvaluated.has(m) && !this.tirPending.has(m)) {
            this.tirPending.add(m);
            this.hirDirty.add(m);
            newlyTirDirty.push(m);
          }
        }
      } else if (dependsOnMacro) {
        if (!this.hirDirty.has(candidateKey)) {
          this.hirDirty.add(candidateKey);
          newlyHirOnlyDirty.push(candidateKey);
        }
      }
    }

    return { moduleKey: mod, earlyCutoff: false, effectiveDeclHash: newEffectiveHash, newlyTirDirty, newlyHirOnlyDirty };
  }

  private sccMembersOf(mod: ModuleKey): readonly ModuleKey[] {
    return this.topology.sccMembers[this.topology.sccOf.get(mod)!]!;
  }

  /** Records the segment reference and latest macroDeps produced by the HIR Worker (or an HIR persistent cache hit) this round */
  recordHirResult(mod: ModuleKey, result: RecordHirResultInput<THirRef>): void {
    const node = this.nodes.get(mod);
    if (node === undefined) {
      throw new Error(`Unknown moduleKey in recordHirResult: ${mod}`);
    }
    if (result.macroDeps !== undefined) {
      node.macroDeps = uniqueFilteredModules(result.macroDeps, this.currentSet, mod);
    }
    if (result.macroRequests !== undefined) node.macroRequests = result.macroRequests;
    if (result.macroInputs !== undefined) {
      node.macroInputs = result.macroInputs;
    }
    if (result.metadata !== undefined) node.metadata = result.metadata;
    if (result.hirSegRef !== undefined) {
      node.hirSegRef = result.hirSegRef;
    }
    node.verified = result.verified;
  }

  /** What this round knows of a module's HIR so far; the state table still holds the last committed round. */
  hirResult(mod: ModuleKey): Pick<StoredModulePlanEntry, "macroInputs" | "verified"> {
    return this.nodes.get(mod)!;
  }

  /** Summary view of the round (requires tirPending to be drained) */
  summarize(): PlanRoundSummary {
    if (this.tirPending.size > 0) {
      throw new Error(`Cannot summarize IncrementalPlanRound while ${this.tirPending.size} TIR modules remain pending`);
    }
    const reusedTir = new Set<ModuleKey>();
    const reusedHir = new Set<ModuleKey>();
    const hirDirtyList: ModuleKey[] = [];

    for (let i = 0; i < this.topology.topoOrder.length; i++) {
      const m = this.topology.topoOrder[i]!;
      if (!this.tirEvaluated.has(m)) {
        reusedTir.add(m);
      }
      if (this.hirDirty.has(m) || this.nodes.get(m)!.macroDeps.some((d) => !this.currentSet.has(d))) {
        hirDirtyList.push(m);
      } else {
        reusedHir.add(m);
      }
    }

    return {
      initialTirDirty: this.initialDirtyList,
      evaluatedTirModules: this.evaluatedOrder.slice(),
      reusedTirModules: reusedTir,
      hirDirtyModules: hirDirtyList,
      reusedHirModules: reusedHir,
    };
  }

  /** Commits the latest state of all modules to the owning IncrementalPlanState and returns the summary */
  commit(): PlanRoundSummary {
    if (this.committed) {
      return this.summarize();
    }
    const summary = this.summarize();
    const nextMap = new Map<ModuleKey, StoredModulePlanEntry<TTirRef, THirRef>>();

    for (let i = 0; i < this.topology.topoOrder.length; i++) {
      const m = this.topology.topoOrder[i]!;
      const node = this.nodes.get(m)!;
      if (node.declHash === undefined || node.effectiveDeclHash === undefined) {
        throw new Error(`Module ${m} is missing declHash at commit time`);
      }
      nextMap.set(m, {
        moduleKey: m,
        sourceHash: node.sourceHash,
        declHash: node.declHash,
        effectiveDeclHash: node.effectiveDeclHash,
        externalDeps: node.externalDeps.slice(),
        reExportDeps: node.reExportDeps.slice(),
        macroDeps: node.macroDeps.filter((d) => this.currentSet.has(d)),
        macroRequests: node.macroRequests,
        macroInputs: node.macroInputs,
        tirSegRef: node.tirSegRef,
        metadata: node.metadata,
        // a module lowered anew whose HIR this round did not record (inspectTir) has none
        hirSegRef: this.hirDirty.has(m) && node.hirSegRef === this.prevEntries.get(m)?.hirSegRef ? undefined : node.hirSegRef,
        verified: node.verified,
      });
    }

    this.onCommit(nextMap);
    this.committed = true;
    return summary;
  }
}

/**
 * Session-level incremental planning state inside a FrontendSession instance (no global mutable state):
 * keeps `{ sourceHash, declHash, externalDeps, reExportDeps, macroDeps, tirSegRef, hirSegRef }` of each module across rounds.
 */
export class IncrementalPlanState<TTirRef extends object = object, THirRef extends object = object> {
  private entries = new Map<ModuleKey, StoredModulePlanEntry<TTirRef, THirRef>>();

  get size(): number {
    return this.entries.size;
  }

  getEntry(mod: ModuleKey): StoredModulePlanEntry<TTirRef, THirRef> | undefined {
    return this.entries.get(mod);
  }

  entriesSnapshot(): ReadonlyMap<ModuleKey, StoredModulePlanEntry<TTirRef, THirRef>> {
    return new Map(this.entries);
  }

  clear(): void {
    this.entries.clear();
  }

  /** Starts a new bottom-up wavefront incremental planning round */
  beginRound(specs: readonly PlanModuleSpec[]): IncrementalPlanRound<TTirRef, THirRef> {
    return new IncrementalPlanRound<TTirRef, THirRef>(specs, this.entries, (next) => {
      this.entries = next;
    });
  }
}
