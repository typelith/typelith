// Part of FrontendSession: public type contracts.

import { TreeSeg, type DefKey, type CompilerCacheVersion, type Sha256Hex, type ModuleKey } from "../hir/index.ts";
import type { SubtypeDivergence } from "../hir/verify/verify.ts";
import { AssembledProgram, ProgramIndex, type AssembleProgramOptions } from "./assemble/program.ts";
import type { FileChange, FileRole, FrontendDiag } from "./base.ts";
import type { T4DesugarHelpers } from "./passes/t4/t4-loops.ts";
import type { T5BindOptions } from "./passes/t5/t5-calls.ts";
import type { PlatformConstValue } from "./worker/compile-module.ts";
import { ModuleKeys, type PackageOptions } from "./spec/module-keys.ts";
import { StdIndex } from "./assemble/stdlib.ts";
import type { NativeReachability } from "./assemble/reachability.ts";

export const DEFAULT_CHECKER_VERSION = "lith-tir-v1" as const;

export interface FrontendCompileStats {
  readonly totalModules: number;
  readonly tirCacheHits: number;
  readonly hirCacheHits: number;
  readonly checkerEmittedModules: number;
  readonly workerCompiledModules: number;
  readonly earlyCutoffSavedModules: number;
}

export interface ResourceEdge {
  readonly owner: ModuleKey | undefined;
  readonly logical: string;
  readonly path: string;
  readonly digest: string;
  readonly configFiles: readonly string[];
  readonly missingCandidateDirs: readonly string[];
}

export interface DependencySnapshot {
  readonly resources?: readonly ResourceEdge[];

  readonly watchedFiles: ReadonlySet<string>;
  readonly missingCandidateDirs: ReadonlySet<string>;
  /** The missing files behind missingCandidateDirs (TrackingReadonlyFs.missingCandidates). */
  readonly missingCandidates: ReadonlySet<string>;
  readonly macroInputs: ReadonlySet<string>;
  readonly warnings: readonly FrontendDiag[];
  readonly diagnostics: readonly FrontendDiag[];
}

export interface FrontendSuccessOutput {
  readonly executedModules?: ReadonlySet<ModuleKey> | undefined;
  /** User modules: source file and the root of the package that owns it (where its lith-native.json lives). */
  readonly moduleFiles?: ReadonlyMap<ModuleKey, { readonly file: string; readonly packageDir: string | undefined }>;
  readonly workerTargets?: ReadonlyMap<ModuleKey, readonly ModuleKey[]>;
  readonly assets?: ReadonlyMap<string, string> | undefined;
  readonly ok: true;
  readonly diagnostics: readonly FrontendDiag[];
  /** Replayed on memory and disk hits. */
  readonly warnings: readonly FrontendDiag[];
  /**
   * Whole-program skeleton, built once from the HIR segments after all modules pass t6. `program.types.toGlobalType(mod, t)` gives a ProgramTypeId for every
   * LocalTypeId that appears in an HIR segment; the declaration table includes declarations synthesized by t3..t6.
   */
  readonly program: AssembledProgram;
  readonly index?: ProgramIndex;
  /** When the program closure contains std: the std annotation table (`index.lang` is the language item table of the backend's `call(DefKey)`) and the std modules of the module graph */
  readonly std?: { readonly index: StdIndex; readonly modules: readonly ModuleKey[] } | undefined;
  /** Sealed raw TIR segments (deterministic module order) */
  readonly tirModules: ReadonlyMap<ModuleKey, TreeSeg>;
  /** Sealed HIR segments (deterministic module order) */
  readonly hirModules: ReadonlyMap<ModuleKey, TreeSeg>;
  /** Raw UTF-8 source bytes of each module (for M5 to compute DWARF UTF-16 columns at compile time without a second disk read). */
  readonly sourceBytes?: ReadonlyMap<ModuleKey, Uint8Array> | undefined;
  /** Modules whose TIR and HIR were not recomputed this round; M1 reuses their MIR₁ without lowering */
  readonly reusedModules: ReadonlySet<ModuleKey>;
  /** Project files read by macros (macroInputs of each module's HIR and by finalize): `lith watch` watches them with the sources */
  readonly macroInputs: ReadonlySet<string>;
  /** Divergences between the checker and the Lean Subtype per origin node, collected under --verify-full */
  readonly subtypeDivergences: readonly SubtypeDivergence[];
  /** Segment cache and early-cutoff statistics */
  readonly stats: FrontendCompileStats;
}

