import type { ProgramJit } from "./codegen/backend.ts";
import { TrackingReadonlyFs } from "../fe/session-graph.ts";
import type { DependencySnapshot } from "../fe/session-types.ts";
import { rootedOptions } from "../fe/macro-input.ts";
import { generatedStdHint } from "./project/check-std-artifacts.ts";
import type { DefKey, Sha256Hex } from "../hir/ids.ts";
import { verifyHirSeg } from "../hir/index.ts";
import { InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession, type FrontendDiag, type FrontendSession, type FrontendSessionOptions, type FrontendSuccessOutput } from "../fe/index.ts";
import { InProcessMacroExpander, macroImportTriggersOf, macroRegistryOf, type MacroEntry, type MacroExpander, type MacroProjectInfo } from "../fe/macro-worker.ts";
import { isPathUnderDir, packageRootKey, posixDirname, posixNormalize, posixRelative } from "../fe/spec/module-keys.ts";
import { encodeWtf8 } from "../hir/wire/wtf8.ts";
import { cacheVersions, objKey, hashParts, type CacheVersions } from "./cache/keys.ts";
import { digestReads, keyedDirs, loadProgram, macroProgramHash, saveProgram, programKey, programSources, sourceReads, type CachedMacroObject, type MacroProgram, type ProgramGraph, type SourceReads } from "./cache/program.ts";
import type { WatchInputs } from "./watch/watch-paths.ts";
import { openTier0 } from "./cache/store.ts";
import { ENTRY_PROJECT_DESCRIBE, writeEntryProject } from "./project/entry-project.ts";
import { Tier0FrontendCacheStore, sessionOptionsFingerprint, withTier0Versions } from "./cache/frontend-store.ts";
import { openObjCache } from "./codegen/llvm-task.ts";
import { type AppConfig, discoverMacros, nearerManifests, projectDirOf, type MacroPackage } from "./project/lith-config.ts";
import { MacroWorkerPool } from "./workers/macro-worker-pool.ts";
import { graphHash, macroSourcesFingerprint, writeMacroWorkerProject } from "./workers/macro-worker-program.ts";
import { compileDevObjects, llvmPipeline, nativeReachability, type DriverPool } from "./pipeline.ts";
import type { AppModuleFile } from "../fe/spec/module-keys.ts";
import { targetDescription } from "./toolchain/toolchain.ts";
import { type DeploymentTarget } from "./packaging/mobile.ts";
import { ensureShards } from "./project/fetch-shards.ts";
import { installedIndex, manifestFromRows, rustTriple, readLiblithManifest, resolveToolchain, selectShards, type LiblithManifest, type ToolchainOverrides } from "./project/prefix.ts";
import { programLocales } from "./project/intl-data.ts";
import { DriverFrontendPool } from "./workers/fe-pool.ts";
import type { CliHost } from "./cli.ts";
import type { CommandResult } from "./commands/build-args.ts";
import { tripleOs, type TargetOs } from "../util/target.ts";

export function formatDiag(d: FrontendDiag, severity: "error" | "warning" = "error"): string {
  return `${d.file ?? "<program>"}:${d.line}:${d.col}: ${severity} ${d.code}: ${d.message}`;
}

export class CompileFailure extends Error {}

export type CompilationInput = {
  readonly entries?: Map<string, string> | undefined;
  readonly app?: AppConfig | undefined;
  readonly baseConfig?: string | undefined;
  readonly contract?: boolean;
  readonly os?: TargetOs | undefined;
  readonly mobile?: DeploymentTarget | undefined;
} & (
  { readonly kind: "project"; readonly tsconfig: string } | { readonly kind: "entry"; readonly entry: string }
);

/**
 * The macro environment's identity: the implementation and the project context every macro sees. The project files a
 * macro reads are not in it: they are inputs of the module whose expansion read them (`HirCacheEntry.macroInputs`).
 */
function macroEnvHash(implHash: string, project: MacroProjectInfo): Sha256Hex {
  const profile = project.dev ? (project.inspect === true ? "dev-inspect" : "dev") : "release";
  return hashParts("lith:macro-env", [implHash, profile, project.targetOs ?? "", ...project.locales]).slice(0, 32) as Sha256Hex;
}

