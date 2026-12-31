// What every client of the checker does: the configuration, the snapshots and the module graph as requests in JSON.

import type { ModuleKey, Sha256Hex } from "../../hir/ids.ts";
import type { TreeSeg } from "../../hir/tree/segment.ts";
import type { FileRole, FrontendDiag } from "../base.ts";
import { posixNormalize, type ProjectSpec, type ParsedConfig } from "../spec/module-keys.ts";
import { platformConditions, type TargetOs } from "../../util/target.ts";

export type SnapshotId = number;

export function asSnapshotId(id: number): SnapshotId {
  return id | 0;
}

/** The checker names a project by this number in every request; its `id` is only a label. */
export type ProjectHandle = number;

export interface ProjectResponse {
  readonly id: string;
  readonly handle: ProjectHandle;
  readonly configFileName?: string | undefined;
  readonly currentDirectory?: string | undefined;
}

export interface SnapshotResponse {
  readonly snapshot: SnapshotId;
  readonly projects?: readonly ProjectResponse[] | undefined;
  readonly operation?: {
    readonly createdPrograms?: readonly string[] | undefined;
  } | undefined;
}

export interface FileNotifications {
  readonly changed?: readonly string[] | undefined;
  readonly deleted?: readonly string[] | undefined;
}

/** A wave of independent modules (one lithEmitTir request): the checker computes them concurrently; the response has one frame per module in this order. */
export interface LithEmitTirReq {
  readonly snapshot: SnapshotId;
  readonly project: ProjectHandle;
  readonly modules: readonly LithEmitTirModuleReq[];
  /**
   * File path -> ModuleKey (named by spec/module-keys.ts) of all modules of this round's module graph (lithModuleGraph), and the std package root: the checker writes DefKeys for cross-module imports and lib globals from them
   * without resolving packages again. One copy per request, not per module.
   */
  readonly moduleKeys?: Readonly<Record<string, ModuleKey>> | undefined;
  readonly stdRoot?: string | undefined;
}

export interface LithEmitTirModuleReq {
  readonly file: string;
  readonly moduleKey: ModuleKey;
  readonly role: FileRole;
  readonly allowTopLevelAwait: boolean;
  readonly assets?: readonly { readonly specifier: string; readonly uri: string }[] | undefined;
  /** Optional UTF-8 line start table of the original source */
  readonly origLineStarts?: Uint32Array | undefined;
  /** Optional original source UTF-8 bytes (for exact 1-based columns in Unicode code points) */
  readonly origBytes?: Uint8Array | undefined;
}

/** `sourceHash`: SHA-256 of the source text the checker compiled. */
export type LithEmitTirRes =
  | {
      readonly ok: true;
      readonly declHash: Sha256Hex;
      readonly sourceHash: Sha256Hex;
      readonly externalDeps: readonly ModuleKey[];
      readonly tirSeg: TreeSeg;
    }
  | {
      readonly ok: false;
      /** Undefined when the checker failed and so has no answer about any text */
      readonly sourceHash: Sha256Hex | undefined;
      readonly diagnostics: readonly FrontendDiag[];
    };

export interface TirClient {
  /** `lithConfig`: the checker parses tsconfig.json (extends, files / include / exclude, options) and the lib reference closure; the front end does not read the config itself */
  projectConfig(req: LithConfigReq): Promise<ParsedConfig>;
  syncSnapshot(spec: ProjectSpec, changedFiles?: readonly string[], deletedFiles?: readonly string[]): Promise<SnapshotId>;
  /** `lithModuleGraph`: the whole import graph reachable from the root files (one request), each import with the source file the program of the checker resolved */
  moduleGraph(req: LithModuleGraphReq): Promise<LithModuleGraphRes>;
  /** `getSourceFileNames`: all source files of the program of the checker */
  sourceFileNames(snapshot: SnapshotId, project: ProjectHandle): Promise<readonly string[]>;
  /** `lithEmitTir`: a wave of modules; results in the order of `req.modules`. */
  emitModulesTir(req: LithEmitTirReq): Promise<LithEmitTirRes[]>;
  /** What the last syncSnapshot made: the snapshot, and the project in it every request names. */
  readonly currentSnapshot: SnapshotId | undefined;
  readonly currentProject: ProjectHandle | undefined;
  /** The next syncSnapshot after releasing the current one builds the program anew. */
  releaseSnapshot(snapshot: SnapshotId): Promise<void>;
  /** Also closes the transport. */
  close(): Promise<void>;
}

