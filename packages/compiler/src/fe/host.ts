import type { HirMetadata } from "./base.ts";
// @typelith/compiler/fe host seam contract (file system, the checker channel, cache, worker pool, typed macros) and built-in deterministic in-memory / serial implementations (no node:*, no mutable module state)

import type { AlignedBuffer8, DefKey, Sha256Hex, ModuleKey } from "../hir/ids.ts";
import type { CollectionEntry } from "../hir/tree/segment.ts";
import type { TirClient } from "./checker/snapshot-client.ts";
import type { StdIndexWire } from "./assemble/stdlib.ts";
import type { MacroInput } from "./macro-input.ts";
import {
  COMPILER_HIR_VERSION,
  type FileChange,
  type FileRole,
  type FrontendDiag,
  type RawDiag,
  type ReadonlyFileSystem,
} from "./base.ts";

export { COMPILER_HIR_VERSION };
export type { AlignedBuffer8, FileChange, FileRole, FrontendDiag, RawDiag, ReadonlyFileSystem };

// ---- Seam 3: symmetric TIR / HIR segment cache owned by the driver ----

export interface TirCacheEntry {
  /** Hash of the whole exported semantic surface after checker inference (inferred return types, private field layout, pass-through hashes of re-exports) */
  readonly declHash: Sha256Hex;
  /** External modules this module references */
  readonly externalDeps: readonly ModuleKey[];
  /** 8-byte aligned sealed raw "LTRE" TIR segment */
  readonly ltre: AlignedBuffer8;
}

export interface HirSegmentEntry extends HirMetadata {
  /** External modules t2-macro read through TypeQueries (tracked for declHash-based invalidation) */
  readonly macroDeps: readonly ModuleKey[];
  /** Project files the macro expansion of this module read, with content hashes (paths are listed in hirDeps; re-read on lookup, the hash enters the full key; empty for std and macro-free modules) */
  readonly macroInputs: readonly MacroInput[];
  /** 8-byte aligned sealed "LTRE" HIR segment */
  readonly ltre: AlignedBuffer8;
}

/** The base key can locate an index of what lowering discovered: implicit std and macro dependencies, and the files macros read. */
export interface HirDepsIndex {
  readonly discoveredDeps: readonly ModuleKey[];
  /** Those of them that macros queried */
  readonly macroDeps: readonly ModuleKey[];
  readonly macroInputs: readonly string[];
}
export type HirCacheEntry = HirSegmentEntry | HirDepsIndex;

export function snapshotHirRecord(entry: HirCacheEntry): HirCacheEntry {
  return "discoveredDeps" in entry ? { discoveredDeps: entry.discoveredDeps.slice(), macroDeps: entry.macroDeps.slice(), macroInputs: entry.macroInputs.slice() }
    : { ...entry, macroDeps: entry.macroDeps.slice(), macroInputs: entry.macroInputs.slice() };
}

export interface FrontendCacheStore {
  /** validityKey covers the checker and subset rule versions + post-m0 source hash + ModuleKey + role + declHashes of sorted externalDeps */
  getTir(validityKey: Sha256Hex): Promise<TirCacheEntry | undefined>;
  /** The driver writes in the background or in memory; does not block the compile hot path */
  putTir(validityKey: Sha256Hex, entry: TirCacheEntry): void;
  /** hirKey covers COMPILER_HIR_VERSION + TIR contentHash + declHashes of sorted (externalDeps ∪ import cycle partners ∪ macroDeps ∪ stdDeps) + macroDeps evaluated before this module + hashes of files macros read + macro implementation hash */
  getHir(hirKey: Sha256Hex, base?: boolean): Promise<HirCacheEntry | undefined>;
  putHir(hirKey: Sha256Hex, entry: HirCacheEntry): void;
}

/**
 * In-memory deterministic cache with no external dependency (for unit tests, benchmarks and early self-hosting).
 * All state is per instance; dependency arrays are copied on write so later mutation cannot poison the cache.
 */
export class InMemoryFrontendCacheStore implements FrontendCacheStore {
  private readonly tirEntries = new Map<Sha256Hex, TirCacheEntry>();
  private readonly hirEntries = new Map<Sha256Hex, HirCacheEntry>();

  get tirSize(): number {
    return this.tirEntries.size;
  }

  getTir(validityKey: Sha256Hex): Promise<TirCacheEntry | undefined> {
    return Promise.resolve(this.tirEntries.get(validityKey));
  }

  putTir(validityKey: Sha256Hex, entry: TirCacheEntry): void {
    this.tirEntries.set(validityKey, {
      declHash: entry.declHash,
      externalDeps: entry.externalDeps.slice(),
      ltre: entry.ltre,
    });
  }

