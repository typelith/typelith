import { compareLex, sortUniqueModuleKeys } from "../hir/ids.ts";
// @typelith/compiler/fe TIR evaluation of one round (used by session.ts): IncrementalPlanRound emits batches by wavefront over the module graph; each module looks up
// validityKey first (memo of this compile, L1 persistent cache) and only on a miss asks the checker lithEmitTir; results go into the plan round and the round's TIR / hash tables.
// std modules added by the program closure are appended to the same round with addModules (no restart).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { defRefIndex, isImportDefRef, type Sha256Hex, type ModuleKey, type TreeSeg } from "../hir/index.ts";
import { decodeTreeSeg } from "../hir/wire/wire.ts";
import type { FrontendDiag } from "./base.ts";
import type { FrontendCacheStore, TirCacheEntry } from "./host.ts";
import type { ResolvedModuleRecord } from "./session-types.ts";
import type { ProjectHandle, SnapshotId, TirClient } from "./checker/snapshot-client.ts";
import {
  computeTirValidityKey,
  type IncrementalPlanRound,
  type IncrementalPlanState,
  type PlanModuleSpec,
  type StoredModulePlanEntry,
} from "./plan.ts";


function extractReExportDepsFromTir(seg: TreeSeg): ModuleKey[] {
  const out = new Set<ModuleKey>();
  for (let i = 0; i < seg.exportCount; i++) {
    const exp = seg.getExport(i);
    if (exp.reexportModule !== undefined && exp.reexportModule !== seg.moduleKey) {
      out.add(exp.reexportModule);
    } else if (isImportDefRef(exp.targetDef)) {
      const impIdx = defRefIndex(exp.targetDef);
      if (impIdx >= 0 && impIdx < seg.importCount) {
        const mod = seg.getImport(impIdx).moduleKey;
        if (mod !== seg.moduleKey) out.add(mod);
      }
    }
  }
  return sortUniqueModuleKeys(out, seg.moduleKey);
}

/** Environment of a TIR evaluation round: the checker client and snapshot, L1 cache and this compile's memo, version items of validityKey */
export interface TirRoundEnv {
  readonly client: TirClient;
  readonly cache: FrontendCacheStore;
  /** Optional deferred TIR cache sink (defers Tier-0 disk writes off the hot-swap critical path). */
  readonly putTir?: ((validityKey: Sha256Hex, entry: TirCacheEntry) => void) | undefined;
  /** TIR already computed in this compile (by validityKey; shared by the std static dependency graph and the program) */
  readonly memo: Map<Sha256Hex, { readonly entry: TirCacheEntry; readonly seg: TreeSeg }>;
  readonly checkerVersion: string;
  readonly snapshot: SnapshotId;
  readonly project: ProjectHandle;
  readonly stdRoot: string | undefined;
  readonly macroDecorators?: readonly string[] | undefined;
}

export class TirRound {
  private readonly env: TirRoundEnv;
  readonly round: IncrementalPlanRound<TreeSeg, TreeSeg>;
  /** Snapshot of the planning state table when the round started (entries of the last round) */
  readonly prevEntries: ReadonlyMap<ModuleKey, StoredModulePlanEntry<TreeSeg, TreeSeg>>;
  /** Modules of this round (lexicographic ModuleKey order) */
  readonly modules: ResolvedModuleRecord[] = [];
  readonly byModule = new Map<ModuleKey, ResolvedModuleRecord>();
  readonly universe = new Set<ModuleKey>();
  moduleKeysByFile: Readonly<Record<string, ModuleKey>> = {};

  readonly tirByModule = new Map<ModuleKey, TreeSeg>();
  readonly effectiveDeclHashes = new Map<ModuleKey, Sha256Hex>();
  readonly externalDepsByMod = new Map<ModuleKey, readonly ModuleKey[]>();
  readonly graphDepsByMod = new Map<ModuleKey, readonly ModuleKey[]>();
  readonly earlyCutoffModules = new Set<ModuleKey>();
  /**
   * Files whose text in the checker's program is not what the session read (path -> the checker's hash): a file rewritten between the two
   * reads. Their TIR belongs to other bytes than the validity key names, so nothing of them is cached or recorded and the
   * round is abandoned to prevent a later edit from producing a spurious no_patch.
   */
  readonly staleSources = new Map<string, Sha256Hex>(); // detour-ok: a result of this round, handed to the retry
  tirCacheHits = 0;
  checkerEmittedModules = 0;

  constructor(env: TirRoundEnv, planState: IncrementalPlanState<TreeSeg, TreeSeg>, modules: readonly ResolvedModuleRecord[]) {
    this.env = env;
    this.prevEntries = planState.entriesSnapshot();
    this.admit(modules);
    this.round = planState.beginRound(this.planSpecs(modules));
    this.adoptPrevious(modules);
  }