export interface LithConfigReq {
  /** Omitted without tsconfig.json (only the lib closure is computed) */
  readonly tsconfigPath?: string | undefined;
  /** std lib directory and the value used when the config has no `lib` (file names in the checker's lib table) */
  readonly libDir: string;
  readonly defaultLibs: readonly string[];
}

export interface LithModuleGraphReq {
  readonly snapshot: SnapshotId;
  readonly project: ProjectHandle;
  readonly roots: readonly string[];
}

export interface LithModuleImport {
  readonly specifier: string;
  /** TypeScript module edges, including a static Worker URL. */
  readonly kind: "import" | "reexport" | "dynamic" | "worker";
  /** UTF-8 range from the import / export keyword to the end of the specifier */
  readonly pos: number;
  readonly end: number;
  /** Program source file the checker resolved; "" if unresolved */
  readonly target: string;
  /** The request needs code that exists only as JavaScript: the .js or .d.ts file that shows it */
  readonly noSource?: string | undefined;
  /** `with { type: "macro" }` */
  readonly macro?: boolean;
}

export interface LithModuleGraphRes {
  /** File existence as observed by the checker, including unsuccessful probes. */
  readonly probes?: readonly { readonly path: string; readonly found: boolean }[];
  /** `sourceHash`: SHA-256 of the source text the program of the checker holds; "" when `found` is false. `withoutCode`: the program has only the types of this macro file */
  readonly files: readonly { readonly file: string; readonly found: boolean; readonly sourceHash: Sha256Hex; readonly withoutCode?: boolean; readonly imports: readonly LithModuleImport[] }[];
  /** The files imported `with { type: "macro" }` and the names they export, both sorted. */
  readonly macros: readonly { readonly file: string; readonly exports: readonly string[] }[];
  /**
   * All files (sorted) whose declarations reach other files without import: scripts, module augmentations (including `declare global`), pattern ambient modules and UMD
   * `export as namespace` (the four sources the checker merges in initializeChecker). A module's TIR may depend on them without importing them,
   * so the L1 key includes their contents (ambientSurfaceHash in session.ts).
   */
  readonly ambientFiles: readonly { readonly file: string; readonly sourceHash: Sha256Hex }[];
}

export interface TirClientOptions {
  readonly targetOs?: TargetOs | undefined;
  /** The program is made of macros (driver/workers/macro-worker-program.ts): it gets their code, any other program only their types. */
  readonly macroProgram?: boolean | undefined;
}

function buildRootFilesFromSpec(spec: ProjectSpec): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < spec.libFiles.length; i++) {
    const f = spec.libFiles[i];
    if (f !== undefined && !seen.has(f)) {
      seen.add(f);
      out.push(f);
    }
  }
  for (let i = 0; i < spec.stdGlobalFiles.length; i++) {
    const f = spec.stdGlobalFiles[i];
    if (f !== undefined && !seen.has(f)) {
      seen.add(f);
      out.push(f);
    }
  }
  for (let i = 0; i < spec.entryFiles.length; i++) {
    const f = spec.entryFiles[i];
    if (f !== undefined && !seen.has(f)) {
      seen.add(f);
      out.push(f);
    }
  }
  // std's entry module: the whole std package in the checker's program, so the declaration table can resolve every exported binding
  if (spec.stdEntryFile !== undefined && !seen.has(spec.stdEntryFile)) {
    seen.add(spec.stdEntryFile);
    out.push(spec.stdEntryFile);
  }
  return out;
}

/** `ModuleKind.ESNext` as the checker numbers it */
const ES_NEXT_MODULE = 99;