  getHir(hirKey: Sha256Hex): Promise<HirCacheEntry | undefined> {
    return Promise.resolve(this.hirEntries.get(hirKey));
  }

  putHir(hirKey: Sha256Hex, entry: HirCacheEntry): void {
    this.hirEntries.set(hirKey, snapshotHirRecord(entry));
  }

  clear(): void {
    this.tirEntries.clear();
    this.hirEntries.clear();
  }
}

// ---- Seam 4: Web Worker pool and a deterministic synchronous serial implementation ----

export interface WorkerModulePayload {
  readonly moduleKey: ModuleKey;
  readonly tirBacking: AlignedBuffer8;
  /** Assembly index (ProgramIndex.sharedBacking: declaration table and class headers) */
  readonly programBacking: AlignedBuffer8;
  /** TIR segment bytes of all modules: a Worker decodes on demand and imports foreign types from them */
  readonly moduleTirBackings: ReadonlyMap<ModuleKey, AlignedBuffer8>;
  readonly verifyFull: boolean;
}

export type WorkerModuleReply =
  | {
      readonly ok: true;
      readonly hirBacking: AlignedBuffer8;
      readonly macroDeps: readonly ModuleKey[];
      /** Project files read by the macro expansion of this module (ExpandedModuleEnvelope.inputs) */
      readonly macroInputs: readonly MacroInput[];
    }
  | {
      readonly ok: false;
      readonly diagnostics: readonly FrontendDiag[];
      /** What the failed module's macros read: creating or fixing one of these files may repair it. Absent: no macro ran. */
      readonly macroInputs?: readonly MacroInput[] | undefined;
    };

export type WorkerTaskHandler<TPayload, TReply> = (
  task: TPayload,
  index: number,
) => TReply | Promise<TReply>;

/**
 * Environment of one dispatch of module compiles (wire form of WorkerHandlerEnv, converted in fe/worker-env.ts): structured-clonable data only,
 * restored in the Worker and passed to executeWorkerModulePayload. Function-valued options (t4Helpers, t5Options) cannot cross threads; the
 * session reports an ICE for them with a non-inline pool. The typed macro runner belongs to the pool (assembled by the pool's host, not sent with tasks); `macroRunner` says which kind the session uses.
 */
export interface WorkerEnvWire {
  /** Typed macro runner of the session host: "noop" for NoopMacroRunner, else "host" (the pool needs an equivalent runner or reports an ICE; it must not run as Noop). */
  readonly macroRunner: "noop" | "host";
  readonly macroRegistry?: readonly DefKey[] | undefined;
  readonly importTriggers?: readonly DefKey[] | undefined;
  readonly maxMacroDepth?: number | undefined;
  readonly platformConsts?: ReadonlyMap<DefKey | string, boolean | number | string> | undefined;
  readonly stdBind?: { readonly libModules: readonly ModuleKey[]; readonly index: StdIndexWire } | undefined;
  readonly libModules?: readonly ModuleKey[] | undefined;
  readonly sharedHir?: boolean | undefined;
}

/** The program a batch's macros see: the assembled index and every module's TIR (SharedArrayBuffer-backed). */
export interface MacroBatch {
  readonly stdBind?: WorkerEnvWire["stdBind"];
  readonly programBacking: AlignedBuffer8;
  readonly moduleTirBackings: ReadonlyMap<ModuleKey, AlignedBuffer8>;
}

/** One finalized synthetic prelude module (`<pkg>:$finalize`) produced by a macro package's `finalize(ctx)`. */
export interface MacroFinalizeSegment {
  readonly moduleKey: ModuleKey;
  readonly tirBacking: AlignedBuffer8;
}

export type MacroFinalizeReply =
  | {
      readonly kind: "finalize";
      readonly ok: true;
      /** Project files the finalizers read (`MacroProject.readText`): watched, not cached (finalize runs every round). */
      readonly inputs: readonly MacroInput[];
      readonly modules: readonly MacroFinalizeSegment[];
      /** Assets the finalizers registered (`MacroProject.readAsset`): `asset://` URI and the file's physical path. */
      readonly assets: readonly (readonly [string, string])[];
    }
  | {
      readonly kind: "finalize";
      readonly ok: false;
      readonly diagnostics: readonly RawDiag[];
      readonly inputs: readonly MacroInput[];
    };

