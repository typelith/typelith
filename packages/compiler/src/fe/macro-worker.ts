// @typelith/compiler/fe independent MacroWorker protocol and handler.
// Macros never run on the host compiler's isolate: the native lith links the project's macro packages into one
// closed-world program and runs it in 1..K Workers of their own (driver/workers/macro-worker-pool.ts); the Node host runs
// the same handler in process (InProcessMacroExpander). Messages cross isolates directly via `lith:worker`
// `postMessage`: the native cross-ProgramInfo `adopt_foreign` moves SharedArrayBuffer / TypedArray /
// Map / Array / Record / String values, with no FFI and no wire encoding.
//
// This module imports only HIR containers, `ProgramIndex`, `verifyTirSeg`, and `t2-macro` (never `t3..t6`,
// MIR, emit, or driver): it is what `macro_worker_main.ts` links.

import { makeDefKey, makeModuleKey, splitDefKey, type AlignedBuffer8, type DefKey, type ModuleKey } from "../hir/ids.ts";
import { WorkSeg, type CollectionEntry } from "../hir/tree/segment.ts";
import { MacroContractError, createTirFinalizeCtx, type MacroProject, type TirFinalizeContext, type TirMacroContext } from "../hir/macro/macro-api.ts";
import { verifyTirSeg } from "../hir/verify/verify.ts";
import { compactWorkSeg, decodeTreeSeg, encodeTreeSeg } from "../hir/wire/wire.ts";
import { StdIndex } from "./assemble/stdlib.ts";
import { ProgramIndex } from "./assemble/program.ts";
import { LocalProgramTypeContext } from "./assemble/type-import.ts";
import type { RawDiag } from "./base.ts";
import { verifyDiagsToRaw, TSS0011 } from "./diag.ts";
import type { MacroBatch, MacroFinalizeReply, MacroFinalizeSegment, MacroRunner, TypedMacroHandler } from "./host.ts";
import { EVERY_EXPORT, FINALIZE, finalizeDefinition, macroDefinition } from "../hir/macro/define.ts";
import { MacroTypeQueries, runT2Macro } from "./passes/t2/t2-macro.ts";
import { logicalMacroOptions, macroInputOf, MacroFileSnapshot, physicalMacroInput, macroInputPath, type MacroFileReader, type MacroInput } from "./macro-input.ts";
import { isPosixAbsolute, posixDirname, posixRelative } from "./spec/module-keys.ts";
import { resolveTextResource, assetUri, type ResourceReader } from "./spec/resources.ts";
import type { TargetOs } from "../util/target.ts";

export type { MacroBatch, MacroFileReader, MacroFinalizeReply, MacroFinalizeSegment };

/** A macro file as the macro program links it. */
export interface MacroEntry {
  /** The key of its module. */
  readonly name: string;
  /** The macros by the declaration that stands for each. */
  readonly macros: ReadonlyMap<DefKey, TypedMacroHandler<TirMacroContext>>;
  readonly finalize?: ((ctx: TirFinalizeContext) => void) | undefined;
}

/** The entry of the macro file `module`: what it exports, by name. */
export function fileEntry(module: string, exports: Readonly<Record<string, unknown>>): MacroEntry {
  const key = module as ModuleKey, finalize = exports[FINALIZE];
  return {
    name: module,
    finalize: finalize === undefined ? undefined : finalizeDefinition(finalize),
    macros: new Map(Object.entries(exports).filter(([name]) => name !== FINALIZE).map(([name, value]) => [makeDefKey(key, name), macroDefinition(name, value)] as const)),
  };
}

/** The project the build is for: the data half of `MacroProject` (TirMacroContext.project), from the driver. */
export interface MacroProjectInfo {
  readonly targetOs?: TargetOs | undefined;
  readonly dir: string;
  readonly dev: boolean;
  /** `MacroProject.inspect`. */
  readonly inspect?: boolean | undefined;
  readonly locales: readonly string[];
}

export interface MacroInitMessage {
  readonly kind: "init";
  readonly stdBind?: MacroBatch["stdBind"];
  readonly envId: number;
  readonly programBacking: AlignedBuffer8;
  readonly moduleTirBackings: ReadonlyMap<ModuleKey, AlignedBuffer8>;
  /** The project's per-macro options (`package.json` `"lith": { "macros" }`). */
  readonly optionsByMacro: ReadonlyMap<string, unknown>;
  /** Each macro package's directory, by name (TirMacroContext.packageDir). Sent, not linked in: a saved program serves any place. */
  readonly dirByMacro: ReadonlyMap<string, string>;
  readonly project: MacroProjectInfo;
  readonly maxDepth?: number | undefined;
}

