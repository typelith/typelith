// @typelith/compiler/fe the stateful front-end session facade, FrontendSession and createFrontendSession. The pipeline:
//   the checker lithConfig → ProjectSpec (spec/module-keys.ts, TSS0002 / TSS0003) → the checker snapshot sync
//   → resolveModuleGraph (import edges from the checker lithModuleGraph, ModuleKey naming, TSS0005 / TSS1038 visibility checks)
//   → IncrementalPlanState + L1 TirCacheEntry lookup + TirClient (cold createSnapshot / --watch updateSnapshot + declHash early cutoff)
//   → assembly index (assembleProgramIndex; incremental rounds reuse declarations and classes of unchanged modules)
//   → L2 HirCacheEntry (HirCacheKey covers semantic declHashes of externalDeps ∪ macroDeps ∪ stdDeps; two-phase check on cold start)
//   → compileModuleTirToHir for modules that missed L2, in parallel on host.workers (results and diagnostics in deterministic module order)
//   → dispose().
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { compareLex, makeDefKey, sortUniqueModuleKeys } from "../hir/ids.ts";
import { EVERY_EXPORT } from "../hir/macro/define.ts";
import { macroFilesUsed } from "./passes/t2/t2-macro.ts";
import type { MacroFile } from "./session-types.ts";
import { workerEnvToWire } from "./worker-env.ts";
import { sha256Bytes, sha256Utf8 } from "../hir/shared/hash.ts";
import { TreeSeg, type DefKey, type Sha256Hex, type ModuleKey } from "../hir/index.ts";
import { verifyHirSeg, type SubtypeDivergence } from "../hir/verify/verify.ts";
import { decodeTreeSeg, encodeTreeSeg } from "../hir/wire/wire.ts";
import { AssembledProgram, ProgramIndex, assembleProgram, assembleProgramIndex, type AssembleProgramOptions } from "./assemble/program.ts";
import { physicalMacroInput } from "./macro-input.ts";
import type { DependencySnapshot, ResourceEdge } from "./session-types.ts";
import { COMPILER_HIR_VERSION, type FileChange, type FrontendDiag, type HirMetadata, type RawDiag } from "./base.ts";
import { resolveRawDiag, sortDiagnostics } from "./diag.ts";
import { NoopMacroRunner, type FrontendCacheStore, type FrontendHost, snapshotHirRecord, type HirCacheEntry, type HirSegmentEntry, type MacroBatch, type TirCacheEntry, type WorkerModulePayload } from "./host.ts";
import type { MacroInput } from "./macro-input.ts";
import { booleanPlatformConsts, compileModuleTirToHir, type ModuleCompileInput, type ModuleCompileSuccess, type WorkerHandlerEnv, type WorkerModuleTaskPayload, type WorkerModuleTaskReply } from "./worker/compile-module.ts";
import { DEFAULT_LIB_FILES, buildProjectSpec, classifyFileRole, isPathUnderDir, projectConfigHash, stdRootsOf, posixBasename, posixDirname, posixJoin, posixNormalize, type ProjectSpec, type ResolveProjectSpecOptions } from "./spec/module-keys.ts";
import { checkRequiredCompilerOptions, defaultCompilerOptions } from "./spec/required-options.ts";
import { type ProjectHandle, type SnapshotId, type TirClient } from "./checker/snapshot-client.ts";
import { assembleDecls } from "./assemble/decls.ts";
import { gatherCollections } from "./assemble/collections.ts";
import { RequestGraph } from "./assemble/module-order.ts";
import { StdIndex, libClassAliasesOfSeg } from "./assemble/stdlib.ts";
import { reachableProgram, sameReachabilityInputs, type Reachability } from "./assemble/reachability.ts";
import { assemblyDivergence } from "./incremental-parity.ts";
import { TirRound, type TirRoundEnv } from "./tir-round.ts";
import type { StdBindEnv } from "./passes/t5/t5-stdbind.ts";
import { IncrementalPlanState, computeHirCacheKey } from "./plan.ts";
import { type CompileOptions, DEFAULT_CHECKER_VERSION, type FrontendCompileStats, type FrontendFailureOutput, type FrontendOutput, type FrontendSessionOptions, type MacroEnvironment, type ModuleGraphResult, type ResolvedModuleRecord } from "./session-types.ts";
import { TrackingReadonlyFs, SourceFileReader, ambientSurfaceHash, hirEnvironmentHash, stdBindHash, hirEnvelopeCurrent, hirEnvelopeOf, readSourceBytes, resolveModuleGraph, type HirEnvelopeFacts } from "./session-graph.ts";
import { type HirCacheHit, changedSegments, countEarlyCutoffSavedModules, emptyStats, isProjectSpecInstance, makeFailureOutput, nativeBaseDiagnostics, rawDiagWithSource, sameUserEdges, snapshotUserEdges, tirBackingsOf } from "./session-stats.ts";
import { pushAll } from "../hir/tree/arrays.ts";

// ---- 1. Public type contracts: CompileOptions, FrontendCompileStats, FrontendOutput, FrontendSessionOptions ----

/** A round given up because these files changed between the session's read and the checker's; nothing of it is kept. */
class StaleRound {
  readonly files: readonly string[];
  constructor(files: readonly string[]) {
    this.files = files;
  }
}

function unstableFiles(files: readonly string[]): FrontendFailureOutput {
  return makeFailureOutput(files.map((file) => resolveRawDiag({ code: "TSS0001", message: `Cannot read source file '${file}': it keeps changing during compilation.`, file, utf8Pos: 0, utf8End: 0 })), emptyStats(0));
}

function withReachability(program: AssembledProgram, r: Reachability): AssembledProgram {
  return new AssembledProgram({
    ...program, initOrder: r.initOrder, entryInitOrders: r.entryInitOrders, reachableDefs: r.defs, overloads: r.overloads,
    reachableRoots: r.roots, shadowWrites: r.shadowWrites, shadowWritesNumeric: r.shadowWritesNumeric,
  });
}

interface TirInspection {
  readonly ok: true;
  readonly entries: readonly ResolvedModuleRecord[];
  readonly index: ProgramIndex;
  readonly stdBind: StdBindEnv;
  readonly watchedFiles: ReadonlySet<string>;
}

// ---- 5. The stateful FrontendSession facade ----

/** What stands for the macros in the key of a module that has none. */
const NO_MACROS = sha256Utf8("lith:default-macro-impl");

function bothMacroFiles(a: ModuleGraphResult, b: ModuleGraphResult): readonly MacroFile[] {
  const files = new Map([...b.macroFiles, ...a.macroFiles].map((m) => [m.moduleKey, m] as const));
  return [...files.values()].sort((x, y) => compareLex(x.moduleKey, y.moduleKey));
}

export class FrontendSession {
  private readonly specInput: ProjectSpec | ResolveProjectSpecOptions;
  private readonly host: FrontendHost;
  private readonly tracking: TrackingReadonlyFs;
  private readonly sessionOpts: FrontendSessionOptions;
  private readonly checker: TirClient;
  /** The macros of the round: what the session was opened with, or what its macroSource chose. */
  private macros: MacroEnvironment = {};

  private readonly planState = new IncrementalPlanState<TreeSeg, TreeSeg>();
  private readonly lastSyncedFileHashes = new Map<string, Sha256Hex>();
  private ambientFiles: readonly string[] = [];
  /** The declaration files of the toolchain's libraries in this round's program: no modules, so they have no declHash */
  private libModules: ReadonlySet<ModuleKey> = new Set();
  /** std module graph of the previous round, reused while the config hash and std roots are unchanged */
  private prevStdGraph: { readonly config: Sha256Hex; readonly roots: readonly string[]; readonly graph: ModuleGraphResult } | undefined = undefined;
  private prevStdClosure:
    | {
        readonly configHash: Sha256Hex;
        readonly libModules: ReadonlySet<ModuleKey>;
        readonly stdRoots: readonly string[];
        readonly stdGraph: ModuleGraphResult | undefined;
        readonly userEdges: ReadonlyMap<ModuleKey, string>;
      }
    | undefined = undefined;
  private prevStd: { readonly segments: ReadonlyMap<ModuleKey, TreeSeg>; readonly index: StdIndex } | undefined = undefined;
  private prevReach: { graph: ReturnType<typeof reachableProgram>; pure: Set<ModuleKey>; entries: ModuleKey[]; std: StdIndex } | undefined = undefined;
  private prevLibAliases:
    | {
        readonly stdIndex: StdIndex;
        readonly libModules: ReadonlySet<ModuleKey>;
        readonly perMod: Map<ModuleKey, { readonly seg: TreeSeg; readonly pairs: readonly (readonly [DefKey, DefKey])[] }>;
        readonly merged: Map<DefKey, DefKey>;
      }
    | undefined = undefined;
  private prevPruned: ReadonlyMap<ModuleKey, TreeSeg> | undefined = undefined;
  private prevIndex: ProgramIndex | undefined = undefined;
  /** `rebuilt`: the index was assembled from the HIR, because macros added the preludes or imports */
  private prevFinal:
    | {
        readonly program: AssembledProgram;
        readonly index: ProgramIndex;
        readonly hir: ReadonlyMap<ModuleKey, TreeSeg>;
        readonly rebuilt: boolean;
        readonly preludes: readonly ModuleKey[];
      }
    | undefined = undefined;
  /** Pending deferred Tier-0 L1/L2 cache writes (read-through for 100% consistency, flushed on idle / flushCache / dispose). */
  private readonly pendingTirWrites = new Map<Sha256Hex, TirCacheEntry>();
  private readonly pendingHirWrites = new Map<Sha256Hex, HirCacheEntry>();
  private cacheFlushTimer: ReturnType<typeof setTimeout> | undefined = undefined;
  /** TIR already computed within one compile, by validityKey (the std static dependency graph's results are hit directly by the program) */
  private readonly roundTirMemo = new Map<Sha256Hex, { readonly entry: TirCacheEntry; readonly seg: TreeSeg }>();
  /** What this round takes each macro input's content to be: validated entries, expansions and finalizers must agree (noteMacroInputs) */
  private readonly roundMacroInputs = new Map<string, string>();
  /** Source file read cache of one compile (shared by snapshot sync and module graph) */
  private reader: SourceFileReader;
  private configFiles: readonly string[] = [];
  private configFileDigests: ReadonlyMap<string, string | undefined> | undefined = undefined;
  private readonly resources: ResourceEdge[] = [];
  /** The project of the last configuration that resolved; undefined while none does, so the next round resolves it again */
  private cachedFixedSpec: ProjectSpec | undefined = undefined;
  private lastConfigHash: Sha256Hex | undefined = undefined;
  /** Program-independent environment fingerprint of the last round's L2 keys (hirEnvironmentHash): if it changes, last round's HIR segments cannot be reused as they are */
  private lastHirEnvHash: ((mod: ModuleKey) => Sha256Hex) | undefined = undefined;
  /** stdBindHash memoized per (StdIndex, lib module set) instance: a reused std closure has the same StdIndex object */
  private stdBindMemo: { readonly stdBind: StdBindEnv; readonly hash: Sha256Hex } | undefined = undefined;
  private disposed = false;