export interface WorkerPool<TPayload = WorkerModulePayload, TReply = WorkerModuleReply> {
  /**
   * Maps module compile tasks over the Web Worker pool (or the deterministic serial shim); results are in input order 0..N-1. `env` is the
   * environment shared by the batch (std bindings, platform constants, ...); the handler must compile with it, or output differs from serial.
   */
  mapModules(tasks: readonly TPayload[], env: WorkerEnvWire): Promise<readonly TReply[]>;
  /** Generic deterministic batch mapping (results in input order 0..N-1) */
  mapTasks?<TIn, TOut>(tasks: readonly TIn[], fn: WorkerTaskHandler<TIn, TOut>): Promise<readonly TOut[]>;
  /** True when the pool's MacroExpander hosts macro packages with `finalize(ctx)` entries. */
  readonly hasMacroFinalizers?: boolean;
  /** Run macro package `finalize(ctx)` hooks over gathered program collections in the pool's MacroExpander. */
  finalizeMacros?(batch: MacroBatch, collections: readonly CollectionEntry[]): Promise<MacroFinalizeReply>;
  /** Read a project file as the pool's macros would now (MacroExpander.readInput): validates recorded `macroInputs`. */
  readonly readMacroInput?: ((path: string) => MacroInput) | undefined;
  close?(): Promise<void>;
  /**
   * true: tasks run in order on the calling thread, so the handler may close over the in-memory environment of the session (including the assembly index) without WorkerEnvWire.
   * Absent or false: tasks run elsewhere and the environment can only travel as `env` of `mapModules`.
   */
  readonly sharesCallerEnv?: boolean;
}

/**
 * In-process serial WorkerPool with no thread overhead and fully deterministic:
 * runs tasks in index order `0 .. tasks.length - 1`; for unit tests, debugging replay and early self-hosting.
 */
export class InlineSerialWorkerPool<TPayload = WorkerModulePayload, TReply = WorkerModuleReply>
  implements WorkerPool<TPayload, TReply>
{
  private readonly moduleHandler: WorkerTaskHandler<TPayload, TReply> | undefined;

  private readonly between: (() => Promise<void> | undefined) | undefined;

  /** `between` runs before every task but the first: a caller whose thread has other work to do lets it in there. */
  constructor(moduleHandler?: WorkerTaskHandler<TPayload, TReply> | undefined, between?: () => Promise<void> | undefined) {
    this.moduleHandler = moduleHandler;
    this.between = between;
  }

  /** A serial pool without moduleHandler uses the caller's handler; one with it (tests) has a handler with its own environment and ignores `env`. */
  get sharesCallerEnv(): boolean {
    return this.moduleHandler === undefined;
  }

  /** Serial pool configured with moduleHandler (tests): the handler has its own environment; `env` is unused. */
  async mapModules(tasks: readonly TPayload[], _env?: WorkerEnvWire): Promise<readonly TReply[]> {
    if (tasks.length === 0) return [];
    const fn = this.moduleHandler;
    if (fn === undefined) {
      throw new Error("InlineSerialWorkerPool.mapModules called without a configured moduleHandler");
    }
    return this.mapTasks(tasks, fn);
  }

  async mapTasks<TIn, TOut>(tasks: readonly TIn[], fn: WorkerTaskHandler<TIn, TOut>): Promise<readonly TOut[]> {
    const out: TOut[] = [];
    for (let i = 0; i < tasks.length; i++) {
      const turn = i > 0 ? this.between?.() : undefined;
      if (turn !== undefined) await turn;
      out.push(await fn(tasks[i]!, i));
    }
    return out;
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

// ---- Seam 5: typed macro (t2-macro) runner ----

export type TypedMacroHandler<TContext = unknown> = (ctx: TContext) => void;

export interface MacroRunner<TContext = unknown> {
  expandTypedMacros(mod: ModuleKey, register: (macroId: DefKey, handler: TypedMacroHandler<TContext>) => void): void;
}

/** Identity no-op macro runner, the default for projects without macros and for unit tests */
export class NoopMacroRunner<TContext = unknown> implements MacroRunner<TContext> {
  expandTypedMacros(_mod: ModuleKey, _register: (macroId: DefKey, handler: TypedMacroHandler<TContext>) => void): void {
    // No macros to expand.
  }
}

// ---- Aggregate root of host seams: FrontendHost ----

export type RegExpValidator = (pattern: string, flags: string) => void;

export interface FrontendHost<
  TWorkerPayload = WorkerModulePayload,
  TWorkerReply = WorkerModuleReply,
  TContext = unknown,
> {
  readonly fs: ReadonlyFileSystem;
  /** Throws SyntaxError on invalid constant patterns. Functions stay local to each host. */
  readonly validateRegExp?: RegExpValidator | undefined;
  readonly checker: TirClient;
  readonly cache: FrontendCacheStore;
  readonly workers: WorkerPool<TWorkerPayload, TWorkerReply>;
  readonly macros: MacroRunner<TContext>;
}