export interface PreparedMacros {
  readonly expander: MacroExpander;
  /** The macro environment's hash (implementation and project context; constant for the session). */
  readonly macroImplHash: Sha256Hex;
  readonly packages: readonly MacroPackage[];
  /** The files of the macro program that runs, without those of the std library and the compiler. */
  readonly sources: readonly string[];
  /** Whether the files the program was compiled from still hold what was compiled. */
  current(): boolean;
  dispose(): Promise<void>;
}

/** Intl feature groups the compiler itself links: what a macro may use while it runs in it. */
const MACRO_INTL_GROUPS: ReadonlySet<string> = new Set(["core", "plural"]);
/**
 * Prepare discovered macro packages:
 * - The Node host (`host.macros.load`): imports packages in-process (`InProcessMacroExpander`).
 * - Native `lith`: checks `Tier0Store` (`macro`) first; on warm hit loads `.o`
 *   files directly into `ProgramJit.loadProgram` (0 the checker, 0 HIR/MIR/LL, `< 5 ms`!); on cold miss compiles
 *   `macro_worker_main.ts` as a standard closed-world program (ZERO `#ffi`, ZERO double the checker), persists `.o`
 *   files to `Tier0Store`, and spawns `MacroWorkerPool` (1..K independent isolates).
 */