  /** Appends modules (std modules added by the program closure and their import closure; ones already in the round are skipped); evaluate again to compute their TIR */
  addModules(modules: readonly ResolvedModuleRecord[]): void {
    const fresh = modules.filter((m) => !this.byModule.has(m.moduleKey));
    if (fresh.length === 0) return;
    this.admit(fresh);
    this.round.addModules(this.planSpecs(fresh));
    this.adoptPrevious(fresh);
  }

  private admit(modules: readonly ResolvedModuleRecord[]): void {
    // Publish a fresh snapshot per batch. A later admission must not change
    // the file index of an earlier emit request.
    const keys: Record<string, ModuleKey> = { ...this.moduleKeysByFile };
    for (const m of modules) {
      this.byModule.set(m.moduleKey, m);
      this.universe.add(m.moduleKey);
      keys[m.filePath] = m.moduleKey;
      this.modules.push(m);
    }
    this.moduleKeysByFile = keys;
    this.modules.sort((a, b) => compareLex(a.moduleKey, b.moduleKey));
  }

  private planSpecs(modules: readonly ResolvedModuleRecord[]): PlanModuleSpec[] {
    return modules.map((m) => {
      const prev = this.prevEntries.get(m.moduleKey);
      const unchanged = prev !== undefined && prev.sourceHash === (m.resolutionHash ?? m.rawSourceHash);
      return {
        moduleKey: m.moduleKey,
        sourceHash: m.resolutionHash ?? m.rawSourceHash,
        staticDeps: unchanged ? prev.externalDeps : m.staticDeps,
        reExportDeps: unchanged ? prev.reExportDeps : m.reExportDeps,
      };
    });
  }

  /** Modules with an entry from last round first keep its TIR segment and hash (those judged dirty are re-recorded in evaluate) */
  private adoptPrevious(modules: readonly ResolvedModuleRecord[]): void {
    const sorted = modules.slice().sort((a, b) => compareLex(a.moduleKey, b.moduleKey));
    for (const m of sorted) {
      const modKey = m.moduleKey;
      const prev = this.prevEntries.get(modKey);
      if (prev !== undefined) {
        if (prev.tirSegRef !== undefined) this.tirByModule.set(modKey, prev.tirSegRef);
        this.effectiveDeclHashes.set(modKey, prev.effectiveDeclHash);
        const filteredExt = prev.externalDeps.filter((d) => this.universe.has(d));
        this.externalDepsByMod.set(modKey, filteredExt);
        this.graphDepsByMod.set(
          modKey,
          sortUniqueModuleKeys([...filteredExt, ...prev.reExportDeps.filter((d) => this.universe.has(d))], modKey),
        );
      } else {
        this.graphDepsByMod.set(modKey, sortUniqueModuleKeys([...m.staticDeps, ...m.reExportDeps], modKey));
      }
    }
  }

  private record(modKey: ModuleKey, modInfo: ResolvedModuleRecord, declHash: Sha256Hex, emittedExtDeps: readonly ModuleKey[], tirSeg: TreeSeg): void {
    const universe = this.universe;
    const mergedReExports = sortUniqueModuleKeys(
      [...modInfo.reExportDeps, ...extractReExportDepsFromTir(tirSeg)].filter((d) => universe.has(d)),
      modKey,
    );
    const mergedExtDeps = sortUniqueModuleKeys([...emittedExtDeps, ...modInfo.staticDeps].filter((d) => universe.has(d)), modKey);
    const { settled } = this.round.recordTirResult(modKey, {
      newDeclHash: declHash,
      externalDeps: mergedExtDeps,
      reExportDeps: mergedReExports,
      tirSegRef: tirSeg,
    });
    this.tirByModule.set(modKey, tirSeg);
    this.externalDepsByMod.set(modKey, mergedExtDeps);
    this.graphDepsByMod.set(modKey, sortUniqueModuleKeys([...mergedExtDeps, ...mergedReExports], modKey));
    // Effective export hashes are settled per SCC (when the last member of a cycle is recorded, the whole cycle is emitted).
    for (const outcome of settled) {
      this.effectiveDeclHashes.set(outcome.moduleKey, outcome.effectiveDeclHash);
      if (outcome.earlyCutoff) this.earlyCutoffModules.add(outcome.moduleKey);
    }
  }