export interface MacroExpandMessage {
  readonly kind: "expand";
  readonly envId: number;
  readonly moduleKey: ModuleKey;
  readonly file: string;
  readonly tirBacking: AlignedBuffer8;
}

export interface MacroFinalizeMessage {
  readonly kind: "finalize";
  readonly envId: number;
  readonly collections: readonly CollectionEntry[];
}

export type MacroMessage = MacroInitMessage | MacroExpandMessage | MacroFinalizeMessage;

/** Only the isolate transport needs correlation. An empty reply acknowledges init. */
export interface MacroRequest {
  readonly reqId: number;
  readonly message: MacroMessage;
}
export interface MacroResponse {
  readonly reqId: number;
  readonly reply: MacroReply | undefined;
}

export type ExpandedModuleEnvelope =
  | {
      readonly kind: "expand";
      readonly ok: true;
      readonly moduleKey: ModuleKey;
      /** Project files this module's macros read (`MacroProject.readText`) with the content they saw: inputs of its HIR. */
      readonly inputs: readonly MacroInput[];
      /** Expanded TIR segment (SharedArrayBuffer-backed); `t3..t6` run on the host's multi-core pool. */
      readonly tirBacking?: AlignedBuffer8;
      readonly unchanged?: true;
      readonly work?: WorkSeg;
      readonly collections: readonly CollectionEntry[];
      readonly macroDeps: readonly ModuleKey[];
      /** Number of macro expansions performed (0 = module had no matching calls). */
      readonly expandedCount: number;
      /** Types interned before the macros ran (`verifyTirSeg` validates types added after this). */
      readonly preMacroTypeCount: number;
      /** Warnings the module's macros reported (`ctx.reportWarning`): the same RawDiag transport as the failure's `diagnostics`, severity "warning". */
      readonly warnings: readonly RawDiag[];
    }
  | {
      readonly kind: "expand";
      readonly ok: false;
      readonly moduleKey: ModuleKey;
      readonly diagnostics: readonly RawDiag[];
      readonly inputs: readonly MacroInput[];
    };

export type MacroReply = ExpandedModuleEnvelope | MacroFinalizeReply;

/** What stands for all macros of `entries`. */
export function macroRegistryOf(entries: readonly { readonly name: string }[]): ReadonlySet<DefKey> {
  return new Set(entries.map((e) => makeDefKey(e.name as ModuleKey, EVERY_EXPORT)));
}

/** One MacroRunner over all linked macro packages (single register-callback interface). */
export function macroRunnerOf(entries: readonly MacroEntry[]): MacroRunner<TirMacroContext> {
  return {
    expandTypedMacros(_mod: ModuleKey, register: (macroId: DefKey, handler: TypedMacroHandler<TirMacroContext>) => void): void {
      for (const e of entries) for (const [key, macro] of e.macros) register(key, macro);
    },
    isFileMacro: (macroId) => entries.some((e) => e.macros.has(macroId)),
  };
}

interface ActiveMacroEnv {
  readonly stdBind: { libModules: Set<ModuleKey>; index: StdIndex } | undefined;
  readonly envId: number;
  readonly program: ProgramIndex;
  readonly runner: MacroRunner<TirMacroContext>;
  readonly optionsByMacro: ReadonlyMap<string, unknown>;
  readonly dirByMacro: ReadonlyMap<string, string>;
  readonly project: MacroProject;
  readonly files: MacroFileSnapshot;
  readonly maxDepth: number | undefined;
}

/**
 * Stateful handler inside one MacroWorker isolate (or in-process for the Node host):
 * caches the batch's `ProgramIndex` by `envId` so every module in a batch decodes it once.
 */
export class MacroWorkerState {
  private readonly entries: readonly MacroEntry[];
  readonly registry: ReadonlySet<DefKey>;
  private env: ActiveMacroEnv | undefined;
  private readonly readFile: MacroFileReader;
  /** Assets `MacroProject.readAsset` registered during the running finalize: URI → physical path. */
  private readonly assets = new Map<string, string>();
  private finalizing = false;