  constructor(
    specOrOpts: ProjectSpec | ResolveProjectSpecOptions,
    host: FrontendHost,
    opts?: FrontendSessionOptions,
  ) {
    this.specInput = specOrOpts;
    this.tracking = host.fs instanceof TrackingReadonlyFs ? host.fs : new TrackingReadonlyFs(host.fs, [specOrOpts.stdRoot]);
    this.host = { ...host, fs: this.tracking };
    this.sessionOpts = opts ?? {};
    this.checker = host.checker;
    this.reader = new SourceFileReader(this.tracking);
    if (isProjectSpecInstance(specOrOpts)) {
      this.cachedFixedSpec = specOrOpts;
    }
  }

  private normalizeCompileCallArgs(
    changesOrOpts?: readonly FileChange[] | CompileOptions,
    maybeOpts?: CompileOptions,
  ): CompileOptions {
    if (changesOrOpts === undefined) return maybeOpts ?? {};
    if (Array.isArray(changesOrOpts)) {
      return { ...(maybeOpts ?? {}), changes: changesOrOpts as readonly FileChange[] };
    }
    return changesOrOpts as CompileOptions;
  }

  /** Project spec: the checker parses tsconfig (lithConfig), then required options are asserted (TSS0003); the last successful one is kept until the config changes, a failed config is parsed again every round */
  private async resolveActiveSpec(
    changes: readonly FileChange[] | undefined,
  ): Promise<
    | { readonly ok: true; readonly spec: ProjectSpec }
    | { readonly ok: false; readonly diagnostics: readonly FrontendDiag[] }
  > {
    if (isProjectSpecInstance(this.specInput)) {
      return { ok: true, spec: this.specInput };
    }
    const snapshotConfigDigests = (files: readonly string[]): Map<string, string | undefined> => {
      const out = new Map<string, string | undefined>();
      for (const f of files) {
        const text = this.host.fs.readFileUtf8(f);
        out.set(f, text === undefined ? undefined : sha256Utf8(text));
      }
      return out;
    };
    const trackedConfigs = (): string[] => [
      ...(this.specInput.tsconfigPath !== undefined ? [this.specInput.tsconfigPath] : []),
      ...this.configFiles,
      ...(this.sessionOpts.projectManifests ?? []),
    ];
    // A config file (tsconfig / package.json) changed, or a file was created or deleted (the include set may change): run lithConfig again.
    // compile() without an incremental event list re-checks the content digests of the recorded config files.
    const configChanged = changes === undefined
      ? this.configFileDigests === undefined || [...this.configFileDigests].some(([f, prev]) => {
          const text = this.host.fs.readFileUtf8(f);
          return (text === undefined ? undefined : sha256Utf8(text)) !== prev;
        })
      : changes.some((c) => c.kind === "delete" || c.path.endsWith(".json") ||
          /\.[cm]?tsx?$/.test(c.path) && !this.lastSyncedFileHashes.has(posixNormalize(this.host.fs.fileExists(c.path) ? this.host.fs.realpath(c.path) : c.path)));
    if (this.cachedFixedSpec !== undefined && !configChanged) {
      return { ok: true, spec: this.cachedFixedSpec };
    }

    this.cachedFixedSpec = undefined;
    this.configFileDigests = undefined;
    const input = this.specInput;
    // A project can be reached through a linked directory. The checker resolves `paths` and `include` against the directory of
    // the config as it is given, and a file has one identity, that of its real path: so the directory is given as it really is.
    const given = input.tsconfigPath;
    const tsconfigPath = given === undefined || !this.host.fs.fileExists(given) ? given
      : posixJoin(posixNormalize(this.host.fs.realpath(posixDirname(given))), posixBasename(given));
    const config = await this.checker.projectConfig({
      tsconfigPath,
      libDir: stdRootsOf(input.stdRoot, this.host.fs).stdLibDir,
      defaultLibs: DEFAULT_LIB_FILES,
    });
    this.configFiles = config.configFiles ?? (config.configFile ? [config.configFile] : []);
    const diags: RawDiag[] = [...config.errors, ...checkRequiredCompilerOptions(config)];
    const options = input.tsconfigPath !== undefined ? (config.options ?? {}) :
      { ...defaultCompilerOptions(), customConditions: config.conditions };
    const built = buildProjectSpec(input, config, options, this.host.fs);
    pushAll(diags, built.diagnostics);
    if (diags.length > 0) {
      return { ok: false, diagnostics: sortDiagnostics(diags.map((raw) => rawDiagWithSource(raw, this.host.fs))) };
    }
    this.cachedFixedSpec = built.spec;
    this.configFileDigests = snapshotConfigDigests(trackedConfigs());
    return { ok: true, spec: built.spec };
  }

  /**
   * Syncs the checker snapshot: files synced last round are compared by current content hash (from this compile's read cache); unreadable ones count as deleted. When root files or compile
   * options changed (--watch edits tsconfig or include gains or loses files; resolveActiveSpec has re-run lithConfig) the client calls createSnapshot, otherwise updateSnapshot.
   */
  private async syncChecker(spec: ProjectSpec, changes: readonly FileChange[] | undefined): Promise<{ readonly snapshot: SnapshotId; readonly project: ProjectHandle }> {
    const previous: { readonly filePath: string; readonly rawSourceHash: Sha256Hex }[] = [];
    for (const filePath of this.lastSyncedFileHashes.keys()) {
      const src = this.reader.read(filePath);
      if (src !== undefined) previous.push({ filePath, rawSourceHash: src.hash });
    }
    const diff = this.computeChangedAndDeletedSinceLastSync(previous, changes);
    const incremental = this.lastSyncedFileHashes.size > 0;
    const snapshot = await this.checker.syncSnapshot(
      spec,
      incremental ? diff.changedFiles : undefined,
      incremental ? diff.deletedFiles : undefined,
    );
    const project = this.checker.currentProject;
    if (project === undefined) throw new Error("the checker client synchronized a snapshot without a project");
    return { snapshot, project };
  }

  private computeChangedAndDeletedSinceLastSync(
    activeModules: readonly { readonly filePath: string; readonly rawSourceHash: Sha256Hex }[],
    explicitChanges: readonly FileChange[] | undefined,
  ): { readonly changedFiles: string[]; readonly deletedFiles: string[] } {
    const changedSet = new Set<string>();
    const deletedSet = new Set<string>();
    const currentHashes = new Map<string, Sha256Hex>();

    for (let i = 0; i < activeModules.length; i++) {
      const m = activeModules[i]!;
      currentHashes.set(m.filePath, m.rawSourceHash);
      const prevHash = this.lastSyncedFileHashes.get(m.filePath);
      if (prevHash !== undefined && prevHash !== m.rawSourceHash) {
        changedSet.add(m.filePath);
      } else if (this.lastSyncedFileHashes.size > 0 && prevHash === undefined) {
        changedSet.add(m.filePath);
      }
    }
    // Report to the checker only files really gone from disk: a file that merely left this round's module graph (e.g. a std module the first
    // pass of the program closure has not added yet) is not deleted; reporting it would make the checker drop it and leave the std export index incomplete.
    for (const [oldPath] of this.lastSyncedFileHashes) {
      if (!currentHashes.has(oldPath) && !this.host.fs.fileExists(oldPath)) deletedSet.add(oldPath);
    }
    if (explicitChanges !== undefined) {
      for (let i = 0; i < explicitChanges.length; i++) {
        const ch = explicitChanges[i]!;
        const fs = this.host.fs;
        const norm = posixNormalize(fs.fileExists(ch.path) ? fs.realpath(ch.path) : ch.path);
        if (ch.kind === "delete" && !currentHashes.has(norm)) deletedSet.add(norm);
        else changedSet.add(norm);
      }
    }
    return {
      changedFiles: Array.from(changedSet).sort(compareLex),
      deletedFiles: Array.from(deletedSet).sort(compareLex),
    };
  }

  /** Revalidate a pending watch restart without changing the next incremental diff. */
  userSourcesCurrent(): boolean {
    return this.changedUserSource() === undefined;
  }

  /** A user source that is not what the session read last. */
  changedUserSource(): string | undefined {
    const spec = this.cachedFixedSpec;
    if (spec === undefined) return undefined; // the last round stopped at the project config and read no source
    for (const [path, hash] of this.lastSyncedFileHashes) {
      if (classifyFileRole(spec, path) !== "user") continue;
      if (!this.sourceCurrent(path, hash)) return path;
    }
    return undefined;
  }