  /** Evaluates all pending TIR of the round by wavefront; returns the checker diagnostics (stops after the batch with diagnostics or staleSources) */
  async evaluate(): Promise<FrontendDiag[]> {
    const env = this.env;
    const round = this.round;
    const failures: FrontendDiag[] = [];
    for (;;) {
      const batch = round.nextTirBatch();
      if (batch.length === 0) break;

      // Modules of one wave are independent (nextTirBatch): compute each cache key and look up; misses are sent as one lithEmitTir request (the checker evaluates them concurrently).
      // Then record them in wave order. Consumption order equals one-by-one evaluation: keys only read effective hashes of modules outside the wave (asserted below); record writes them.
      const inBatch = new Set(batch);
      const slots: Array<{ modKey: ModuleKey; modInfo: ResolvedModuleRecord; validityKey: Sha256Hex; cached: TirCacheEntry | undefined }> = [];
      for (let b = 0; b < batch.length; b++) {
        const modKey = batch[b]!;
        const modInfo = this.byModule.get(modKey)!;
        // Modules of an import cycle (SCC): partners' declHashes exist only after the whole cycle is settled, so the key records their source hashes and the cycle's external dependencies.
        const partners = round.sccPartners(modKey);
        const cycle = new Set<ModuleKey>([modKey, ...partners]);
        const depHashPairs: Array<readonly [ModuleKey, Sha256Hex]> = [];
        const sccPartnerSources: Array<readonly [ModuleKey, Sha256Hex]> = [];
        for (const member of cycle) {
          const info = this.byModule.get(member)!;
          if (member !== modKey) sccPartnerSources.push([member, info.resolutionHash ?? info.rawSourceHash]);
          const deps = sortUniqueModuleKeys([...info.staticDeps, ...info.reExportDeps].filter((d) => this.universe.has(d)), member);
          for (let d = 0; d < deps.length; d++) {
            const depMod = deps[d]!;
            if (cycle.has(depMod)) continue;
            if (inBatch.has(depMod)) throw new Error(`[ICE] module ${member} of a TIR wave depends on ${depMod} of the same wave (nextTirBatch only yields independent modules)`);
            const depH = this.effectiveDeclHashes.get(depMod);
            if (depH !== undefined) depHashPairs.push([depMod, depH]);
          }
        }

        const validityKey = computeTirValidityKey({
          checkerVersion: env.checkerVersion,
          sourceHash: modInfo.resolutionHash ?? modInfo.rawSourceHash,
          moduleKey: modKey,
          logicalPath: modInfo.logicalPath,
          role: modInfo.role,
          depDeclHashes: depHashPairs,
          sccPartnerSources,
        });
        const cached = env.memo.get(validityKey)?.entry ?? (await env.cache.getTir(validityKey));
        slots.push({ modKey, modInfo, validityKey, cached });
      }

      const misses = slots.filter((x) => x.cached === undefined);
      this.checkerEmittedModules += misses.length;
      const emitted = misses.length === 0 ? [] : await env.client.emitModulesTir({
        snapshot: env.snapshot,
        project: env.project,
        modules: misses.map((x) => ({
          file: x.modInfo.filePath,
          moduleKey: x.modKey,
          role: x.modInfo.role,
          allowTopLevelAwait: x.modInfo.allowTopLevelAwait,
          assets: x.modInfo.assets,
          origLineStarts: x.modInfo.origLineStarts,
          origBytes: x.modInfo.origBytes,
        })),
        moduleKeys: this.moduleKeysByFile,
        stdRoot: env.stdRoot,
        macroDecorators: env.macroDecorators,
      });
      let nextMiss = 0;
      for (const { modKey, modInfo, validityKey, cached } of slots) {
        if (cached !== undefined) {
          this.tirCacheHits++;
          const seg = env.memo.get(validityKey)?.seg ?? decodeTreeSeg(cached.ltre);
          env.memo.set(validityKey, { entry: cached, seg });
          this.record(modKey, modInfo, cached.declHash, cached.externalDeps, seg);
          continue;
        }
        const emitRes = emitted[nextMiss++]!;
        if (emitRes.sourceHash !== undefined && emitRes.sourceHash !== modInfo.rawSourceHash) {
          this.staleSources.set(modInfo.filePath, emitRes.sourceHash);
          continue;
        }
        if (!emitRes.ok) {
          for (let k = 0; k < emitRes.diagnostics.length; k++) failures.push(emitRes.diagnostics[k]!);
          continue;
        }
        const tirEntry = { declHash: emitRes.declHash, externalDeps: emitRes.externalDeps, ltre: emitRes.tirSeg.backing() };
        if (env.putTir !== undefined) env.putTir(validityKey, tirEntry);
        else env.cache.putTir(validityKey, tirEntry);
        env.memo.set(validityKey, { entry: tirEntry, seg: emitRes.tirSeg });
        this.record(modKey, modInfo, emitRes.declHash, emitRes.externalDeps, emitRes.tirSeg);
      }

      if (failures.length > 0 || this.staleSources.size > 0) return failures;
    }
    return failures;
  }
}
