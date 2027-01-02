import type { LoadedProgram } from "./codegen/backend.ts";
import { linkProgramLibrary, loadLibrary, removeLoaded } from "./toolchain/program-library.ts";
import { TrackingReadonlyFs } from "../fe/session-graph.ts";
import type { DependencySnapshot } from "../fe/session-types.ts";
import type { ProjectMacros } from "./project-macros.ts";
import { generatedStdHint } from "./project/check-std-artifacts.ts";
import { asSha256Hex, type DefKey, type Sha256Hex } from "../hir/ids.ts";
import { verifyHirSeg } from "../hir/index.ts";
import { InMemoryFrontendCacheStore, InlineSerialWorkerPool, NoopMacroRunner, createFrontendSession, type FrontendDiag, type FrontendSession, type FrontendSessionOptions, type FrontendSuccessOutput } from "../fe/index.ts";
import { InProcessMacroExpander, fileEntry, macroRegistryOf, type MacroEntry, type MacroExpander, type MacroProjectInfo } from "../fe/macro-worker.ts";
import { isPathUnderDir, packageRootKey, posixDirname, posixNormalize, posixRelative } from "../fe/spec/module-keys.ts";
import { cacheVersions, hashParts, type CacheVersions } from "./cache/keys.ts";
import { digestReads, keyedDirs, loadProgram, macroProgramHash, saveProgram, programKey, programSources, sourceReads, findLinked, saveLinked, programTurn, type MacroProgram, type ProgramGraph, type SourceReads } from "./cache/program.ts";
import type { WatchInputs } from "./watch/watch-paths.ts";
import { openTier0 } from "./cache/store.ts";
import { ENTRY_PROJECT_DESCRIBE, writeEntryProject } from "./project/entry-project.ts";
import { Tier0FrontendCacheStore, sessionOptionsFingerprint, withTier0Versions } from "./cache/frontend-store.ts";
import { openObjCache } from "./codegen/llvm-task.ts";
import { type AppConfig, installedPackages, nearerManifests, projectDirOf, publishedFor, readPackage, type MacroPackage } from "./project/lith-config.ts";
import { FINALIZE } from "../hir/macro/define.ts";
import { MacroWorkerPool } from "./workers/macro-worker-pool.ts";
import { graphHash, macroSourcesFingerprint, writeMacroWorkerProject } from "./workers/macro-worker-program.ts";
import { compileDevObjects, nativeReachability, type DriverPool } from "./pipeline.ts";
import type { AppModuleFile } from "../fe/spec/module-keys.ts";
import { primaryRuntimeShard } from "./toolchain/archive.ts";
import { targetDescription } from "./toolchain/toolchain.ts";
import { type DeploymentTarget } from "./packaging/mobile.ts";
import { ensureShards } from "./project/fetch-shards.ts";
import { installedIndex, manifestFromRows, rustTriple, readLiblithManifest, resolveToolchain, selectShards, type LiblithManifest, type ToolchainOverrides } from "./project/prefix.ts";
import { programLocales } from "./project/intl-data.ts";
import { DriverFrontendPool } from "./workers/fe-pool.ts";
import type { CliHost } from "./cli-host.ts";
import type { CommandResult } from "./commands/build-args.ts";
import { tripleOs, type TargetOs } from "../util/target.ts";
import { verifies } from "./environment.ts";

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
  { readonly kind: "project"; readonly tsconfig: string; readonly macroProgram?: boolean } | { readonly kind: "entry"; readonly entry: string; readonly macroProgram?: undefined }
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
 * Prepare macro files:
 * - The Node host (`host.macros.load`): imports packages in-process (`InProcessMacroExpander`).
 * - Native `lith`: checks `Tier0Store` (`macro`) first; on warm hit loads
 *   its shared library into this process (0 the checker, 0 HIR/MIR/LL); on cold miss compiles
 *   `macro_worker_main.ts` as a standard closed-world program (ZERO `#ffi`, ZERO double the checker), links it,
 *   caches the library, and spawns `MacroWorkerPool` (1..K independent isolates).
 */