// The options are the checker's own parse of the project's tsconfig (lithConfig, already in the API form createSnapshot takes:
// enum values are numbers, paths absolute) or the built-in defaults. Nothing about checking is forced here: the
// required checker options are asserted at start-up instead (spec/required-options.ts, TSS0003), so the IDE's
// the checker and lith check the same program. `lib` is not passed: std's lib files are root files and noLib is set.
function buildCompilerOptionsPayload(
  options: Readonly<Record<string, unknown>>,
  hasExplicitLibs: boolean,
  platformFiles: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(options)) if (k !== "lib") out[k] = options[k];
  if (hasExplicitLibs && out["noLib"] === undefined) out["noLib"] = true;
  // The program is compiled for the native host: package.json `imports` / `exports` resolve with the `lith` condition
  // first (a host seam such as packages/llvm's `#ffi` → its `lith:ffi` implementation). Without
  // it the `types` condition would pick the seam's declaration file, which has no body to link.
  const conditions = (out["customConditions"] as readonly string[] | undefined) ?? [];
  if (!conditions.includes("lith")) out["customConditions"] = ["lith", ...conditions];
  // lith links ES modules whatever `module` says about emitting, and TypeScript refuses import attributes under its older values.
  // The Node values accept them and also choose how names resolve, so they stay.
  const module = out["module"] as number | undefined;
  if (module === undefined || module < ES_NEXT_MODULE) out["module"] = ES_NEXT_MODULE;
  // `lith:*` platform specifiers resolve through the platform module table: the checker learns the mapping as `paths`.
  if (platformFiles.size > 0) {
    const paths: Record<string, unknown> = { ...((out["paths"] as Record<string, unknown> | undefined) ?? {}) };
    for (const spec of Array.from(platformFiles.keys()).sort()) {
      if (paths[spec] === undefined) paths[spec] = [platformFiles.get(spec)!];
    }
    out["paths"] = paths;
  }
  return out;
}

/** Structure key of a snapshot: root files and compile options passed to the checker; any change needs createSnapshot (--watch edits tsconfig, include gains or loses files) */
function computeSpecStructureKey(spec: ProjectSpec, rootFiles: readonly string[]): string {
  const options = JSON.stringify(buildCompilerOptionsPayload(spec.compilerOptions, spec.libFiles.length > 0, spec.platformFiles));
  return `${spec.projectRoot}\0${spec.tsconfigPath ?? ""}\0${rootFiles.join("\0")}\0${options}`;
}