  private sourceCurrent(path: string, hash: Sha256Hex): boolean {
    const bytes = readSourceBytes(this.host.fs, path);
    return bytes !== undefined && sha256Bytes(bytes) === hash;
  }

  /** Whether `path` is a source or a macro input of the last round, and still what that round read. */
  inputCurrent(path: string): boolean {
    const root = this.cachedFixedSpec?.resourceRoot, source = this.lastSyncedFileHashes.get(path);
    const macro = root === undefined ? undefined : [...this.roundMacroInputs].find(([input]) => physicalMacroInput(root, input) === path);
    return (source !== undefined || macro !== undefined) && (source === undefined || this.sourceCurrent(path, source)) &&
      (macro === undefined || this.host.workers.readMacroInput?.(macro[0]).hash === macro[1]);
  }

  /** A user source, or a project file that a macro read, that is not what the last round read. */
  changedInput(): string | undefined {
    const source = this.changedUserSource(), root = this.cachedFixedSpec?.resourceRoot;
    if (source !== undefined || root === undefined) return source;
    for (const [path, hash] of this.roundMacroInputs) {
      const now = this.host.workers.readMacroInput?.(path).hash;
      if (now !== undefined && now !== hash) return physicalMacroInput(root, path);
    }
    return undefined;
  }

  /** What the checker's snapshot holds of each file; `stale` are those the session read differently. */
  private recordSyncedFileHashes(activeModules: readonly ResolvedModuleRecord[], stale?: ReadonlyMap<string, Sha256Hex>): void {
    this.lastSyncedFileHashes.clear();
    for (let i = 0; i < activeModules.length; i++) {
      const m = activeModules[i]!;
      this.lastSyncedFileHashes.set(m.filePath, m.rawSourceHash);
    }
    // declarations that are no module of the program are read all the same
    for (const file of this.ambientFiles) {
      const hash = this.reader.read(file)?.hash;
      if (hash !== undefined) this.lastSyncedFileHashes.set(file, hash);
    }
    if (stale !== undefined) for (const [file, hash] of stale) this.lastSyncedFileHashes.set(file, hash);
  }

  private computeModuleBaseAndFullHirKeys(
    tirContentHash: Sha256Hex,
    externalDeps: readonly ModuleKey[],
    discoveredDeps: readonly ModuleKey[],
    macroRequests: readonly ModuleKey[],
    macroInputs: readonly MacroInput[],
    declHashes: ReadonlyMap<ModuleKey, Sha256Hex>,
    macroImplHash: Sha256Hex,
  ): { readonly baseKey: Sha256Hex; readonly fullKey: Sha256Hex | undefined } {
    const compilerHirVersion = this.sessionOpts.compilerHirVersion ?? COMPILER_HIR_VERSION;
    const basePairs: Array<readonly [string, string]> = [];
    for (let i = 0; i < externalDeps.length; i++) {
      const dep = externalDeps[i]!;
      const h = declHashes.get(dep);
      if (h !== undefined) basePairs.push([dep, h]);
    }
    const baseKey = computeHirCacheKey({
      compilerHirVersion,
      tirContentHash,
      depAndMacroDeclHashes: basePairs,
      macroImplHash,
    });
    if (discoveredDeps.length === 0 && macroInputs.length === 0) return { baseKey, fullKey: baseKey };

    const fullPairs = basePairs.slice();
    for (const input of macroInputs) fullPairs.push([`<${input.path}>`, input.hash]); // no module key starts with `<`
    // Whether a macro may import a value of a module follows from modules in between, which are no dependencies
    for (const dep of macroRequests) fullPairs.push([`>${dep}`, ""]);
    for (let i = 0; i < discoveredDeps.length; i++) {
      const mDep = discoveredDeps[i]!;
      // A macro may ask about a type of a library: the version of the toolchain's declarations covers all of them
      const h = declHashes.get(mDep) ?? (this.libModules.has(mDep) ? this.sessionOpts.checkerVersion ?? DEFAULT_CHECKER_VERSION : undefined);
      if (h === undefined) return { baseKey, fullKey: undefined };
      fullPairs.push([mDep, h]);
    }
    const fullKey = computeHirCacheKey({
      compilerHirVersion,
      tirContentHash,
      depAndMacroDeclHashes: fullPairs,
      macroImplHash,
    });
    return { baseKey, fullKey };
  }

  /** Flush any deferred Tier-0 L1/L2 cache writes to `host.cache` immediately. */
  flushCache(): void {
    if (this.cacheFlushTimer !== undefined) {
      clearTimeout(this.cacheFlushTimer);
      this.cacheFlushTimer = undefined;
    }
    if (this.pendingTirWrites.size > 0) {
      for (const [key, entry] of this.pendingTirWrites) {
        this.host.cache.putTir(key, entry);
      }
      this.pendingTirWrites.clear();
    }
    if (this.pendingHirWrites.size > 0) {
      for (const [key, entry] of this.pendingHirWrites) {
        this.host.cache.putHir(key, entry);
      }
      this.pendingHirWrites.clear();
    }
  }

  private scheduleCacheFlush(): void {
    if (this.disposed) return;
    if (this.pendingTirWrites.size === 0 && this.pendingHirWrites.size === 0) return;
    if (this.cacheFlushTimer !== undefined) clearTimeout(this.cacheFlushTimer);
    this.cacheFlushTimer = setTimeout(() => {
      this.cacheFlushTimer = undefined;
      this.flushCache();
    }, 50);
  }

  private makeRoundCache(deferWrites: boolean): FrontendCacheStore {
    const inner = this.host.cache;
    const pendingTir = this.pendingTirWrites;
    const pendingHir = this.pendingHirWrites;
    return {
      getTir(validityKey: Sha256Hex): Promise<TirCacheEntry | undefined> {
        const hit = pendingTir.get(validityKey);
        if (hit !== undefined) return Promise.resolve(hit);
        return inner.getTir(validityKey);
      },
      putTir(validityKey: Sha256Hex, entry: TirCacheEntry): void {
        if (deferWrites) {
          pendingTir.set(validityKey, {
            declHash: entry.declHash,
            externalDeps: entry.externalDeps.slice(),
            ltre: entry.ltre,
          });
        } else {
          pendingTir.delete(validityKey);
          inner.putTir(validityKey, entry);
        }
      },
      getHir(hirKey: Sha256Hex, base?: boolean): Promise<HirCacheEntry | undefined> {
        const hit = pendingHir.get(hirKey);
        if (hit !== undefined) return Promise.resolve(hit);
        return inner.getHir(hirKey, base);
      },
      putHir(hirKey: Sha256Hex, entry: HirCacheEntry): void {
        if (deferWrites) {
          pendingHir.set(hirKey, snapshotHirRecord(entry));
        } else {
          pendingHir.delete(hirKey);
          inner.putHir(hirKey, entry);
        }
      },
    };
  }

  /** The hash of a file a macro read, as it is now. Each path is read once per round; undefined: this session has no macros to read with. */
  private macroInputNow(path: string): string | undefined {
    let now = this.roundMacroInputs.get(path);
    if (now === undefined) {
      now = this.host.workers.readMacroInput?.(path).hash;
      if (now !== undefined) this.roundMacroInputs.set(path, now);
    }
    return now;
  }

  /** Whether the files a kept result was expanded from still hold what its macros read. */
  private macroInputsCurrent(inputs: readonly MacroInput[]): boolean {
    for (const input of inputs) if (this.macroInputNow(input.path) !== input.hash) return false;
    return true;
  }

  /** Adds what macros read to the round; returns the files an earlier reader of this round saw with another content. */
  private noteMacroInputs(inputs: readonly MacroInput[]): string[] {
    const torn: string[] = []; // detour-ok: the return value, no lookup table
    for (const input of inputs) {
      const seen = this.roundMacroInputs.get(input.path);
      if (seen === undefined) this.roundMacroInputs.set(input.path, input.hash);
      else if (seen !== input.hash) torn.push(input.path);
    }
    return torn;
  }

  /** A hit is an entry with an HIR segment whose envelope holds in this round (dependencies and files read by macros are in the key) */
  private hirHitOf(facts: HirEnvelopeFacts, entry: HirCacheEntry | undefined): HirCacheHit | undefined {
    if (entry === undefined || "discoveredDeps" in entry || entry.ltre.byteLength === 0 || !hirEnvelopeCurrent(entry, facts)) return undefined;
    return { ...entry, hirSeg: decodeTreeSeg(entry.ltre) };
  }

  /** HIR environment identity of this round. Platform constants may be mutated by the caller, so recompute each round; the std binding table is immutable, so reuse its hash */
  private hirEnvHashOf(macro: Sha256Hex, stdBind: StdBindEnv | undefined, platformConsts: ReadonlyMap<string, boolean> | undefined, ambient: Sha256Hex): Sha256Hex {
    let memo = this.stdBindMemo;
    if (stdBind !== undefined && (memo?.stdBind.index !== stdBind.index || memo.stdBind.libModules !== stdBind.libModules)) {
      this.stdBindMemo = memo = { stdBind, hash: stdBindHash(stdBind) };
    }
    return hirEnvironmentHash(macro, stdBind && memo!.hash, platformConsts, ambient);
  }