  constructor(entries: readonly MacroEntry[], readFile: MacroFileReader = () => undefined) {
    this.entries = entries;
    this.registry = macroRegistryOf(entries);
    this.readFile = readFile;
  }

  static of(entries: readonly MacroEntry[], readFile?: MacroFileReader): MacroWorkerState {
    return new MacroWorkerState(entries, readFile);
  }

  private projectOf(info: MacroProjectInfo, files: MacroFileSnapshot): MacroProject & ResourceReader {
    const read = (file: string): string | undefined => {
      const bytes = files.bytes("@app/" + posixRelative(info.dir, file), file);
      return bytes && new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes);
    };
    return {
      dir: "/@app",
      dev: info.dev,
      inspect: info.inspect === true,
      locales: info.locales,
      targetOs: info.targetOs,
      rooted: (path) => logicalMacroOptions(info.dir, isPosixAbsolute(path) ? path : "./" + path) as string,
      readText: path => read(physicalMacroInput(info.dir, macroInputPath(path))),
      resolveText: (specifier, from) => {
        const importer = physicalMacroInput(info.dir, macroInputPath(from));
        const hit = resolveTextResource(specifier, posixDirname(importer), read);
        return hit && { text: hit.text, path: logicalMacroOptions(info.dir, hit.path) as string };
      },
      readAsset: (path: string): { readonly uri: string; readonly bytes: Uint8Array } | undefined => {
        const logical = macroInputPath(path);
        const physical = physicalMacroInput(info.dir, logical);
        const bytes = files.bytes(logical, physical);
        if (bytes === undefined) return undefined;
        const uri = assetUri(logical);
        if (this.finalizing) this.assets.set(uri, physical);
        // The macro's own copy: a later read of the file must still see the snapshot.
        return { uri, bytes: bytes.slice() };
      },
    };
  }

  private envOf(envId: number): ActiveMacroEnv {
    if (this.env === undefined || this.env.envId !== envId) {
      throw new Error(`[ICE] MacroWorker received request for uninitialized envId ${envId}`);
    }
    return this.env;
  }

  respond(request: MacroRequest): MacroResponse {
    return { reqId: request.reqId, reply: this.handle(request.message) };
  }

  handle(message: MacroMessage): MacroReply | undefined {
    if (message.kind === "init") {
      const program = ProgramIndex.fromBacking(message.programBacking, message.moduleTirBackings);
      const files = new MacroFileSnapshot(this.readFile);
      this.env = {
        envId: message.envId,
        files,
        program,
        stdBind: message.stdBind && { libModules: new Set(message.stdBind.libModules), index: StdIndex.fromWire(message.stdBind.index) },
        runner: macroRunnerOf(this.entries),
        optionsByMacro: message.optionsByMacro,
        dirByMacro: message.dirByMacro,
        project: this.projectOf(message.project, files),
        maxDepth: message.maxDepth,
      };
      return undefined;
    }
    if (message.kind === "finalize") {
      return this.finalize(message);
    }
    return this.expand(message);
  }

  expand(message: MacroExpandMessage, local = false): ExpandedModuleEnvelope {
    const env = this.envOf(message.envId);
    const { moduleKey } = message;
    const work = WorkSeg.fromTir(decodeTreeSeg(message.tirBacking));
    const preMacroTypeCount = work.types.size;
    const macroOptions = (macroId: DefKey): unknown => env.optionsByMacro.get(splitDefKey(macroId).moduleKey);
    const r = runT2Macro({
      work,
      typeTable: work.types,
      program: env.program,
      stdBind: env.stdBind,
      macros: env.runner,
      macroRegistry: this.registry,
      macroOptions,
      macroPackageDir: macroId => env.dirByMacro.get(splitDefKey(macroId).moduleKey),
      project: env.project,
      maxDepth: env.maxDepth,
      file: message.file,
    });
    if (!r.ok) {
      return { kind: "expand", ok: false, moduleKey, diagnostics: r.rawDiagnostics, inputs: env.files.takeInputs() };
    }
    if (r.expandedCount > 0) {
      const verifyTable = work.types.clone();
      const tv = verifyTirSeg(work, {
        typeTable: verifyTable,
        typeCtx: new LocalProgramTypeContext(env.program, verifyTable, undefined, work),
        verifyFull: false,
        preMacroTypeCount,
      });
      if (!tv.ok) {
        return { kind: "expand", ok: false, moduleKey, diagnostics: verifyDiagsToRaw(tv.diagnostics, message.file, work), inputs: env.files.takeInputs() };
      }
    }
    return {
      kind: "expand",
      ok: true,
      moduleKey,
      ...(r.expandedCount === 0 ? { unchanged: true as const } : local ? { work } : { tirBacking: encodeTreeSeg(work, true) }),
      collections: work.collections(),
      macroDeps: r.macroDeps,
      expandedCount: r.expandedCount,
      preMacroTypeCount,
      inputs: env.files.takeInputs(),
      warnings: r.warnings,
    };
  }

  private finalize(message: MacroFinalizeMessage): MacroFinalizeReply {
    const env = this.envOf(message.envId);
    this.assets.clear();
    this.finalizing = true;
    let result: ReturnType<typeof runMacroFinalizeBatch>;
    try {
      result = runMacroFinalizeBatch(
        this.entries.map(e => ({ name: e.name, finalize: e.finalize, options: env.optionsByMacro.get(e.name), packageDir: env.dirByMacro.get(e.name) })),
        message.collections, env.program, env.project,
      );
    } finally {
      this.finalizing = false;
    }
    const inputs = env.files.takeInputs();
    if (result.rawDiags.length > 0) return { kind: "finalize", ok: false, diagnostics: result.rawDiags, inputs };
    const assets: [string, string][] = [];
    for (const [uri, path] of this.assets) assets.push([uri, path]);
    return { kind: "finalize", ok: true, modules: result.modules, inputs, assets };
  }
}