export async function prepareMacros(
  host: CliHost,
  targetFile: string,
  cacheDir: string | undefined,
  pool: DriverPool | undefined,
  jobs: number,
  manifest: LiblithManifest | undefined,
  overrides: ToolchainOverrides,
  withCodegenPool: boolean,
  dev: boolean,
  inspect: boolean,
  targetOs: TargetOs | undefined,
  /** Receives what a build of the macro program that failed had read and looked for: an edit of it can mend the build. */
  failedReads?: WatchInputs[],
): Promise<PreparedMacros | undefined> {
  const discovered = discoverMacros(host.frontendFs, targetFile);
  if (discovered.length === 0) return undefined;
  // What every macro is told about the project (TirMacroContext.project), from the macro package config
  const project: MacroProjectInfo = {
    dir: projectDirOf(host.frontendFs, targetFile),
    dev,
    inspect,
    targetOs: targetOs ?? tripleOs(rustTriple(host.platform, host.arch)),
    locales: programLocales(host, targetFile),
  };
  // a macro reads the Intl data of this process, which holds the plural rules of every locale that has them; for another locale it gets
  // those of the default locale, as a program does
  const without = project.locales.filter((locale) => new Intl.PluralRules(locale).resolvedOptions().locale.split("-")[0] !== locale.split("-")[0]!.toLowerCase());
  if (without.length > 0) host.stderr(`lith: no plural rules for ${without.join(", ")} of "lith.locales": a macro that asks for them gets those of the default locale\n`);
  const packages = discovered.map(pkg => ({ ...pkg, options: rootedOptions(project.dir, pkg.options, pkg.paths) }));
  const readProjectFile = (path: string): Uint8Array | undefined => host.frontendFs.readFileBytes(path);

  // A saved macro program serves every project with these packages, so nothing in its graph may be named by where the project is:
  // the compiler's package is a root, as it is reached (the prefix of a checkout links to it) and as it is, and what is in no root
  // is named from a macro package.
  const compilerKey = packageRootKey("@typelith/compiler", host.treeHash(host.compilerSrc));
  const roots = new Map<string, string>([["@std", host.frontendFs.realpath(host.stdRoot)],
    [compilerKey, posixDirname(posixNormalize(host.frontendFs.realpath(host.compilerSrc)))],
    ["@prefix-compiler", posixDirname(posixNormalize(host.compilerSrc))]]);
  const packageHashes = packages.map(pkg => host.treeHash(pkg.dir));
  packages.forEach((pkg, i) => roots.set(packageRootKey(pkg.name, packageHashes[i]!), pkg.dir));
  const base = packages.reduce((a, b) => b.name < a.name ? b : a);
  const sources = programSources(host, base.dir, roots);
  const optionsByMacro = new Map<string, unknown>(packages.map((p) => [p.name, p.options]));
  const dirByMacro = new Map<string, string>(packages.map((p) => [p.name, p.dir]));
  const registry: ReadonlySet<DefKey> = macroRegistryOf(packages);
  const importTriggers: ReadonlySet<DefKey> = macroImportTriggersOf(packages);
  const toolchainDirs = [host.stdRoot, host.compilerSrc].map(dir => posixNormalize(host.frontendFs.realpath(dir)));
  const ownFiles = (files: Iterable<string>): string[] => [...files].filter(file =>
    !toolchainDirs.some(dir => isPathUnderDir(dir, posixNormalize(file))) && host.exists(file) && !host.frontendFs.directoryExists(file));
  // The Node host imports the packages in process (its own sources are the feSource version item); the native lith builds
  // the MacroWorker program from its prefix's compiler sources as well.
  // The Node host loads macro modules in process via the same MacroMessage protocol.
  if (host.macros.kind === "in-process") {
    const entries: MacroEntry[] = [];
    const graphs: string[] = [];
    const loadedFiles = new Map<string, string>();
    for (const pkg of packages) {
      const loaded = await host.macros.load(pkg.entry);
      for (const [file, digest] of loaded.sources) loadedFiles.set(file, digest);
      graphs.push(graphHash([...loaded.sources.keys()], f => loaded.sources.get(f)!, sources.logical));
      if (pkg.finalize && loaded.finalize === undefined) {
        throw new Error(`${pkg.entry}: "lith.macro.finalize" is true, but entry does not export a function named "finalize"`);
      }
      entries.push({
        name: pkg.name,
        triggers: pkg.triggers,
        imports: pkg.imports,
        decorators: pkg.decorators,
        macro: loaded.macro,
        finalize: pkg.finalize ? loaded.finalize : undefined,
      });
    }
    // the packages' directories and what was loaded: every file their entries import (other packages included), as it was then
    const sourcesHash = macroSourcesFingerprint(host, packages, [], hashParts("lith:macro-graphs", graphs));
    const expander = InProcessMacroExpander.of(entries, optionsByMacro, undefined, project, readProjectFile, dirByMacro);
    return {
      expander,
      macroImplHash: macroEnvHash(sourcesHash, project),
      packages,
      sources: ownFiles(loadedFiles.keys()),
      current: () => [...loadedFiles].every(([file, digest]) => host.exists(file) && host.fileSha256(file) === digest),
      dispose: () => expander.close(),
    };
  }

  // Native lith path: ProgramJit.loadProgram + independent MacroWorkerPool with macro cache.
  const showTiming = host.env("LITH_TIMING") === "1";
  const tOpen0 = host.now();
  const llvm = host.openLlvm();
  const tOpen1 = host.now();
  let orc: ProgramJit | undefined;
  let workerPool: MacroWorkerPool | undefined;
  try {
    const index = overrides.index ?? installedIndex(host, overrides, "plain");
    const macro = index ? { ...overrides, shards: [host.join(index.dir, index.slots.get("core")!.path)] } : overrides;
    if (index) await ensureShards(host, index, selectShards(index, new Set()));
    const toolchain = resolveToolchain(host, llvm.hostTriple(), macro, manifest);
    const resolvedManifest = manifest ?? (index ? manifestFromRows(index.rows, index.dir) : readLiblithManifest(host.readFile(toolchain.liblith), toolchain.liblith));
    const tInputs0 = host.now();
    const versions = cacheVersions(host.cacheInputs("macro-worker-bundle", true));
    const tInputs1 = host.now();
    const bundleCache = cacheDir !== undefined ? openTier0(host, cacheDir, text => host.stderr(text)) : undefined;
    const bKey = programKey("macro", versions, index ? index.slots.get("core")!.sha256 : host.fileSha256(toolchain.liblith), toolchain,
      [...packageHashes.sort()]);

    const tGet0 = host.now();
    const saved = bundleCache === undefined ? undefined : loadProgram(bundleCache, bKey);
    // the key covers the packages' directories; the program also compiled the packages they import: still the same files?
    let cached: Omit<MacroProgram, "graph"> | undefined = saved !== undefined && sources.matches(saved.graph) ? saved : undefined;
    const tGet1 = host.now();
    let graph: ProgramGraph | undefined = cached === undefined ? undefined : saved!.graph;
    /** The files read by a build whose graph cannot be told. */
    let untold: string[] = [];
    const cold = cached === undefined;
    const tCold0 = tGet1;
    if (cached === undefined) {
      // Cold build of closed-world macro_worker_main.ts (100% ordinary dev build, ZERO #ffi, ZERO double the checker).
      const workDir = host.makeTempDir("lith-macro-worker-");
      try {
        const proj = writeMacroWorkerProject(host, workDir, host.baseTsconfig, host.compilerSrc, packages);
        // Never hand a front-end-only pool (no libllvm) to MacroWorker codegen.
        const codegenPool = withCodegenPool ? pool : undefined;
        const attempt: CommandResult = { diagnostics: [], inputs: [] };
        const { out: macroFe, reads } = await frontEnd(
          host,
          { kind: "project", tsconfig: proj.tsconfig },
          cacheDir,
          codegenPool,
          true,
          [],
          resolvedManifest.nativeFns,
          undefined,
          undefined,
          false,
          host.stdRoot,
          attempt,
        ).catch((e: unknown) => {
          const generated = posixNormalize(host.frontendFs.realpath(workDir));
          const lasting = (paths: Iterable<string>): string[] => [...paths].filter(path => !isPathUnderDir(generated, posixNormalize(path)));
          for (const read of attempt.inputs!) failedReads?.push({ watchedFiles: ownFiles(lasting(read.watchedFiles)),
            missingCandidates: lasting(read.missingCandidates), missingCandidateDirs: lasting(read.missingCandidateDirs) });
          throw e;
        });
        const objCache = cacheDir !== undefined ? openObjCache(host, cacheDir, versions.obj, text => host.stderr(text)) : undefined;
        const objWorkDir = host.join(workDir, "obj");
        const { units, objects: objPaths } = await compileDevObjects({
          frontend: macroFe,
          linker: "orc",
          host,
          llvm,
          toolchain,
          manifest: { ...resolvedManifest, hot: false, entryForm: "library" },
          workDir: objWorkDir,
          objCache,
          pool: codegenPool,
          llvmLevel: 1,
          // a macro program runs in this process and reads its Intl data: there is nothing to link into it
          intlData: (groups) => {
            const missing = groups.filter((group) => !MACRO_INTL_GROUPS.has(group));
            if (missing.length === 0) return undefined;
            throw new Error(
              `a macro of this project uses Intl data that the compiler does not carry (feature groups: ${missing.join(", ")}): `
              + "while it compiles, a macro has plural rules only (Intl.PluralRules)",
            );
          },
        });
        const cachedObjects: CachedMacroObject[] = units.map((u, i) => {
          const bytes = host.readFile(objPaths[i]!);
          const { key } = objKey({ ...toolchain, objVersion: versions.obj, pipeline: llvmPipeline(1),
            codegenLevel: 1, llBytes: u.llText === undefined ? host.readFile(host.join(objWorkDir, u.name + ".ll")) : encodeWtf8(u.llText), fastpath: "none" });
          return { name: `${u.name}.o`, bytes, key };
        });
        const hasFinalizers = packages.some((p) => p.finalize);
        // the generated project (`macro_worker_main.ts`) is not a source of the program, and `versions` has the base config
        const keyed = keyedDirs(host, workDir);
        graph = sources.capture(reads, keyed);
        if (graph === undefined) untold = [...reads.files.keys()].filter(file => !keyed.some(dir => isPathUnderDir(posixNormalize(dir), posixNormalize(file))));
        cached = { hasFinalizers, objects: cachedObjects };
        if (bundleCache !== undefined && graph !== undefined) saveProgram(bundleCache, bKey, { ...cached, graph }, sources.matches);
      } finally {
        host.removeDir(workDir);
      }
    }
    const tOrc0 = host.now();

    orc = host.macros.openJit(llvm);
    const programEntries = orc.loadProgram(host.runtimeSymbols(), cached.objects);
    const tOrc1 = host.now();
    if (showTiming) {
      host.stderr(
        `macro timing (${cold ? "cold" : "warm"}, ${cached.objects.length} objs): ` +
          `openLlvm ${Math.round(tOpen1 - tOpen0)}ms, ` +
          `cacheInputs ${Math.round(tInputs1 - tInputs0)}ms, ` +
          `bundleGet ${Math.round(tGet1 - tGet0)}ms` +
          (cold ? `, coldBuild ${Math.round(tOrc0 - tCold0)}ms` : "") +
          `, orcLoad ${Math.round(tOrc1 - tOrc0)}ms\n`,
      );
    }
    workerPool = new MacroWorkerPool(
      programEntries, jobs, registry, cached.hasFinalizers, optionsByMacro, undefined, host.macros.start, importTriggers, project, readProjectFile, dirByMacro,
    );
    const ownOrc = orc;
    const ownPool = workerPool;
    return {
      expander: ownPool,
      macroImplHash: macroEnvHash(macroProgramHash(bKey, cached.objects), project),
      packages,
      sources: ownFiles(graph === undefined ? untold : sources.files(graph)),
      current: () => graph !== undefined && sources.matches(graph),
      dispose: async () => {
        // If this fails, a MacroWorker may still be running code that ORC and LLVM own: leaking them is the safe outcome.
        await ownPool.close();
        try {
          ownOrc.dispose();
        } finally {
          llvm.close();
        }
      },
    };
  } catch (e) {
    try {
      await workerPool?.close();
      try {
        orc?.dispose();
      } finally {
        llvm.close();
      }
    } catch {
      // Preserve the primary error `e` from setup.
    }
    throw e;
  }
}