function normalizeChangedFiles(changedFiles: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const f of changedFiles ?? []) {
    if (f.length === 0) continue;
    const norm = posixNormalize(f);
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

/** The configuration, the snapshots and the graph. A checker answers these requests in JSON, wherever it runs. */
export abstract class SnapshotClient implements TirClient {
  private readonly targetOs: TargetOs | undefined;
  private activeSnapshot: SnapshotId | undefined = undefined;
  private activeProject: ProjectHandle | undefined = undefined;
  private activeSpecKey: string | undefined = undefined;

  constructor(opts?: TirClientOptions) {
    this.targetOs = opts?.targetOs;
  }

  get currentSnapshot(): SnapshotId | undefined {
    return this.activeSnapshot;
  }

  get currentProject(): ProjectHandle | undefined {
    return this.activeProject;
  }

  protected abstract request<T>(method: string, params: unknown): Promise<T>;
  abstract emitModulesTir(req: LithEmitTirReq): Promise<LithEmitTirRes[]>;
  protected abstract closeChecker(): Promise<void>;

  async projectConfig(req: LithConfigReq): Promise<ParsedConfig> {
    const res = await this.request<{
      configFile?: string;
      configFiles?: string[];
      libFiles: string[];
      fileNames: string[];
      options?: Record<string, unknown>;
      errors: { code: string; message: string; file: string; pos: number; end: number }[];
      spans: Record<string, [number, number]>;
    }>("lithConfig", {
      ...(req.tsconfigPath !== undefined ? { file: req.tsconfigPath } : {}),
      libDir: req.libDir,
      defaultLibs: req.defaultLibs,
    });
    // Install before projectConfigHash and snapshot construction so cached imports cannot cross targets.
    // No tsconfig.json: the checker returns no options and that state stays visible (TSS0003 is asserted only on a config file);
    // the platform conditions travel separately so the built-in default config gets them too.
    const conditions = platformConditions(this.targetOs, (res.options?.["customConditions"] as readonly string[] | undefined) ?? []);
    const options = res.options === undefined ? undefined : { ...res.options, customConditions: conditions };
    return {
      configFile: res.configFile ?? "",
      configFiles: res.configFiles,
      libFiles: res.libFiles,
      fileNames: res.fileNames,
      options,
      conditions,
      // a diagnostic about the configuration as a whole (no position) has pos -1: the start of the file
      errors: res.errors.map((e) => ({ code: e.code, message: e.message, file: e.file, utf8Pos: Math.max(0, e.pos), utf8End: Math.max(0, e.pos, e.end) })),
      spans: res.spans,
    };
  }

  async moduleGraph(req: LithModuleGraphReq): Promise<LithModuleGraphRes> {
    return this.request<LithModuleGraphRes>("lithModuleGraph", { snapshot: req.snapshot, project: req.project, roots: req.roots });
  }

  async sourceFileNames(snapshot: SnapshotId, project: ProjectHandle): Promise<readonly string[]> {
    return this.request<string[]>("getSourceFileNames", { snapshot, project });
  }

  /** Creates the first the checker snapshot */
  async createSnapshot(spec: ProjectSpec): Promise<SnapshotId> {
    const rootFiles = buildRootFilesFromSpec(spec);
    const compilerOptions = buildCompilerOptionsPayload(spec.compilerOptions, spec.libFiles.length > 0, spec.platformFiles);
    const params = { createPrograms: [{ rootFiles, compilerOptions }] };
    const data = await this.request<SnapshotResponse>("createSnapshot", params);
    const snapId = asSnapshotId(data.snapshot);
    const created = data.operation?.createdPrograms?.[0];
    const project = data.projects?.find((p) => p.id === created) ?? data.projects?.[0];
    if (project === undefined) throw new Error("createSnapshot answered no project");

    const previous = this.activeSnapshot;
    this.activeSnapshot = snapId;
    this.activeProject = project.handle;
    this.activeSpecKey = computeSpecStructureKey(spec, rootFiles);
    if (previous !== undefined) await this.request<unknown>("release", { snapshot: previous });
    return snapId;
  }

  /** Sends an incremental `updateSnapshot` (change notification) on the active snapshot */
  async updateSnapshot(
    changedFiles?: readonly string[],
    deletedFiles?: readonly string[],
  ): Promise<SnapshotId> {
    if (this.activeSnapshot === undefined) {
      throw new Error("updateSnapshot called before createSnapshot");
    }

    const baseSnapshot = this.activeSnapshot;
    const effectiveChanged = normalizeChangedFiles(changedFiles);
    const effectiveDeleted: string[] = [];
    if (deletedFiles !== undefined) {
      for (let i = 0; i < deletedFiles.length; i++) {
        const d = deletedFiles[i];
        if (d !== undefined && d.length > 0) effectiveDeleted.push(posixNormalize(d));
      }
    }

    const hasNotifications = effectiveChanged.length > 0 || effectiveDeleted.length > 0;

    const changes: {
      fileNotifications?: FileNotifications;
      ensurePrograms: boolean;
    } = {
      ensurePrograms: true,
    };

    if (hasNotifications) {
      changes.fileNotifications = {
        ...(effectiveChanged.length > 0 ? { changed: effectiveChanged } : {}),
        ...(effectiveDeleted.length > 0 ? { deleted: effectiveDeleted } : {}),
      };
    }

    const data = await this.request<SnapshotResponse>("updateSnapshot", {
      snapshot: baseSnapshot,
      changes,
    });
    const nextSnapshot = asSnapshotId(data.snapshot);
    if (data.projects !== undefined && data.projects.length > 0) {
      const firstProj = data.projects[0]?.handle;
      if (firstProj !== undefined) {
        this.activeProject = firstProj;
      }
    }

    this.activeSnapshot = nextSnapshot;
    // The server keeps every snapshot it answered until the client releases it; the same number again holds one more ref.
    await this.request<unknown>("release", { snapshot: baseSnapshot });
    return nextSnapshot;
  }

  /**
   * Syncs the project snapshot (the standard entry of `TirClient`):
   * `createSnapshot` on the first build or when root files or compile options change, otherwise the incremental `updateSnapshot` (changes and deletions).
   */
  async syncSnapshot(spec: ProjectSpec, changedFiles?: readonly string[], deletedFiles?: readonly string[]): Promise<SnapshotId> {
    const rootFiles = buildRootFilesFromSpec(spec);
    const specKey = computeSpecStructureKey(spec, rootFiles);
    if (this.activeSnapshot === undefined || this.activeSpecKey !== specKey) {
      return this.createSnapshot(spec);
    }
    return this.updateSnapshot(changedFiles, deletedFiles);
  }

  /** Tells the checker to release a snapshot reference */
  async releaseSnapshot(snapshot: SnapshotId): Promise<void> {
    await this.request<unknown>("release", { snapshot });
    if (this.activeSnapshot === snapshot) {
      this.activeSnapshot = undefined;
      this.activeSpecKey = undefined;
    }
  }

  async close(): Promise<void> {
    this.activeSnapshot = undefined;
    this.activeProject = undefined;
    this.activeSpecKey = undefined;
    await this.closeChecker();
  }
}