export async function prepareMacros(
  host: CliHost,
  targetFile: string,
  packages: readonly MacroPackage[],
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
  // What every macro is told about the project (TirMacroContext.project)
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
  const readProjectFile = (path: string): Uint8Array | undefined => host.frontendFs.readFileBytes(path);

  // A saved macro program serves every project with these packages, so nothing in its graph may be named by where the project is:
  // the compiler's package is a root, as it is reached (the prefix of a checkout links to it) and as it is, and what is in no root
  // is named from a macro package.
  const compilerKey = packageRootKey("@typelith/compiler", host.treeHash(host.compilerSrc));
  const roots = new Map<string, string>([["@std", host.frontendFs.realpath(host.stdRoot)],
    [compilerKey, posixDirname(posixNormalize(host.frontendFs.realpath(host.compilerSrc)))],
    ["@prefix-compiler", posixDirname(posixNormalize(host.compilerSrc))]]);
  // The entries tell most versions of a macro apart. Whether a program was made of the files there are now, its graph tells: a macro of the
  // project has all of the project for its package, and most of that is no part of the program
  const entryHashes = packages.map(pkg => host.fileSha256(pkg.entry)), trees = packages.map(pkg => host.treeHash(pkg.dir));
  packages.forEach((pkg, i) => roots.set(packageRootKey(pkg.name, entryHashes[i]!), pkg.dir));
  // What they depend on is named by who needs it: npm puts it beside them, pnpm and workspaces link to another place
  for (const [i, { dir }] of packages.entries()) {
    const pkg = readPackage(host.frontendFs, dir);
    for (const needed of pkg === undefined ? [] : installedPackages(host.frontendFs, pkg).reverse()) roots.set(`@dep/${i}/${needed.name}`, needed.dir);
  }
  const base = packages.reduce((a, b) => b.name < a.name ? b : a);
  const sources = programSources(host, base.dir, roots);
  const optionsByMacro = new Map<string, unknown>(packages.map((p) => [p.name, p.options]));
  const dirByMacro = new Map<string, string>(packages.map((p) => [p.name, p.dir]));
  const registry: ReadonlySet<DefKey> = macroRegistryOf(packages);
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
      entries.push(fileEntry(pkg.name, Object.fromEntries(pkg.exports.map((name) => [name, loaded.exports[name]]))));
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

  // Native lith path: the macro program is a shared library, loaded into this process for its MacroWorkerPool, and cached.
  const laps: string[] = [];
  let last = host.now();
  const lap = (name: string): void => {
    const now = host.now();
    laps.push(`${name} ${Math.round(now - last)}ms`);
    last = now;
  };
  const manifests = (): string => packages.map(pkg => host.join(pkg.dir, "package.json")).map(file => host.exists(file) ? host.fileSha256(file) : "").join();
  const manifestsThen = manifests();
  const llvm = host.openLlvm();
  lap("openLlvm");
  let release = (): void => {};
  let program: LoadedProgram | undefined;
  let workerPool: MacroWorkerPool | undefined;
  try {
    const index = overrides.index ?? installedIndex(host, overrides);
    const primary = index ? primaryRuntimeShard(index) : undefined;
    const macro = index && primary ? { ...overrides, shards: [host.join(index.dir, primary.path)] } : overrides;
    if (index) await ensureShards(host, index, selectShards(index, new Set()));
    const toolchain = resolveToolchain(host, llvm.hostTriple(), macro, manifest);
    const resolvedManifest = manifest ?? (index ? manifestFromRows(index.rows, index.dir) : readLiblithManifest(host.readFile(toolchain.liblith), toolchain.liblith));
    lap("toolchain");
    const versions = cacheVersions(host.cacheInputs("macro-worker-bundle", true));
    lap("cacheInputs");
    const bundleCache = cacheDir !== undefined ? openTier0(host, cacheDir, text => host.stderr(text)) : undefined;
    const bKey = programKey("macro", versions, primary ? primary.sha256 : host.fileSha256(toolchain.liblith),
      // On macOS the triple of LLVM names the version of the system that runs: what one Mac made has to serve another
      { triple: rustTriple(host.platform, host.arch), cpu: toolchain.cpu, features: toolchain.features },
      packages.flatMap((p, i) => [p.name, entryHashes[i]!, ...p.exports]));

    const native = host.macros;
    let cached: Omit<MacroProgram, "graph"> | undefined;
    let graph: ProgramGraph | undefined;
    const lookUp = (): void => {
      const saved = bundleCache === undefined ? undefined : loadProgram(bundleCache, bKey, sources.matches);
      if (bundleCache === undefined || saved === undefined) return;
      // The library is code: it is loaded only if the file still is what was linked, from a directory that is ours
      const file = findLinked(host, bundleCache, "macro", saved.library);
      if (file !== undefined) program = loadLibrary(host, path => native.load(path), file, saved.library);
      if (program !== undefined) { cached = saved; graph = saved.graph; }
    };
    lookUp();
    lap("bundleGet");
    if (cached === undefined && bundleCache !== undefined) {
      release = await programTurn(host, bundleCache, bKey);
      lookUp(); // what the build that had its turn before has made
      lap("turn");
    }
    /** The files read by a build whose graph cannot be told. */
    let untold: string[] = [];
    const cold = cached === undefined;
    if (cached === undefined) {
      // An ordinary development build of macro_worker_main.ts: the next set of macros finds the objects of its modules in the cache.
      const workDir = host.makeTempDir("lith-macro-worker-");
      try {
        const proj = writeMacroWorkerProject(host, workDir, host.baseTsconfig, host.compilerSrc, packages);
        // Never hand a front-end-only pool (no libllvm) to MacroWorker codegen.
        const codegenPool = withCodegenPool ? pool : undefined;
        const attempt: CommandResult = { diagnostics: [], inputs: [] };
        const { out: macroFe, reads } = await frontEnd(
          host,
          { kind: "project", tsconfig: proj.tsconfig, macroProgram: true },
          cacheDir,
          codegenPool,
          true,
          [],
          resolvedManifest,
          undefined,
          undefined,
          false,
          host.stdRoot,
          attempt,
        ).catch((e: unknown) => {
          const generated = posixNormalize(host.frontendFs.realpath(workDir));
          const lasting = (paths: Iterable<string>): string[] => [...paths].filter(path => !isPathUnderDir(generated, posixNormalize(path)));
          for (const read of attempt.inputs!) failedReads?.push({ watchedFiles: ownFiles(lasting(read.watchedFiles)),
            missingCandidates: lasting(read.missingCandidates), missingCandidateDirs: lasting(read.missingCandidateDirs), digests: read.digests });
          throw e;
        });
        const objCache = cacheDir !== undefined ? openObjCache(host, cacheDir, versions.obj, text => host.stderr(text)) : undefined;
        const objWorkDir = host.join(workDir, "obj");
        const { units, objects: objPaths } = await compileDevObjects({
          frontend: macroFe,
          host,
          llvm,
          toolchain,
          manifest: { ...resolvedManifest, hot: false, entryForm: "library" },
          workDir: objWorkDir,
          objCache,
          pool: codegenPool,
          // Not 0: that is built in half the time, but each edit of a module then waits twice as long for its macros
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
        const output = host.join(workDir, "macro.so");
        await linkProgramLibrary(host, toolchain, objPaths, native.runtimeNames(), resolvedManifest.layoutSymbol, llvm.hostTriple(), workDir, output);
        const digest = asSha256Hex(host.fileSha256(output));
        program = loadLibrary(host, path => native.load(path), output, digest);
        const hasFinalizers = packages.some((p) => p.exports.includes(FINALIZE));
        // the generated project (`macro_worker_main.ts`) is not a source of the program, and `versions` has the base config
        const keyed = keyedDirs(host, workDir);
        graph = sources.capture(reads, keyed, [...macroFe.moduleFiles!.values()].map(({ file }) => file));
        if (graph === undefined) untold = [...reads.files.keys()].filter(file => !keyed.some(dir => isPathUnderDir(posixNormalize(dir), posixNormalize(file))));
        cached = { hasFinalizers, library: digest };
        if (bundleCache !== undefined && graph !== undefined) {
          if (saveLinked(host, bundleCache, "macro", "cur", digest, host.readFile(output))) saveProgram(bundleCache, bKey, { ...cached, graph });
        }
      } finally {
        if (program === undefined) host.removeDir(workDir);
        else program = removeLoaded(host, program, workDir);
      }
    }
    release();
    lap(cold ? "coldBuild" : "load");
    if (host.env("LITH_TIMING") === "1") host.stderr(`macro timing (${cold ? "cold" : "warm"}): ${laps.join(", ")}\n`);
    workerPool = new MacroWorkerPool(
      program!.entries, jobs, registry, cached.hasFinalizers, optionsByMacro, undefined, host.macros.start, project, readProjectFile, dirByMacro,
    );
    const ownProgram = program!;
    const ownPool = workerPool;
    return {
      expander: ownPool,
      macroImplHash: macroEnvHash(macroProgramHash(bKey, cached.library, trees), project),
      packages,
      sources: ownFiles(graph === undefined ? untold : sources.files(graph)),
      current: () => graph !== undefined && sources.matches(graph) && manifests() === manifestsThen,
      dispose: async () => {
        // If this fails, a MacroWorker may still be running the program's code: leaking them is the safe outcome.
        await ownPool.close();
        try {
          ownProgram.close();
        } finally {
          llvm.close();
        }
      },
    };
  } catch (e) {
    release();
    try {
      await workerPool?.close();
      try {
        program?.close();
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
}

export async function frontEnd(
  host: CliHost,
  target: CompilationInput,
  cacheDir: string | undefined,
  pool: DriverPool | undefined,
  withLlvm: boolean,
  appModules: readonly AppModuleFile[],
  manifest: LiblithManifest | undefined,
  projectMacros?: ProjectMacros,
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
    const macros = projectMacros;
    const configure = () => {
      const opts: FrontendSessionOptions = {
        stdClosure: true,
        packageOptions: { llvmRoot: host.llvmRoot, moduleHints: manifest?.moduleHints },
        nativeReachability: nativeReachability(manifest?.nativeFns ?? []),
        ...(macros !== undefined ? { macroSource: macros } : {}),
      };

      let store: Tier0FrontendCacheStore | undefined;
      let sessionOpts: FrontendSessionOptions = opts;
      let versions: CacheVersions | undefined;
      if (cacheDir !== undefined) {
        const inputs = host.cacheInputs(sessionOptionsFingerprint(opts, describe), withLlvm);
        versions = cacheVersions(inputs, inspect);
        store = new Tier0FrontendCacheStore(openTier0(host, cacheDir, text => host.stderr(text)), versions.describe);
        sessionOpts = withTier0Versions(opts, versions);
      }
      return { store, sessionOpts, versions };
    };
    const configured = configure();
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
    // in watch mode, modules without macros use the zero-copy InlineSerialWorkerPool so single-module edits skip SAB copies.
    // A first build compiles every module here: signals and file events get their turn every 50 ms.
    let turned = host.now();
    const between = (): Promise<void> | undefined => host.now() - turned < 50 ? undefined
      : new Promise<void>(resolve => { setTimeout(resolve, 0); }).then(() => { turned = host.now(); });
    const openWorkers = () =>
      pool !== undefined && watch === undefined ? new DriverFrontendPool(pool, macros, onPhase)
        : new DriverFrontendPool(pool, macros, onPhase, new InlineSerialWorkerPool(undefined, between));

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
          checker: host.openChecker(dir ?? host.cwd(), pool, { targetOs, macroProgram: target.macroProgram }),
          cache: configured.store ?? new InMemoryFrontendCacheStore(),
          workers: openWorkers(),
          macros: new NoopMacroRunner(),
        },
        {
          ...configured.sessionOpts,
          projectManifests,
          deferCacheWrites: watch !== undefined && !verifies(host.env, "cache"),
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
        result?.inputs?.push({ watchedFiles: [...trackedFs.files], missingCandidates: [...trackedFs.missingCandidates], missingCandidateDirs: [...trackedFs.missingCandidateDirs], digests: recorded.files });
        throw new CompileFailure(e instanceof Error ? e.message : String(e), { cause: e });
      }
      result?.inputs?.push({ ...out.dependencies, digests: recorded.files });
      if (!out.ok) {
        for (const d of out.diagnostics) { result?.diagnostics.push(d); host.stderr(`${formatDiag(d)}\n`); }
        // An error in a package from npm is not the user's: a newer toolchain may have changed what the package uses
        const packages = new Set(out.diagnostics.map(d => d.file && publishedFor(host.frontendFs, d.file)).filter(text => text !== undefined && text !== ""));
        for (const text of packages) host.stderr(`note: ${text}. If this toolchain is newer, take a newer version of the package\n`);
        throw new CompileFailure(`${out.diagnostics.length} diagnostics`);
      }
      for (const d of out.warnings) { result?.diagnostics.push(d); host.stderr(`${formatDiag(d, "warning")}\n`); }
      if (timingEnabled) {
        const st = out.stats;
        host.stderr(`frontend cache: tir ${st.tirCacheHits}/${st.totalModules}, hir ${st.hirCacheHits}/${st.totalModules}, compiled ${st.workerCompiledModules}\n`);
      }
      // Fresh segments were verified at compileModuleTirToHir's exit and cache hits before they were written (and are checksummed
      // on read): re-verify here only under LITH_VERIFY=hir or cache.
      const reverify = verifies(host.env, "hir") || verifies(host.env, "cache");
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
        const status = await watch({ phases, session, reopen, fe: out, versions, dependencies: out.dependencies });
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