export interface WatchCallbackContext {
  readonly phases: { name: string; ms: number }[];
  readonly session: FrontendSession;
  /** Ends the session and returns a new one, which compiles everything (from the cache): for a session whose compile threw. */
  reopen(): Promise<FrontendSession>;
  readonly fe: FrontendSuccessOutput;
  readonly versions: CacheVersions | undefined;
  readonly dependencies: DependencySnapshot;
  /** Ends the session and returns a new one that expands with `macros`. */
  replaceMacros(macros: PreparedMacros | undefined): Promise<FrontendSession>;
}

export async function frontEnd(
  host: CliHost,
  target: CompilationInput,
  cacheDir: string | undefined,
  pool: DriverPool | undefined,
  withLlvm: boolean,
  appModules: readonly AppModuleFile[],
  nativeFns: LiblithManifest["nativeFns"],
  prepared?: PreparedMacros,
  watch?: (ctx: WatchCallbackContext) => Promise<number>,
  inspect = false,
  stdRoot = host.stdRoot,
  result?: CommandResult,
): Promise<{ out: FrontendSuccessOutput; versions: CacheVersions | undefined; reads: SourceReads; status?: number }> {
  const dir = target.kind === "entry" ? host.makeTempDir("lith-fe-") : undefined;
  try {
    const hint = generatedStdHint(host.frontendFs, stdRoot);
    if (hint !== undefined) {
      host.stderr(`${hint}\n`);
      throw new CompileFailure("std generated files are missing");
    }
    let tsconfig: string;
    let describe: string;
    if (target.kind === "project") {
      tsconfig = target.tsconfig;
      describe = "lith-cli project"; // resolved options already enter projectConfigHash
    } else {
      const base = target.baseConfig ?? host.baseTsconfig;
      tsconfig = writeEntryProject(host, dir!, base, target.entry, base !== host.baseTsconfig);
      describe = base === host.baseTsconfig ? ENTRY_PROJECT_DESCRIBE : "lith-cli entry project";
    }

    if (target.entries) {
      const root = posixDirname(target.kind === "entry" ? target.entry : tsconfig);
      describe += hashParts("named-entries", [...target.entries].flatMap(([name, file]) => [name, posixRelative(root, file)]));
    }
    let macros = prepared;
    const configure = () => {
      // Fold ALL options (macroImplHash, macroRegistry, macroDecorators, macroImportTriggers, macroOptions, fingerprinted nativeReachability) BEFORE sessionOptionsFingerprint!
      const macroDecorators = macros !== undefined ? [...new Set(macros.packages.flatMap((p) => p.decorators))].sort() : [];
      const macroImportTriggers = macros !== undefined ? macros.expander.importTriggers : undefined;
      const macroOptions: Record<string, unknown> = {};
      if (macros !== undefined) {
        for (const p of macros.packages) {
          if (p.options !== undefined) {
            macroOptions[p.name] = p.options;
            for (const t of p.triggers) macroOptions[t] = p.options;
          }
        }
      }
      const hasMacroOptions = Object.keys(macroOptions).length > 0;
      const opts: FrontendSessionOptions = {
        stdClosure: true,
        packageOptions: { llvmRoot: host.llvmRoot },
        nativeReachability: nativeReachability(nativeFns),
        ...(macros !== undefined
          ? {
              macroImplHash: macros.macroImplHash,
              macroRegistry: macros.expander.registry,
              ...(macroDecorators.length > 0 ? { macroDecorators } : {}),
              ...(macroImportTriggers !== undefined && macroImportTriggers.size > 0 ? { macroImportTriggers } : {}),
              ...(hasMacroOptions ? { macroOptions } : {}),
            }
          : {}),
      };

      let store: Tier0FrontendCacheStore | undefined;
      let sessionOpts: FrontendSessionOptions = opts;
      let versions: CacheVersions | undefined;
      if (cacheDir !== undefined) {
        const inputs = host.cacheInputs(sessionOptionsFingerprint(opts, describe), withLlvm);
        // Inspect std implementations have their own source hashes. Its generated
        // declarations belong in the same TIR dependency as ordinary std declarations.
        versions = cacheVersions(inspect ? {
          ...inputs,
          stdLibDts: hashParts("lith:inspect-std", [inputs.stdLibDts,
            new TextDecoder().decode(host.readFile(host.join(stdRoot, "internal-system.d.ts")))]),
        } : inputs, inspect);
        store = new Tier0FrontendCacheStore(openTier0(host, cacheDir, text => host.stderr(text)), versions.describe);
        sessionOpts = withTier0Versions(opts, versions);
      }
      return { store, sessionOpts, versions };
    };
    let configured = configure();
    const { versions } = configured;

    // The linked macro program must revalidate its std implementation files too.
    const ignoredPrefixes: string[] = watch === undefined ? [] : [host.frontendFs.realpath(stdRoot)];
    if (dir !== undefined) ignoredPrefixes.push(dir);
    if (cacheDir !== undefined) ignoredPrefixes.push(cacheDir);
    /** What the sources held when this compile read them (a config file only the checker reads has none). */
    const recorded = sourceReads();
    const trackedFs = new TrackingReadonlyFs(watch === undefined ? digestReads(host.frontendFs, recorded) : host.frontendFs, ignoredPrefixes);

    const phases: { name: string; ms: number }[] = [];
    let phaseTime = host.now();
    const timingEnabled = host.env("LITH_TIMING") === "1";
    const onPhase = timingEnabled || watch !== undefined ? (phase: string): void => {
      const now = host.now();
      if (phase === "begin") phases.length = 0;
      else if (watch !== undefined) phases.push({ name: phase, ms: now - phaseTime });
      if (timingEnabled && phase !== "begin") host.stderr(`frontend phase ${phase}: ${Math.round(now - phaseTime)}ms\n`);
      phaseTime = now;
      result?.step?.(`front end, after ${phase}`);
    } : undefined;

    // Keep multi-core DriverFrontendPool & L1/L2 cache enabled for batch builds and macros;
    // in watch mode without macros, use zero-copy InlineSerialWorkerPool so single-module edits skip SAB copies.
    // A first build compiles every module here: signals and file events get their turn every 50 ms.
    let turned = host.now();
    const between = (): Promise<void> | undefined => host.now() - turned < 50 ? undefined
      : new Promise<void>(resolve => { setTimeout(resolve, 0); }).then(() => { turned = host.now(); });
    const openWorkers = () =>
      macros !== undefined || (watch === undefined && pool !== undefined)
        ? new DriverFrontendPool(pool, macros?.expander, host.validateRegExp, onPhase)
        : new InlineSerialWorkerPool(undefined, between);

    const description = targetDescription(target.mobile?.rust ?? rustTriple(host.platform, host.arch));
    const targetOs = target.contract ? undefined : target.os ?? description.os;
    const rootFile = target.kind === "entry" ? target.entry : tsconfig;
    const resourceRoot = projectDirOf(host.frontendFs, rootFile);
    const projectManifests = nearerManifests(host.frontendFs, rootFile, resourceRoot);
    const open = (): FrontendSession => {
      return createFrontendSession(
        { tsconfigPath: tsconfig, resourceRoot, stdRoot, appModules, entryFiles: target.entries && [...target.entries.values()], independentEntries: !!target.entries, ...(target.kind === "entry" ? { projectRoot: posixDirname(target.entry), tempConfigDir: dir } : {}) },
        {
          fs: trackedFs,
          checker: host.openChecker(dir ?? host.cwd(), pool, { targetOs }),
          validateRegExp: host.validateRegExp,
          cache: configured.store ?? new InMemoryFrontendCacheStore(),
          workers: openWorkers(),
          macros: new NoopMacroRunner(),
        },
        {
          ...configured.sessionOpts,
          projectManifests,
          deferCacheWrites: watch !== undefined && host.env("LITH_CACHE_VERIFY") !== "1",
          onPhase,
        },
      );
    };
    let session = open();
    if (result) {
      const earlier = result.current;
      result.current = () => (earlier === undefined || earlier()) && session.userSourcesCurrent();
    }
    try {
      let out: Awaited<ReturnType<FrontendSession["compile"]>>;
      try { out = await session.compile(); }
      catch (e) {
        if (watch === undefined) throw e;
        result?.inputs?.push({ watchedFiles: [...trackedFs.files], missingCandidates: [...trackedFs.missingCandidates], missingCandidateDirs: [...trackedFs.missingCandidateDirs] });
        throw new CompileFailure(e instanceof Error ? e.message : String(e), { cause: e });
      }
      result?.inputs?.push(out.dependencies);
      if (!out.ok) {
        for (const d of out.diagnostics) { result?.diagnostics.push(d); host.stderr(`${formatDiag(d)}\n`); }
        throw new CompileFailure(`${out.diagnostics.length} diagnostics`);
      }
      for (const d of out.warnings) { result?.diagnostics.push(d); host.stderr(`${formatDiag(d, "warning")}\n`); }
      if (timingEnabled) {
        const st = out.stats;
        host.stderr(`frontend cache: tir ${st.tirCacheHits}/${st.totalModules}, hir ${st.hirCacheHits}/${st.totalModules}, compiled ${st.workerCompiledModules}\n`);
      }
      // Fresh segments were verified at compileModuleTirToHir's exit and cache hits before they were written (and are checksummed
      // on read): re-verify here only under LITH_VERIFY_HIR / LITH_CACHE_VERIFY.
      const reverify = host.env("LITH_VERIFY_HIR") === "1" || host.env("LITH_CACHE_VERIFY") === "1";
      for (const [key, seg] of reverify ? out.hirModules : new Map<string, never>()) {
        const hv = verifyHirSeg(seg);
        if (!hv.ok) {
          for (const d of hv.diagnostics) host.stderr(`internal error: HIR verification (${key}) ${d.code}: ${d.message}\n`);
          throw new CompileFailure("HIR verification failed");
        }
      }
      if (watch !== undefined) {
        const reopen = async (): Promise<FrontendSession> => {
          try { await session.dispose(); }
          catch (e) { host.stderr(`[hot-error] ${e instanceof Error ? e.message : String(e)}\n`); }
          return session = open();
        };
        const replaceMacros = (next: PreparedMacros | undefined): Promise<FrontendSession> => {
          macros = next;
          configured = configure();
          return reopen();
        };
        const status = await watch({ phases, session, reopen, replaceMacros, fe: out, versions, dependencies: out.dependencies });
        return { out, versions, reads: recorded, status };
      }
      return { out, versions, reads: { ...recorded, files: new Map([...trackedFs.files].map(f => [f, recorded.files.get(f)])) } };
    } finally {
      await session.dispose();
    }
  } finally {
    if (dir !== undefined) host.removeDir(dir);
  }
}