export interface FrontendFailureOutput {
  readonly ok: false;
  /** User-facing diagnostics, sorted and deduplicated by (file, line, col, code, message) */
  readonly diagnostics: readonly FrontendDiag[];
  /** Assembly index (present when the Worker stage failed) */
  readonly program: ProgramIndex | undefined;
  readonly tirModules: ReadonlyMap<ModuleKey, TreeSeg>;
  readonly hirModules: ReadonlyMap<ModuleKey, TreeSeg>;
  readonly reusedModules: ReadonlySet<ModuleKey>;
  readonly subtypeDivergences: readonly SubtypeDivergence[];
  readonly stats: FrontendCompileStats;
}

export type FrontendOutput = FrontendSuccessOutput | FrontendFailureOutput;

export interface CompileOptions {
  readonly changes?: readonly FileChange[] | undefined;
  readonly verifyFull?: boolean | undefined;
  readonly verifyIncremental?: boolean | undefined;
  readonly platformConsts?: ReadonlyMap<DefKey | string, PlatformConstValue> | undefined;
}

export interface FrontendSessionOptions {
  /** Optional phase observer; the driver owns clocks and reporting. */
  readonly onPhase?: ((phase: string) => void) | undefined;
  /** Files that would change the project if they came to exist: a round watches for them. */
  readonly projectManifests?: readonly string[] | undefined;
  /** Defer non-blocking Tier-0 disk writes off the hot-swap critical path (flush on idle / flushCache / dispose). */
  readonly deferCacheWrites?: boolean | undefined;
  readonly verifyFull?: boolean | undefined;
  readonly verifyIncremental?: boolean | undefined;
  readonly checkerVersion?: string | undefined;
  readonly compilerHirVersion?: CompilerCacheVersion | undefined;
  readonly macroImplHash?: Sha256Hex | undefined;
  readonly macroRegistry?: ReadonlySet<DefKey> | undefined;
  readonly macroDecorators?: readonly string[] | undefined;
  readonly macroImportTriggers?: ReadonlySet<DefKey> | undefined;
  readonly macroOptions?: Readonly<Record<string, unknown>> | ((macroId: DefKey) => unknown) | undefined;
  readonly maxMacroDepth?: number | undefined;
  /** Macros that each round chooses by its modules; takes the place of the five options of MacroEnvironment. */
  readonly macroSource?: MacroSource | undefined;
  readonly platformConsts?: ReadonlyMap<DefKey | string, PlatformConstValue> | undefined;
  readonly packageOptions?: PackageOptions | undefined;
  readonly assembleOptions?: AssembleProgramOptions | undefined;
  readonly t4Helpers?: T4DesugarHelpers | undefined;
  readonly t5Options?: T5BindOptions | undefined;
  readonly sharedBuffers?: boolean | undefined;
  readonly nativeReachability?: (program: AssembledProgram, lib: StdIndex["lib"]) => NativeReachability;
  /** Lower against the complete cached std declaration universe, then retain real HIR reachability. */
  readonly stdClosure?: boolean | undefined;
}

export interface StaticAsset {
  readonly logical: string;
  readonly inputs: readonly string[];
  readonly specifier: string;
  readonly uri: string;
  readonly path: string;
}

export interface ResolvedModuleRecord {
  readonly assets?: readonly StaticAsset[] | undefined;
  readonly logicalPath: string;
  readonly moduleKey: ModuleKey;
  readonly filePath: string;
  readonly role: FileRole;
  readonly allowTopLevelAwait: boolean;
  readonly resolutionHash?: Sha256Hex;
  readonly rawSourceHash: Sha256Hex;
  readonly origBytes: Uint8Array;
  readonly origLineStarts: Uint32Array;
  readonly staticDeps: readonly ModuleKey[];
  readonly reExportDeps: readonly ModuleKey[];
  readonly workerDeps: readonly ModuleKey[];
}

export interface ModuleGraphResult {
  readonly keys: ModuleKeys;
  readonly modules: readonly ResolvedModuleRecord[];
  readonly byModuleKey: ReadonlyMap<ModuleKey, ResolvedModuleRecord>;
  readonly diagnostics: readonly FrontendDiag[];
  /** Files of the program of the checker whose declarations reach other files without import (ambientFiles of lithModuleGraph; normalized paths, sorted) */
  readonly ambientFiles: readonly string[];
  /** Files whose text in the checker's program is not what the session read (path -> the checker's hash): the round must not go on. */
  readonly staleSources: ReadonlyMap<string, Sha256Hex>;
}

/** What the macros of a round are to its session. */
export type MacroEnvironment = Pick<FrontendSessionOptions, "macroImplHash" | "macroRegistry" | "macroDecorators" | "macroImportTriggers" | "macroOptions">;

export interface MacroSource {
  /** Every trigger of a declared macro package: what the module graph needs before it is known which are used. */
  readonly triggers: ReadonlySet<DefKey>;
  /** The environment for a program of these modules; empty when it can use no macro. */
  environment(modules: readonly ModuleKey[]): Promise<MacroEnvironment>;
}