export interface MacroExpandTask {
  readonly moduleKey: ModuleKey;
  readonly file: string;
  readonly tirBacking: AlignedBuffer8;
}

/**
 * The driver's macro seam: expands modules that may hold macro sites in an isolated MacroWorker pool
 * (native lith) or in-process (the Node host and unit tests).
 */
export interface MacroExpander {
  readonly registry: ReadonlySet<DefKey>;
  readonly hasFinalizers: boolean;
  /** Read `path` as a macro would now: validates a cached module's recorded inputs (`MacroInput`). */
  readInput(path: string): MacroInput;
  expand(batch: MacroBatch, tasks: readonly MacroExpandTask[], local?: boolean): Promise<readonly ExpandedModuleEnvelope[]>;
  finalize(batch: MacroBatch, collections: readonly CollectionEntry[]): Promise<MacroFinalizeReply>;
  close(): Promise<void>;
}

/** For the Node host and tests: runs `MacroWorkerState` on the calling thread through the exact same messages. */
export class InProcessMacroExpander implements MacroExpander {
  readonly registry: ReadonlySet<DefKey>;
  readonly hasFinalizers: boolean;
  private readonly state: MacroWorkerState;
  private readonly readFile: MacroFileReader;
  private readonly optionsByMacro: ReadonlyMap<string, unknown>;
  private readonly dirByMacro: ReadonlyMap<string, string>;
  private readonly project: MacroProjectInfo;
  private readonly maxDepth: number | undefined;
  private batch: MacroBatch | undefined;
  private envId = 0;

  constructor(
    state: MacroWorkerState,
    registry: ReadonlySet<DefKey>,
    hasFinalizers: boolean,
    optionsByMacro: ReadonlyMap<string, unknown> = new Map(),
    maxDepth?: number,
    project: MacroProjectInfo = { dir: "", dev: true, locales: ["en"] },
    readFile: MacroFileReader = () => undefined,
    dirByMacro: ReadonlyMap<string, string> = new Map(),
  ) {
    this.dirByMacro = dirByMacro;
    this.state = state;
    this.readFile = readFile;
    this.registry = registry;
    this.hasFinalizers = hasFinalizers;
    this.optionsByMacro = optionsByMacro;
    this.maxDepth = maxDepth;
    this.project = project;
  }

  static of(
    entries: readonly MacroEntry[],
    optionsByMacro: ReadonlyMap<string, unknown> = new Map(),
    maxDepth?: number,
    project?: MacroProjectInfo,
    readFile?: MacroFileReader,
    dirByMacro?: ReadonlyMap<string, string>,
  ): InProcessMacroExpander {
    const state = MacroWorkerState.of(entries, readFile);
    return new InProcessMacroExpander(
      state,
      state.registry,
      entries.some((e) => e.finalize !== undefined),
      optionsByMacro,
      maxDepth,
      project,
      readFile,
      dirByMacro,
    );
  }