  private async tryLookupHirCache(
    cache: FrontendCacheStore,
    tirSeg: TreeSeg,
    externalDeps: readonly ModuleKey[],
    declHashes: ReadonlyMap<ModuleKey, Sha256Hex>,
    macroImplHash: Sha256Hex,
    facts: HirEnvelopeFacts,
  ): Promise<HirCacheHit | undefined> {
    const { baseKey } = this.computeModuleBaseAndFullHirKeys(
      tirSeg.contentHash,
      externalDeps,
      [],
      [],
      [],
      declHashes,
      macroImplHash,
    );
    const baseHit = await cache.getHir(baseKey, true);
    if (baseHit === undefined || !("discoveredDeps" in baseHit)) return this.hirHitOf(facts, baseHit);
    const macroInputs: MacroInput[] = [];
    for (const path of baseHit.macroInputs) {
      const hash = this.macroInputNow(path);
      if (hash === undefined) return undefined;
      macroInputs.push({ path, hash });
    }

    const { fullKey: verifiedFullKey } = this.computeModuleBaseAndFullHirKeys(
      tirSeg.contentHash,
      externalDeps,
      baseHit.discoveredDeps,
      baseHit.macroDeps.filter(dep => facts.requests.reaches(tirSeg.moduleKey, dep)),
      macroInputs,
      declHashes,
      macroImplHash,
    );
    if (verifiedFullKey === undefined) return undefined;
    return this.hirHitOf(facts, await cache.getHir(verifiedFullKey, false));
  }

  private storeHirCache(
    cache: FrontendCacheStore,
    tirSeg: TreeSeg,
    hirSeg: TreeSeg,
    externalDeps: readonly ModuleKey[],
    macroDeps: readonly ModuleKey[],
    macroRequests: readonly ModuleKey[],
    macroInputs: readonly MacroInput[],
    declHashes: ReadonlyMap<ModuleKey, Sha256Hex>,
    macroImplHash: Sha256Hex,
    metadata: HirMetadata,
  ): void {
    // Lowering discovers implicit std imports, the modules macros query and the files they read. The base entry
    // lists only their names so each lookup hashes the current declarations and files.
    const discovered = sortUniqueModuleKeys([...macroDeps, ...metadata.stdDeps.map(([mod]) => mod)]);
    const { baseKey, fullKey } = this.computeModuleBaseAndFullHirKeys(
      tirSeg.contentHash,
      externalDeps,
      discovered,
      macroRequests,
      macroInputs,
      declHashes,
      macroImplHash,
    );
    const entry: HirSegmentEntry = { ...metadata, macroDeps: macroDeps.slice(), macroInputs: macroInputs.slice(), ltre: hirSeg.backing() };
    if (fullKey === undefined) return;
    cache.putHir(fullKey, entry);
    if (fullKey !== baseKey) {
      cache.putHir(baseKey, { discoveredDeps: discovered, macroDeps: macroDeps.slice(), macroInputs: macroInputs.map(i => i.path) });
    }
  }

  private async dispatchWorkers(
    tasks: readonly ModuleCompileInput[],
    inputs: Pick<WorkerHandlerEnv, "program" | "platformConsts" | "stdBind" | "libModules" | "sharedHir">,
    modules: ReadonlyMap<ModuleKey, TreeSeg>,
  ): Promise<readonly (Pick<ModuleCompileSuccess, "ok" | "hirSeg" | "macroDeps" | "macroInputs" | "subtypeDivergences" | "warnings"> | { readonly ok: false; readonly diagnostics: readonly FrontendDiag[]; readonly macroInputs?: readonly MacroInput[] | undefined })[]> {
    if (tasks.length === 0) return [];
    const options = this.sessionOpts;
    const handlerEnv: WorkerHandlerEnv = {
      ...inputs, macros: this.host.macros, macroRegistry: this.macros.macroRegistry,
      maxMacroDepth: options.maxMacroDepth,
    };
    const { workers: own } = this.host, workers = tasks.some((task) => task.expands) ? own : own.withoutMacros ?? own;
    if (workers.sharesCallerEnv === true && typeof workers.mapTasks === "function") {
      return workers.mapTasks(tasks, (task) => compileModuleTirToHir({ ...handlerEnv, ...task }));
    }
    const programBacking = tasks[0]!.program.sharedBacking(handlerEnv.sharedHir ?? false);
    const moduleTirBackings = tirBackingsOf(modules);
    const payloads: WorkerModuleTaskPayload[] = tasks.map((task) => ({
      moduleKey: task.moduleKey ?? task.tirSeg.moduleKey,
      tirBacking: task.tirSeg.backing(), programBacking, moduleTirBackings,
      verifyFull: task.verifyFull ?? false, expands: task.expands ?? false,
      file: task.file, origLineStarts: task.origLineStarts, origBytes: task.origBytes,
    }));
    const replies = await workers.mapModules(payloads as readonly WorkerModulePayload[], workerEnvToWire(handlerEnv)) as readonly WorkerModuleTaskReply[];
    return replies.map((reply) => reply.ok ? {
      ok: true, hirSeg: decodeTreeSeg(reply.hirBacking), macroDeps: reply.macroDeps, macroInputs: reply.macroInputs,
      subtypeDivergences: reply.subtypeDivergences, warnings: reply.warnings ?? [],
    } : reply);
  }

  async compile(
    changesOrOpts?: readonly FileChange[] | CompileOptions,
    maybeOpts?: CompileOptions,
  ): Promise<FrontendOutput & { dependencies: DependencySnapshot }> {
    const out = await this.runRound(this.normalizeCompileCallArgs(changesOrOpts, maybeOpts));
    if ("watchedFiles" in out) throw new Error("unexpected inspection result");
    return out;
  }

  /** Watch clients that only consume typed source stop before T2 and never construct HIR. */
  async inspectTir(entries: readonly string[], changes?: readonly FileChange[]): Promise<TirInspection | (FrontendFailureOutput & { dependencies: DependencySnapshot })> {
    const out = await this.runRound({ changes }, entries);
    if (!out.ok || "watchedFiles" in out) return out;
    throw new Error("expected inspection result");
  }

  private async runRound(options: CompileOptions, entries?: readonly string[]): Promise<TirInspection | (FrontendOutput & { dependencies: DependencySnapshot })> {
    if (this.disposed) throw new Error("FrontendSession.compile called after dispose()");
    const fs = this.tracking;
    // the checker keeps failed resolutions in an incremental program, including
    // nonexistent intermediate directories. Re-resolve after a negative edge.
    if (fs.unresolvedImports) {
      const snapshot = this.checker.currentSnapshot;
      if (snapshot !== undefined) await this.checker.releaseSnapshot(snapshot);
    }
    fs.unresolvedImports = false;
    this.resources.length = 0;
    fs.missingCandidateDirs.clear();
    fs.missingCandidates.clear();
    fs.files.clear();
    const out = await this.compileRound(options, entries);
    for (const file of this.configFiles) fs.watch(file);
    for (const file of this.sessionOpts.projectManifests ?? []) fs.watch(file);
    if ("watchedFiles" in out) return { ...out, watchedFiles: new Set(fs.files) };
    // A failed round reports every input its macros reached: any of them may repair it.
    const root = this.cachedFixedSpec?.resourceRoot;
    if (!out.ok && root !== undefined) for (const path of this.roundMacroInputs.keys()) fs.watch(physicalMacroInput(root, path));
    const dependencies = {
      resources: this.resources.slice(),
      watchedFiles: new Set(fs.files), missingCandidateDirs: new Set(fs.missingCandidateDirs), missingCandidates: new Set(fs.missingCandidates),
      macroInputs: out.ok ? out.macroInputs : new Set(this.roundMacroInputs.keys()), // detour-ok: the paths a failed round read, handed to watch
      diagnostics: out.diagnostics, warnings: out.ok ? out.warnings : [],
    };
    return { ...out, dependencies };
  }

  private async compileRound(callOpts: CompileOptions, entries?: readonly string[]): Promise<FrontendOutput | TirInspection> {
    if (this.cacheFlushTimer !== undefined) {
      clearTimeout(this.cacheFlushTimer);
      this.cacheFlushTimer = undefined;
    }
    try {
      // A file rewritten between the session's read and the checker's leaves the round without a result: read again, a few times.
      let out = await this.compileRoundBody(callOpts, entries);
      for (let retry = 0; out instanceof StaleRound && retry < 2; retry++) {
        this.reader = new SourceFileReader(this.host.fs);
        out = await this.compileRoundBody(callOpts, entries);
      }
      if (!(out instanceof StaleRound)) return out;
      return unstableFiles(out.files);
    } finally {
      this.scheduleCacheFlush();
    }
  }

  private staleRound(modules: readonly ResolvedModuleRecord[], stale: ReadonlyMap<string, Sha256Hex>): StaleRound {
    this.recordSyncedFileHashes(modules, stale);
    return new StaleRound([...stale.keys()].sort(compareLex));
  }