  readInput(path: string): MacroInput {
    return macroInputOf(path, this.readFile(physicalMacroInput(this.project.dir, path)));
  }

  private ensureBatch(batch: MacroBatch): number {
    if (this.batch !== batch) {
      this.batch = batch;
      this.envId++;
      this.state.handle({
        kind: "init",
        envId: this.envId,
        stdBind: batch.stdBind,
        programBacking: batch.programBacking,
        moduleTirBackings: batch.moduleTirBackings,
        optionsByMacro: this.optionsByMacro,
        dirByMacro: this.dirByMacro,
        project: this.project,
        maxDepth: this.maxDepth,
      });
    }
    return this.envId;
  }

  expand(batch: MacroBatch, tasks: readonly MacroExpandTask[], local?: boolean): Promise<readonly ExpandedModuleEnvelope[]> {
    if (tasks.length === 0) return Promise.resolve([]);
    const envId = this.ensureBatch(batch);
    return Promise.resolve(tasks.map((t) => this.state.expand({ kind: "expand", envId, ...t }, local)));
  }

  finalize(batch: MacroBatch, collections: readonly CollectionEntry[]): Promise<MacroFinalizeReply> {
    if (!this.hasFinalizers) return Promise.resolve({ kind: "finalize", ok: true, modules: [], inputs: [], assets: [] });
    const envId = this.ensureBatch(batch);
    return Promise.resolve(this.state.handle({ kind: "finalize", envId, collections }) as MacroFinalizeReply);
  }

  close(): Promise<void> {
    this.batch = undefined;
    return Promise.resolve();
  }
}

function runMacroFinalizeBatch(
  entries: readonly { name: string; finalize: MacroEntry["finalize"]; options: unknown; packageDir: string | undefined }[],
  collections: readonly CollectionEntry[], program: ProgramIndex, project: MacroProject,
): { modules: MacroFinalizeSegment[]; rawDiags: RawDiag[] } {
  const modules: MacroFinalizeSegment[] = [];
  const rawDiags: RawDiag[] = [];

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.finalize === undefined) continue;
    const finMod = entry.name + "$finalize" as ModuleKey;
    const finWork = WorkSeg.createEmpty(finMod, "tir");
    const finTt = finWork.types;
    const finQueries = new MacroTypeQueries(finWork, program, () => {});
    const finCtx = createTirFinalizeCtx({
      work: finWork,
      collections: collections,
      options: entry.options,
      packageDir: entry.packageDir,
      project: project,
      typeTable: finTt,
      resolver: finQueries.asExternalResolver(finTt),
    });
    const diagsBefore = rawDiags.length;
    try {
      entry.finalize(finCtx);
    } catch (err: unknown) {
      if (err instanceof MacroContractError) {
        rawDiags.push({
          code: err.diag.code,
          message: err.diag.message,
          file: finMod as string,
          utf8Pos: 0,
          utf8End: 0,
        });
      } else {
        rawDiags.push({
          code: TSS0011,
          message: `Macro finalize "${entry.name}" threw an error: ${err instanceof Error ? err.message : String(err)}`,
          file: finMod as string,
          utf8Pos: 0,
          utf8End: 0,
        });
      }
    }
    for (let d = 0; d < finCtx.diagnostics.length; d++) {
      const fd = finCtx.diagnostics[d]!;
      rawDiags.push({
        code: fd.code,
        message: fd.message,
        file: finMod as string,
        utf8Pos: 0,
        utf8End: 0,
      });
    }
    if (rawDiags.length > diagsBefore) continue;
    if (finWork.rootCount() === 0 && finWork.declCount === 0) continue;

    const tvFin = verifyTirSeg(finWork, {
      typeTable: finTt,
      typeCtx: new LocalProgramTypeContext(program, finTt, undefined, finWork),
    });
    if (!tvFin.ok) {
      for (const d of verifyDiagsToRaw(tvFin.diagnostics, finMod as string, finWork)) rawDiags.push(d);
      continue;
    }
    const finTir = compactWorkSeg(finWork, "tir", true);
    modules.push({ moduleKey: finMod, tirBacking: finTir.backing() });
  }

  return { modules, rawDiags };
}