  private async compileRoundBody(callOpts: CompileOptions, entries?: readonly string[]): Promise<FrontendOutput | TirInspection | StaleRound> {
    this.sessionOpts.onPhase?.("begin");
    this.roundTirMemo.clear();
    this.roundMacroInputs.clear();

    const verifyFull = callOpts.verifyFull ?? this.sessionOpts.verifyFull ?? false;
    const verifyIncremental = callOpts.verifyIncremental ?? this.sessionOpts.verifyIncremental ?? false;
    const platformConsts = booleanPlatformConsts(callOpts.platformConsts ?? this.sessionOpts.platformConsts);
    const useShared = this.sessionOpts.sharedBuffers !== false;

    const specRes = await this.resolveActiveSpec(callOpts.changes);
    if (!specRes.ok) return makeFailureOutput(specRes.diagnostics, emptyStats(0));
    const spec = entries ? { ...specRes.spec, entryFiles: entries } : specRes.spec;
    if (
      callOpts.changes === undefined ||
      callOpts.changes.some((c) => c.kind !== "update" || c.path.endsWith(".json"))
    ) {
      this.reader = new SourceFileReader(this.host.fs);
    } else {
      // A watch round: the toolchain's std / lib / platform files do not change under a running session; every user file
      // is read again, so the snapshot never depends on which changes the watcher reported.
      this.reader.retainOnly((f) => classifyFileRole(spec, f) !== "user");
    }
    // The module graph comes from the program of the checker: sync the snapshot first, then walk the import edges the checker resolved from the entries.
    const synced = await this.syncChecker(spec, callOpts.changes);
    const activeSnapshotId = synced.snapshot;
    const activeProjectId = synced.project;
    this.sessionOpts.onPhase?.("snapshot");
    let pkgRes = await resolveModuleGraph(
      spec,
      spec.entryFiles,
      this.host.fs,
      this.reader,
      this.checker,
      activeSnapshotId,
      activeProjectId,
      this.sessionOpts.packageOptions,
    );
    const userEntryModules = Array.from(new Set(spec.entryFiles.map((f) => pkgRes.keys.keyOf(f))));
    this.ambientFiles = pkgRes.ambientFiles;
    if (pkgRes.staleSources.size > 0) return this.staleRound(pkgRes.modules, pkgRes.staleSources);
    if (pkgRes.diagnostics.length > 0) {
      this.recordSyncedFileHashes(pkgRes.modules);
      return makeFailureOutput(pkgRes.diagnostics, emptyStats(pkgRes.modules.length));
    }
    this.sessionOpts.onPhase?.("graph");
    // TIR depends on the patch version, the project config the checker sees (compile options, lib root files, ...) and the ambient surface (files with global declarations and augmentations):
    // all three enter validityKey. If any changes (--watch edits tsconfig or a global .d.ts), the last incremental plan is void and every module looks up the cache with the new key
    // (TIR may need re-emitting even with unchanged source).
    const ambient = ambientSurfaceHash(pkgRes, this.reader);
    const configHash = sha256Utf8(`${projectConfigHash(spec, pkgRes.keys)}\0${ambient}`);
    const checkerVersion = `${this.sessionOpts.checkerVersion ?? DEFAULT_CHECKER_VERSION}\0${configHash}`;
    if (this.lastConfigHash !== undefined && this.lastConfigHash !== configHash) {
      this.planState.clear();
      this.prevIndex = undefined;
      this.prevFinal = undefined;
      this.prevStdGraph = undefined;
      this.prevStdClosure = undefined;
      this.prevStd = undefined;
      this.prevLibAliases = undefined;
      this.prevPruned = undefined;
    }
    this.lastConfigHash = configHash;

    const hadPrevRound = this.planState.size > 0;
    const deferWrites = this.sessionOpts.deferCacheWrites === true && callOpts.changes !== undefined && hadPrevRound;
    const roundCache = this.makeRoundCache(deferWrites);

    const initialUserModules = pkgRes.modules;
    const prevClosure = this.prevStdClosure;
    // When watch changes only update user files with unchanged configHash and unchanged
    // import edges (staticDeps/reExportDeps/workerDeps), reuse cached { libModules, stdRoots, stdGraph }
    // and skip the per-edit sourceFileNames RPC + redundant std tir.evaluate().
    const canReuseStdClosure =
      prevClosure !== undefined &&
      prevClosure.configHash === configHash &&
      hadPrevRound &&
      callOpts.changes !== undefined &&
      callOpts.changes.length > 0 &&
      callOpts.changes.every((c) => {
        if (c.kind !== "update" || c.path.endsWith(".json")) return false;
        const norm = posixNormalize(this.host.fs.fileExists(c.path) ? this.host.fs.realpath(c.path) : c.path);
        const role = pkgRes.keys.roleOf(norm);
        return role !== "std" && role !== "lib";
      }) &&
      sameUserEdges(initialUserModules, prevClosure.userEdges);

    if (canReuseStdClosure && prevClosure.stdGraph !== undefined) {
      const merged = new Map<ModuleKey, ResolvedModuleRecord>();
      for (const m of prevClosure.stdGraph.modules) merged.set(m.moduleKey, m);
      for (const m of pkgRes.modules) merged.set(m.moduleKey, m);
      pkgRes = {
        ...pkgRes,
        macroFiles: bothMacroFiles(pkgRes, prevClosure.stdGraph),
        modules: [...merged.values()].sort((a, b) => compareLex(a.moduleKey, b.moduleKey)),
        byModuleKey: merged,
      };
    }

    const tirEnv: TirRoundEnv = {
      client: this.checker,
      cache: roundCache,
      putTir: (key, entry) => roundCache.putTir(key, entry),
      memo: this.roundTirMemo,
      checkerVersion,
      snapshot: activeSnapshotId,
      project: activeProjectId,
      stdRoot: spec.stdRoot,
    };
    const tir = new TirRound(tirEnv, this.planState, pkgRes.modules);
    const tirFailure = (diags: readonly FrontendDiag[]): FrontendFailureOutput =>
      makeFailureOutput(diags.map(d => pkgRes.keys.roleOf(d.file) === "std" ? stdFailure(d) : d), {
        totalModules: tir.modules.length,
        tirCacheHits: tir.tirCacheHits,
        hirCacheHits: 0,
        checkerEmittedModules: tir.checkerEmittedModules,
        workerCompiledModules: 0,
        earlyCutoffSavedModules: 0,
      });
    let tirFailureDiags = await tir.evaluate();
    if (tir.staleSources.size > 0) return this.staleRound(tir.modules, tir.staleSources);
    if (tirFailureDiags.length > 0) {
      this.recordSyncedFileHashes(tir.modules);
      return tirFailure(tirFailureDiags);
    }
    this.sessionOpts.onPhase?.("tir");
    // Bind lowering against the complete cached std declaration universe; t6 decides executable reachability.
    let stdBind: StdBindEnv | undefined;
    let stdIndex: StdIndex | undefined;
    let libModules: ReadonlySet<ModuleKey>;
    let stdRoots: readonly string[];
    let resolvedStdGraph: ModuleGraphResult | undefined;
    if (canReuseStdClosure) {
      libModules = prevClosure.libModules;
      stdRoots = prevClosure.stdRoots;
      resolvedStdGraph = prevClosure.stdGraph;
      this.sessionOpts.onPhase?.("std-files");
      this.sessionOpts.onPhase?.("std-tir");
    } else {
      const libSet = new Set<ModuleKey>();
      const stdList: string[] = [];
      for (const f of await this.checker.sourceFileNames(activeSnapshotId, activeProjectId)) {
        const role = pkgRes.keys.roleOf(f);
        if (role === "lib") libSet.add(pkgRes.keys.keyOf(f));
        if (role === "std") stdList.push(f);
      }
      libModules = libSet;
      stdRoots = stdList;
      this.sessionOpts.onPhase?.("std-files");
      if (this.sessionOpts.stdClosure === true && spec.stdEntryFile !== undefined) {
        const extraStd = [...new Set([...stdRoots, spec.stdEntryFile])].filter((f) => !Object.hasOwn(tir.moduleKeysByFile, f));
        if (extraStd.length > 0) {
          const cached = this.prevStdGraph;
          const canReuseGraph =
            cached !== undefined &&
            cached.config === configHash &&
            cached.roots.length === extraStd.length &&
            extraStd.every((f, i) => f === cached.roots[i]) &&
            cached.graph.modules.every((m) => this.reader.read(m.filePath)?.hash === m.rawSourceHash);
          const stdGraph = canReuseGraph
            ? cached.graph
            : await resolveModuleGraph(
                spec,
                extraStd,
                this.host.fs,
                this.reader,
                this.checker,
                activeSnapshotId,
                activeProjectId,
                this.sessionOpts.packageOptions,
              );
          if (stdGraph.staleSources.size > 0) return this.staleRound([...pkgRes.modules, ...stdGraph.modules], stdGraph.staleSources);
          if (stdGraph.diagnostics.length === 0) {
            this.prevStdGraph = { config: configHash, roots: extraStd, graph: stdGraph };
            resolvedStdGraph = stdGraph;
          }
          const merged = new Map<ModuleKey, ResolvedModuleRecord>();
          for (const m of stdGraph.modules) merged.set(m.moduleKey, m);
          for (const m of pkgRes.modules) merged.set(m.moduleKey, m);
          pkgRes = {
            ...pkgRes,
            macroFiles: bothMacroFiles(pkgRes, stdGraph),
            modules: [...merged.values()].sort((a, b) => compareLex(a.moduleKey, b.moduleKey)),
            byModuleKey: merged,
            diagnostics: [...pkgRes.diagnostics, ...stdGraph.diagnostics],
          };
          if (pkgRes.diagnostics.length > 0) {
            this.recordSyncedFileHashes(pkgRes.modules);
            return makeFailureOutput(pkgRes.diagnostics, emptyStats(pkgRes.modules.length));
          }
          this.sessionOpts.onPhase?.("std-graph");
          tir.addModules(pkgRes.modules);
          tirFailureDiags = await tir.evaluate();
          if (tir.staleSources.size > 0) return this.staleRound(tir.modules, tir.staleSources);
          if (tirFailureDiags.length > 0) {
            this.recordSyncedFileHashes(tir.modules);
            return tirFailure(tirFailureDiags);
          }
        }
      }
      this.sessionOpts.onPhase?.("std-tir");
    }
    this.recordSyncedFileHashes(tir.modules);
    this.libModules = libModules;

    if (this.sessionOpts.stdClosure === true) {
      const trusted = new Map(tir.modules.filter(m => m.role === "std").map(m => [m.moduleKey, m.filePath] as const));
      const segments = new Map([...trusted.keys()].map((k) => [k, tir.tirByModule.get(k)!]));
      const previous = this.prevStd;
      stdIndex =
        previous !== undefined &&
        previous.segments.size === segments.size &&
        [...segments].every(([k, seg]) => previous.segments.get(k) === seg)
          ? previous.index
          : StdIndex.fromExports(assembleDecls(tir.tirByModule).decls, trusted);
      this.prevStd = { segments, index: stdIndex };
      stdBind = { libModules, index: stdIndex };
    }
    this.sessionOpts.onPhase?.("std");
    const round = tir.round;
    const activeModules = tir.modules;
    const byModule = tir.byModule;
    const totalModules = activeModules.length;
    const prevSnapshotEntries = tir.prevEntries;
    const { tirByModule, effectiveDeclHashes, externalDepsByMod, graphDepsByMod, earlyCutoffModules } = tir;
    const tirCacheHits = tir.tirCacheHits;
    const checkerEmittedModules = tir.checkerEmittedModules;

    const planSummary = round.summarize();
    const earlyCutoffSavedModules = hadPrevRound
      ? countEarlyCutoffSavedModules(planSummary.reusedTirModules, earlyCutoffModules, graphDepsByMod)
      : 0;

    const stdModuleSet = new Set<ModuleKey>();
    for (let i = 0; i < activeModules.length; i++) {
      const rec = activeModules[i]!;
      if (rec.role === "std") stdModuleSet.add(rec.moduleKey);
    }
    let libClassImpls: Map<DefKey, DefKey> | undefined;
    if (stdIndex !== undefined) {
      const prev = this.prevLibAliases;
      if (prev !== undefined && prev.stdIndex === stdIndex && prev.libModules === libModules) {
        let changed = prev.perMod.size !== tirByModule.size;
        const nextPerMod = new Map<ModuleKey, { readonly seg: TreeSeg; readonly pairs: readonly (readonly [DefKey, DefKey])[] }>(); // detour-ok: per-segment lib class alias cache in FrontendSession
        for (const [mod, seg] of tirByModule) {
          const hit = prev.perMod.get(mod);
          if (hit !== undefined && hit.seg === seg) {
            nextPerMod.set(mod, hit);
          } else {
            const pairs = libClassAliasesOfSeg(seg, libModules, stdIndex);
            nextPerMod.set(mod, { seg, pairs });
            if (
              hit === undefined ||
              hit.pairs.length !== pairs.length ||
              pairs.some((p, i) => hit.pairs[i]![0] !== p[0] || hit.pairs[i]![1] !== p[1])
            ) {
              changed = true;
            }
          }
        }
        let merged = prev.merged;
        if (changed) {
          merged = new Map<DefKey, DefKey>(); // detour-ok: merged lib class aliases map in FrontendSession
          for (const rec of nextPerMod.values()) {
            for (let i = 0; i < rec.pairs.length; i++) {
              const p = rec.pairs[i]!;
              if (!merged.has(p[0])) merged.set(p[0], p[1]);
            }
          }
        }
        this.prevLibAliases = { stdIndex, libModules, perMod: nextPerMod, merged };
        libClassImpls = merged;
      } else {
        const perMod = new Map<ModuleKey, { readonly seg: TreeSeg; readonly pairs: readonly (readonly [DefKey, DefKey])[] }>(); // detour-ok: initial per-segment lib class alias cache in FrontendSession
        const merged = new Map<DefKey, DefKey>(); // detour-ok: merged lib class aliases map in FrontendSession
        for (const [mod, seg] of tirByModule) {
          const pairs = libClassAliasesOfSeg(seg, libModules, stdIndex);
          perMod.set(mod, { seg, pairs });
          for (let i = 0; i < pairs.length; i++) {
            const p = pairs[i]!;
            if (!merged.has(p[0])) merged.set(p[0], p[1]);
          }
        }
        this.prevLibAliases = { stdIndex, libModules, perMod, merged };
        libClassImpls = merged;
      }
    }
    const assembleOpts: AssembleProgramOptions = {
      ...this.sessionOpts.assembleOptions,
      workerModules: [...(spec.independentEntries ? userEntryModules.slice(1) : []), ...activeModules.flatMap(m => m.workerDeps)],
      entryModules: this.sessionOpts.assembleOptions?.entryModules ?? userEntryModules,
      stdModules: this.sessionOpts.assembleOptions?.stdModules ?? stdModuleSet,
      libClassImpls,
    };
    const prevHirEnvHash = this.lastHirEnvHash;

    const index = assembleProgramIndex(tirByModule, assembleOpts, hadPrevRound ? this.prevIndex : undefined);
    if (entries) {
      if (!stdBind) throw new Error("inspectTir requires stdClosure");
      round.commit();
      this.prevIndex = index;
      if (!canReuseStdClosure) this.prevStdClosure = { configHash, libModules, stdRoots, stdGraph: resolvedStdGraph, userEdges: snapshotUserEdges(initialUserModules) };
      return { ok: true, index, stdBind, entries: userEntryModules.map(key => byModule.get(key)!), watchedFiles: this.tracking.files };
    }
    // The library is compiled without macros: its functions that have one keep their implementation. So a program without macros loads
    // none, and what is kept of the library does not depend on those of another program.
    const { macroFiles } = pkgRes, registry = new Set([...macroFiles.map((m) => makeDefKey(m.moduleKey, EVERY_EXPORT)), ...this.sessionOpts.macroRegistry ?? []]);
    const expands = new Set<ModuleKey>(), usedFiles = new Set<ModuleKey>();
    if (registry.size > 0) for (const { moduleKey, role } of activeModules) {
      if (role !== "user") continue;
      const used = macroFilesUsed(tirByModule.get(moduleKey)!, index, registry, stdBind);
      if (used.size === 0) continue;
      expands.add(moduleKey);
      for (const file of used) usedFiles.add(file);
    }
    const { macroSource } = this.sessionOpts;
    this.macros = { ...macroSource === undefined ? this.sessionOpts : await macroSource.environment(macroFiles.filter((m) => usedFiles.has(m.moduleKey))), macroRegistry: registry };
    const plainEnvHash = this.hirEnvHashOf(NO_MACROS, stdBind, platformConsts, ambient);
    const macroEnvHash = this.macros.macroImplHash === undefined ? plainEnvHash : this.hirEnvHashOf(this.macros.macroImplHash, stdBind, platformConsts, ambient);
    const hirEnvHash = (mod: ModuleKey): Sha256Hex => expands.has(mod) ? macroEnvHash : plainEnvHash;
    // User classes must not extend classes of native application modules (TSS1085); checked on the whole-program class table before dispatching t3..t6.
    const nativeBase = nativeBaseDiagnostics(index, spec, byModule);
    if (nativeBase.length > 0) {
      return makeFailureOutput(nativeBase, {
        totalModules, tirCacheHits, hirCacheHits: 0, checkerEmittedModules, workerCompiledModules: 0, earlyCutoffSavedModules,
      }, index);
    }

    const orderedModuleKeys: ModuleKey[] = [];
    const seenInOrder = new Set<ModuleKey>();
    for (let i = 0; i < index.initOrder.length; i++) {
      const m = index.initOrder[i]!;
      if (tirByModule.has(m) && !seenInOrder.has(m)) {
        seenInOrder.add(m);
        orderedModuleKeys.push(m);
      }
    }
    for (let i = 0; i < activeModules.length; i++) {
      const m = activeModules[i]!.moduleKey;
      if (!seenInOrder.has(m)) {
        seenInOrder.add(m);
        orderedModuleKeys.push(m);
      }
    }

    this.sessionOpts.onPhase?.("index");
    const hirDirtySet = new Set<ModuleKey>(planSummary.hirDirtyModules);
    // L2 key dependencies: external dependencies plus all partners of the import cycle (SCC); their declHashes exist once the whole cycle's TIR is settled.
    const hirKeyDeps = (modKey: ModuleKey): readonly ModuleKey[] =>
      sortUniqueModuleKeys([...(externalDepsByMod.get(modKey) ?? []), ...round.sccPartners(modKey)], modKey);
    const hirByModule = new Map<ModuleKey, TreeSeg>();
    const pendingWorkerMods: ModuleKey[] = [];
    let hirCacheHits = 0;
    // Last round's HIR segments are reused as they are, but if this module's envelope no longer holds or a file a macro read changed (.po / theme edited under watch), only those modules are lowered again.
    const workerWarnings: FrontendDiag[] = [];
    const staleEntries = new Set<ModuleKey>(); // detour-ok: the former staleMacroInputs set, now also stale envelopes
    const envFacts: HirEnvelopeFacts = { declHashes: effectiveDeclHashes, libClassImpls, workerEntryIds: index.workerEntryIds, requests: new RequestGraph(tirByModule) };
    const requestsOf = (mod: ModuleKey, deps: readonly ModuleKey[]): ModuleKey[] => deps.filter(dep => envFacts.requests.reaches(mod, dep));
    const ownLibAliases = (modKey: ModuleKey): readonly (readonly [DefKey, DefKey])[] =>
      stdIndex !== undefined ? this.prevLibAliases?.perMod.get(modKey)?.pairs ?? [] : [];

    for (let i = 0; i < orderedModuleKeys.length; i++) {
      const modKey = orderedModuleKeys[i]!;
      const prevEntry = prevSnapshotEntries.get(modKey);
      if (!hirDirtySet.has(modKey) && prevEntry?.hirSegRef !== undefined && hirEnvHash(modKey) === prevHirEnvHash?.(modKey)) {
        if (prevEntry.metadata !== undefined && (!verifyFull || prevEntry.verified !== undefined) && hirEnvelopeCurrent(prevEntry.metadata, envFacts) &&
            requestsOf(modKey, prevEntry.macroRequests).length === prevEntry.macroRequests.length && this.macroInputsCurrent(prevEntry.macroInputs)) {
          for (const w of prevEntry.metadata.warnings) workerWarnings.push({ ...w, file: byModule.get(modKey)?.filePath ?? w.file });
          hirByModule.set(modKey, prevEntry.hirSegRef);
          continue;
        }
        staleEntries.add(modKey);
      }

      const tirSeg = tirByModule.get(modKey)!;
      const extDeps = hirKeyDeps(modKey);
      // An L2 entry carries no proof that verifyFull ran on it: under verifyFull the TIR is lowered (and checked) again.
      const hirHit = verifyFull ? undefined : await this.tryLookupHirCache(roundCache, tirSeg, extDeps, effectiveDeclHashes, hirEnvHash(modKey), envFacts);
      if (hirHit !== undefined) {
        hirCacheHits++;
        hirByModule.set(modKey, hirHit.hirSeg);
        for (const w of hirHit.warnings) workerWarnings.push({ ...w, file: byModule.get(modKey)?.filePath ?? w.file });
        const metadata = { warnings: hirHit.warnings, stdDeps: hirHit.stdDeps, libAliases: hirHit.libAliases, workerEntries: hirHit.workerEntries };
        round.recordHirResult(modKey, { metadata, macroDeps: hirHit.macroDeps, macroRequests: requestsOf(modKey, hirHit.macroDeps), macroInputs: hirHit.macroInputs, hirSegRef: hirHit.hirSeg });
        continue;
      }
      pendingWorkerMods.push(modKey);
    }

    let workerCompiledModules = 0;
    const workerFailureDiags: FrontendDiag[] = [];


    if (pendingWorkerMods.length > 0) {
      const payloads: ModuleCompileInput[] = pendingWorkerMods.map((modKey) => {
        const modInfo = byModule.get(modKey);
        return {
          moduleKey: modKey,
          tirSeg: tirByModule.get(modKey)!,
          program: index,
          verifyFull,
          expands: expands.has(modKey),
          file: modInfo?.filePath ?? (modKey as string),
          origLineStarts: modInfo?.origLineStarts,
          origBytes: modInfo?.origBytes,
        };
      });

      const replies = await this.dispatchWorkers(payloads, { program: index, platformConsts, stdBind, libModules, sharedHir: useShared }, tirByModule);
      workerCompiledModules = pendingWorkerMods.length;

      if (replies.length !== pendingWorkerMods.length) {
        throw new Error(`WorkerPool returned ${replies.length} replies for ${pendingWorkerMods.length} tasks`);
      }
      const torn = replies.flatMap((reply) => this.noteMacroInputs(reply.macroInputs ?? []));
      if (torn.length > 0) return new StaleRound(torn);

      for (let i = 0; i < pendingWorkerMods.length; i++) {
        const modKey = pendingWorkerMods[i]!;
        const reply = replies[i]!;
        if (!reply.ok) {
          for (let d = 0; d < reply.diagnostics.length; d++) workerFailureDiags.push(reply.diagnostics[d]!);
          continue;
        }
        const hirSeg = reply.hirSeg;
        hirByModule.set(modKey, hirSeg);
        const metadata = hirEnvelopeOf(tirByModule.get(modKey)!, hirSeg, (m) => stdModuleSet.has(m), effectiveDeclHashes, ownLibAliases(modKey),
          index.workerEntryIds, reply.warnings.map(w => ({ ...w, file: modKey })));
        const macroRequests = requestsOf(modKey, reply.macroDeps);
        round.recordHirResult(modKey, { metadata, macroDeps: reply.macroDeps, macroRequests, macroInputs: reply.macroInputs, hirSegRef: hirSeg,
          verified: verifyFull ? reply.subtypeDivergences ?? [] : undefined });
        for (let d = 0; d < reply.warnings.length; d++) workerWarnings.push(reply.warnings[d]!);

          this.storeHirCache(
            roundCache,
            tirByModule.get(modKey)!,
            hirSeg,
            hirKeyDeps(modKey),
            reply.macroDeps,
            macroRequests,
            reply.macroInputs,
            effectiveDeclHashes,
            hirEnvHash(modKey),
            metadata,
          );
      }
    }
    this.sessionOpts.onPhase?.("hir");
    const stats: FrontendCompileStats = {
      totalModules,
      tirCacheHits,
      hirCacheHits,
      checkerEmittedModules,
      workerCompiledModules,
      earlyCutoffSavedModules,
    };

    if (workerFailureDiags.length > 0) {
      return makeFailureOutput(workerFailureDiags, stats, index);
    }

    const roundSummary = round.summarize();
    const macroInputPaths = new Set<string>();
    /** Assets the macros' finalizers registered (`MacroProject.readAsset`): `asset://` URI → physical path. */
    const macroAssets = new Map<string, string>();
    // Rebuild watch sets from the selected edges, including negative probes
    // on a cached expansion. One macro input group belongs to one module.
    const dependenciesOf = (files: readonly string[]) => {
      const configFiles = new Set(this.configFiles);
      const missingCandidateDirs = new Set<string>();
      for (const file of files) {
        const missing = this.tracking.watch(file);
        if (missing !== undefined) missingCandidateDirs.add(missing);
        else if (file.endsWith("/package.json")) configFiles.add(this.tracking.realpath(file));
      }
      return { configFiles: [...configFiles], missingCandidateDirs: [...missingCandidateDirs] };
    };
    const recordInputs = (owner: ModuleKey | undefined, inputs: readonly MacroInput[]): void => {
      if (!inputs.length) return;
      const files = inputs.map(input => physicalMacroInput(spec.resourceRoot, input.path));
      const deps = dependenciesOf(files);
      inputs.forEach((input, i) => {
        macroInputPaths.add(input.path);
        if (input.hash) this.resources.push({ owner, logical: input.path, path: this.tracking.realpath(files[i]!), digest: input.hash, ...deps });
      });
    };
    const orderedTirModules = new Map<ModuleKey, TreeSeg>();
    const orderedHirModules = new Map<ModuleKey, TreeSeg>();
    const allDivergences: SubtypeDivergence[] = [];

    for (let i = 0; i < orderedModuleKeys.length; i++) {
      const modKey = orderedModuleKeys[i]!;
      const tSeg = tirByModule.get(modKey)!;
      const hSeg = hirByModule.get(modKey)!;
      orderedTirModules.set(modKey, tSeg);
      orderedHirModules.set(modKey, hSeg);

      if (verifyIncremental && hadPrevRound) {
        const check = verifyHirSeg(hSeg);
        if (!check.ok) {
          throw new Error(`[ICE] verifyIncremental failed for HIR segment "${modKey}": ${check.diagnostics[0]?.message ?? "invalid HIR"}`);
        }
      }
      if (verifyFull) pushAll(allDivergences, round.hirResult(modKey).verified ?? []);
    }

    const reusedModules = new Set<ModuleKey>();
    if (hadPrevRound) {
      for (let i = 0; i < orderedModuleKeys.length; i++) {
        const modKey = orderedModuleKeys[i]!;
        // a changed std binding environment re-lowered every module, a stale envelope or macro input its module: not reused as is
        if (
          hirEnvHash(modKey) === prevHirEnvHash?.(modKey) &&
          !staleEntries.has(modKey) &&
          roundSummary.reusedTirModules.has(modKey) &&
          roundSummary.reusedHirModules.has(modKey)
        ) {
          reusedModules.add(modKey);
        }
      }
    }

    this.sessionOpts.onPhase?.("finalize");
    // Macro finalize: gather each module's SEC_COLLECTIONS in initOrder, synthesize a prelude module for each macro file with a `finalize` and lower it to HIR.
    const preludeModules: ModuleKey[] = [];
    if (this.host.workers.hasMacroFinalizers === true && typeof this.host.workers.finalizeMacros === "function") {
      const collections = gatherCollections(orderedModuleKeys, orderedHirModules);
      const finalizeDiags: FrontendDiag[] = [];
      const lowerFinalizeTir = (finMod: ModuleKey, finTir: TreeSeg): void => {
        const lowered = compileModuleTirToHir({
          moduleKey: finMod,
          tirSeg: finTir,
          program: index,
          macros: new NoopMacroRunner(),
          verifyFull,
          file: finMod as string,
          platformConsts,
          stdBind,
          libModules,
          sharedHir: useShared,
        });
        if (!lowered.ok) {
          for (let d = 0; d < lowered.diagnostics.length; d++) finalizeDiags.push(lowered.diagnostics[d]!);
          return;
        }
        orderedTirModules.set(finMod, finTir);
        // Lowered again in every round; the same bytes are the same module to what is kept of the last round
        const before = this.prevFinal?.hir.get(finMod);
        orderedHirModules.set(finMod, before?.contentHash === lowered.hirSeg.contentHash ? before : lowered.hirSeg);
        preludeModules.push(finMod);
      };

      const batch: MacroBatch = {
        programBacking: index.sharedBacking(useShared),
        moduleTirBackings: tirBackingsOf(orderedTirModules),
      };
      const finReply = await this.host.workers.finalizeMacros(batch, collections);
      const torn = this.noteMacroInputs(finReply.inputs);
      if (torn.length > 0) return new StaleRound(torn);
      if (!finReply.ok) {
        for (const d of finReply.diagnostics) finalizeDiags.push(resolveRawDiag(d));
      } else {
        recordInputs(undefined, finReply.inputs);
        for (const [uri, path] of finReply.assets) macroAssets.set(uri, path);
        for (const item of finReply.modules) lowerFinalizeTir(item.moduleKey, decodeTreeSeg(item.tirBacking));
      }

      if (finalizeDiags.length > 0) {
        return makeFailureOutput(finalizeDiags, stats, index);
      }
    }

    let macroAddedImports = false;
    if (expands.size > 0) {
      for (let i = 0; i < orderedModuleKeys.length; i++) {
        const m = orderedModuleKeys[i]!;
        const hir = orderedHirModules.get(m);
        const tir = orderedTirModules.get(m);
        if (hir === undefined || tir === undefined || hir.importCount <= tir.importCount) continue;
        const tirDeps = new Set<ModuleKey>();
        for (let j = 0; j < tir.importCount; j++) tirDeps.add(tir.getImport(j).moduleKey);
        for (let j = tir.importCount; j < hir.importCount; j++) {
          const target = hir.getImport(j).moduleKey;
          if (!tirDeps.has(target) && !stdModuleSet.has(target)) {
            macroAddedImports = true;
            break;
          }
        }
        if (macroAddedImports) break;
      }
    }
    // Re-assembled from the HIR: module requests still come from the TIR (t5's synthetic imports and macro-added imports are
    // definition references).
    const rebuilt = preludeModules.length > 0 || macroAddedImports;
    const finalAssembleOpts: AssembleProgramOptions = rebuilt ? { ...assembleOpts, preludeModules, evalSources: orderedTirModules } : assembleOpts;
    // Only a round whose index was made the same way, with the same preludes, is one to go on from
    const last = this.prevFinal;
    const prevFinal = last !== undefined && last.rebuilt === rebuilt && last.preludes.length === preludeModules.length &&
      last.preludes.every((mod, i) => mod === preludeModules[i]) ? last : undefined;
    const finalIndex = rebuilt ? assembleProgramIndex(orderedHirModules, finalAssembleOpts, prevFinal?.index) : index;
    this.sessionOpts.onPhase?.("collect");
    // All modules have passed t6: build the final declaration table, class table and type pool once; under --watch the pool only interns modules whose HIR segment changed this round.
    const dirty = prevFinal === undefined ? new Set(orderedHirModules.keys()) : changedSegments(prevFinal.hir, orderedHirModules);
    const previous = this.prevReach;
    const stableEdges = prevFinal !== undefined && previous !== undefined &&
      finalIndex.sameReachabilityFacts(prevFinal.index) &&
      prevFinal.hir.size === orderedHirModules.size && [...dirty].every(key => {
        const old = prevFinal.hir.get(key);
        return old !== undefined && sameReachabilityInputs(orderedHirModules.get(key)!, old, previous.graph);
      });
    let program = assembleProgram(
      orderedHirModules,
      finalIndex,
      finalAssembleOpts,
      prevFinal !== undefined ? { program: prevFinal.program, index: prevFinal.index, dirty } : undefined,
    );
    this.sessionOpts.onPhase?.("assemble");
    const unprunedHir = new Map(orderedHirModules);
    const fullProgram = program;
    let executedModules: ReadonlySet<ModuleKey> | undefined;
    let nextReach = this.prevReach;
    // verifyIncremental: the same segments assembled without history, compared after reachability.
    let freshProgram: AssembledProgram | undefined;
    let freshExecuted: ReadonlySet<ModuleKey> | undefined;
    if (verifyIncremental && hadPrevRound) {
      const freshIndex = assembleProgramIndex(rebuilt ? unprunedHir : orderedTirModules, finalAssembleOpts);
      freshProgram = assembleProgram(unprunedHir, freshIndex, finalAssembleOpts);
    }
    if (stdIndex !== undefined) {
      const pure = new Set(activeModules.filter(m => pkgRes.keys.noSideEffects(m.filePath)).map(m => m.moduleKey));
      const shipped = new Set(activeModules.filter(m => isPathUnderDir(spec.stdRoot, m.filePath)).map(m => m.moduleKey));
      const entries = [...userEntryModules, ...program.entryModules.slice(1)];
      const bound = stdIndex;
      const solve = (from: AssembledProgram): Reachability =>
        reachableProgram(from, unprunedHir, orderedTirModules, stdModuleSet, entries, pure, shipped, bound, this.sessionOpts.nativeReachability?.(from, bound.lib), preludeModules);
      const reachable = stableEdges && previous.std === stdIndex &&
        previous.pure.size === pure.size && [...pure].every(key => previous.pure.has(key)) &&
        previous.entries.length === entries.length && entries.every((key, i) => previous.entries[i] === key) ? previous.graph :
        solve(program);
      executedModules = reachable.executed;
      nextReach = { graph: reachable, pure, entries, std: stdIndex };
      program = withReachability(program, reachable);
      if (freshProgram !== undefined) {
        const fresh = solve(freshProgram);
        freshProgram = withReachability(freshProgram, fresh);
        freshExecuted = fresh.executed;
      }
      for (const [mod, roots] of reachable.roots) {
        // Modules reached only through types lose all roots. Executed modules can lose unread initializers.
        const original = orderedHirModules.get(mod)!;
        const previous = this.prevPruned?.get(mod);
        if (prevFinal?.hir.get(mod) === original && previous !== undefined &&
            previous.roots.length === roots.length && roots.every((root, i) => root === previous.roots[i])) {
          orderedHirModules.set(mod, previous);
          continue;
        }
        reusedModules.delete(mod);
        // Zero-copy root-filtered view over the cached TreeSeg (no WorkSeg.fromTir / compactWorkSeg / decode round trip).
        orderedHirModules.set(mod, original.withRoots(roots, (seg) => encodeTreeSeg(seg, useShared)));
      }
      stdModuleSet.clear();
      for (const mod of reachable.initOrder) if (byModule.get(mod)?.role === "std") stdModuleSet.add(mod);
    }
    if (freshProgram !== undefined) {
      const divergence = assemblyDivergence(unprunedHir, { program, executed: executedModules }, { program: freshProgram, executed: freshExecuted });
      if (divergence !== undefined) throw new Error(`[ICE] verifyIncremental: ${divergence}`);
    }
    this.sessionOpts.onPhase?.("reachability");
    const assets = new Map<string, string>();
    for (const m of activeModules) {
      // Expanding a module read its inputs whether or not the program evaluates it; its assets ship only when it does.
      recordInputs(m.moduleKey, round.hirResult(m.moduleKey).macroInputs);
      if (executedModules && !executedModules.has(m.moduleKey)) continue;
      for (const asset of m.assets ?? []) {
        const deps = dependenciesOf(asset.inputs);
        const bytes = this.tracking.readFileBytes(asset.path);
        if (!bytes) return makeFailureOutput([resolveRawDiag({ code: "TSS0001", file: m.filePath,
          message: "Cannot read asset " + asset.logical, utf8Pos: 0, utf8End: 0 })], stats, index);
        this.resources.push({ owner: m.moduleKey, logical: asset.logical, path: asset.path, digest: sha256Bytes(bytes), ...deps });
        assets.set(asset.uri, asset.path);
      }
    }
    for (const [uri, path] of macroAssets) assets.set(uri, this.tracking.realpath(path));
    const sourceBytes = new Map<ModuleKey, Uint8Array>();
    for (const mod of orderedHirModules.keys()) {
      const rec = byModule.get(mod);
      if (rec !== undefined) sourceBytes.set(mod, rec.origBytes);
    }

    // The round succeeded: only now does the next one build on it. A failure above leaves the last good round in place.
    round.commit();
    this.lastHirEnvHash = hirEnvHash;
    this.prevIndex = index;
    this.prevFinal = { program: fullProgram, index: finalIndex, hir: unprunedHir, rebuilt, preludes: preludeModules };
    this.prevPruned = orderedHirModules;
    this.prevReach = nextReach;
    if (!canReuseStdClosure) {
      this.prevStdClosure = { configHash, libModules, stdRoots, stdGraph: resolvedStdGraph, userEdges: snapshotUserEdges(initialUserModules) };
    }

    return {
      ok: true,
      diagnostics: [],
      warnings: sortDiagnostics(workerWarnings),
      program,
      index: finalIndex,
      tirModules: orderedTirModules,
      hirModules: orderedHirModules,
      assets,
      sourceBytes,
      executedModules,
      moduleFiles: new Map(initialUserModules.map(m => [m.moduleKey, {
        file: m.filePath, native: tir.tirByModule.get(m.moduleKey)?.native, android: pkgRes.keys.androidPackageOf(m.filePath),
      }])),
      workerTargets: new Map(initialUserModules.filter(m => m.workerDeps.length).map(m => [m.moduleKey, m.workerDeps])),


      reusedModules,
      macroInputs: macroInputPaths,
      subtypeDivergences: allDivergences,
      stats,
      std: stdIndex !== undefined ? { index: stdIndex, modules: Array.from(stdModuleSet).sort(compareLex) } : undefined,
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.flushCache();
    this.disposed = true;
    this.planState.clear();
    this.prevStdGraph = undefined;
    this.prevStdClosure = undefined;
    this.prevStd = undefined;
    this.prevLibAliases = undefined;
    this.prevPruned = undefined;
    this.prevIndex = undefined;
    this.prevFinal = undefined;

    try {
      await this.checker.close();
    } finally {
      if (typeof this.host.workers.close === "function") await this.host.workers.close();
    }
  }
}

// ---- 6. Top-level factory createFrontendSession ----

export interface CreateFrontendSessionConfig extends FrontendSessionOptions {
  readonly project: ProjectSpec | ResolveProjectSpecOptions;
  readonly host: FrontendHost;
}

export function createFrontendSession(
  specOrOpts: ProjectSpec | ResolveProjectSpecOptions,
  host: FrontendHost,
  opts?: FrontendSessionOptions,
): FrontendSession;
export function createFrontendSession(config: CreateFrontendSessionConfig): FrontendSession;
export function createFrontendSession(
  arg0: ProjectSpec | ResolveProjectSpecOptions | CreateFrontendSessionConfig,
  arg1?: FrontendHost,
  arg2?: FrontendSessionOptions,
): FrontendSession {
  if (arg1 !== undefined) {
    return new FrontendSession(arg0 as ProjectSpec | ResolveProjectSpecOptions, arg1, arg2);
  }
  const cfg = arg0 as CreateFrontendSessionConfig;
  return new FrontendSession(cfg.project, cfg.host, cfg);
}

/** std ships with the compiler: any diagnostic on it is an internal error; the message names the std file and the original TS code. */
function stdFailure(d: FrontendDiag): FrontendDiag {
  return { ...d, message: `[ICE] std module ${d.file}: ${d.code} ${d.message}` };
}
