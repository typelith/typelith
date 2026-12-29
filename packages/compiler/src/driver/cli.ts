// @typelith/compiler/driver command line: `lith build | run | watch | check`.
// Argument parsing, command orchestration, diagnostic output, exit codes, the separate MacroWorker isolate, `package.json` `"lith"` configuration,
// and `watch --run` incremental hot swap and timing (LITH_TIMING=1) live here. All host differences go through CliHost.
//
// Exit codes: 0 success; 1 compile failure (diagnostics, ICE, LLVM, link); 2 usage error or a capability that does not exist yet.
// After a successful build, `run` returns the program's own exit code.

import { resultPacket, runCommand, type CommandIO } from "./commands/run.ts";
import { lockRefused, residentCheck, type ControlIO, type SourceCheck } from "./commands/control.ts";
import type { ProgramJit, Llvm, RemoteHotJit, ProgramWorker, ProgramEntries } from "./codegen/backend.ts";
import { resolveRawDiag } from "../fe/diag.ts";
import { physicalMacroInput } from "../fe/macro-input.ts";
import { runtimeNeeds, runtimePlan, runtimeLink, preflight, plannedSlots, usesNetwork } from "./project/build-plan.ts";
import type { AlignedBuffer8 } from "../hir/ids.ts";
import { encodeTreeSeg } from "../hir/wire/wire.ts";
import type { ReadableSeg } from "../hir/tree/segment.ts";
import { type FileChange, type FrontendDiag, type FrontendOutput, type FrontendSession, type FrontendSuccessOutput, type ReadonlyFileSystem, type TirClient, type TirClientOptions } from "../fe/index.ts";
import { type MacroEntry } from "../fe/macro-worker.ts";
import { posixDirname, posixNormalize, posixRelative, type AppModuleFile } from "../fe/spec/module-keys.ts";
import { appearedCandidate, editsOf, isRelevantDependencyChange, sourceDirsOf, watchedDirsOf, watchKnown, type WatchInputs } from "./watch/watch-paths.ts";
import { RELEASE_PASSES, releaseLowering, type ReleaseOptions, type ReleaseResult } from "../mir/pipeline/release-pipeline.ts";
import { FateLog } from "../mir/analysis/escape-report.ts";
import type { MirInstance } from "../mir/optimization/m3-instantiate.ts";
import { factsRequest, formatEscape } from "./commands/facts.ts";
import { type CacheInputs, type CacheVersions } from "./cache/keys.ts";
import { digestReads, sourceReads, type SourceReads } from "./cache/program.ts";
import { sha256Bytes } from "../hir/shared/hash.ts";
import { entryProjectRoot, inferEntry } from "./project/entry-project.ts";
import type { DriverHost, WorkerHost } from "./host.ts";
import { exportMapText, forDev, linkProgram } from "./toolchain/link.ts";
import { compileUnit, openObjCache, readInline, type MachineSpec, type ObjCache } from "./codegen/llvm-task.ts";
import { discoverMacros, namedEntries, archivePath, projectDirOf, readProjectLithConfig, resolveProjectLib, type LithConfig, type PluginCommand } from "./project/lith-config.ts";
import { dispatchPluginCommand } from "./project/plugin-command.ts";
import { BackendStageError, compileDevObjects, devEmitContext, emitDevUnits, emitting, llvmLevelForMode, llvmPipeline, liveInstances, refreshDevObjects, rtBindingsOf, type EmissionContext, type BackendInput, type DriverPool, type MirLowering } from "./pipeline.ts";
import { encodeRequirements, headlessClosure, nativeRequirements, type NativeRequirements, appModulesOf, writeAppModules, type AppModule } from "./project/app-modules.ts";
import { buildSwift } from "./toolchain/swift.ts";
import { FfiSurface } from "./commands/surface.ts";
import { explain } from "./commands/project.ts";
import { shardIndex, verifyDarwinObject, type ShardIndex } from "./toolchain/archive.ts";
import { androidFirmware, darwinObjectVersion, mobileTarget, entryFormFor } from "./packaging/mobile.ts";
import { linuxGnu } from "./toolchain/toolchain.ts";
import { quoteStr } from "./workers/macro-worker-program.ts";
import { ALL_TARGET_TRIPLES, finishApkBuild, loadAppBundleConfig, resolveCrossTarget, writeAppBundle } from "./commands/mobile.ts";
import { checkArchiveSources, installedIndex, linuxLinkInputs, linkShards, runtimeLibraries, sharedLibraries, objectReferences, type SymbolSource, manifestFromRows, selectShards, resolveCodegen, resolveLinker, rustTriple, cpuBaseline, locateLiblith, prefixTarget, readLiblithManifest, resolveToolchain, type LiblithManifest, type Toolchain, type ToolchainOverrides } from "./project/prefix.ts";
import { intlDataProviderFor, type IntlDataProvider } from "./project/intl-data.ts";
import { TaskPool, maxJobs } from "./workers/scheduler.ts";
import { evalCompiler } from "./inspector/eval-jit.ts";
import { encodePacket } from "../host/cdp.ts";
import { InspectorGateway, type ListenInspector } from "./inspector/gateway.ts";
import { recordFs } from "./inspector/record-fs.ts";
import { inspectOrOffline } from "./commands/record-cli.ts";
import { defaultEndpoint } from "./inspector/endpoint.ts";
import { fileUrl } from "./inspector/source.ts";
import { assetObjects, assetPaths } from "./project/assets.ts";
import { programLicenses, readsLicenses, withLicenses } from "./packaging/licenses.ts";
import { BindgenUsageError, runBindgen } from "../bindgen/cli.ts";
import { IrError } from "../bindgen/ir.ts";
import { classifyWatchRestart, HOT_ACK_TIMEOUT_MS, HotConnection, HotImageState, type HotPlanResult } from "./watch/watch.ts";
import { USAGE, parseArgs, str, rejectUnavailable, type FactsCollector, type Parsed, type CommandResult } from "./commands/build-args.ts";
import { UsageError } from "./commands/args.ts";
import { stopProgram } from "./watch/stop-program.ts";
import { formatDiag, CompileFailure, prepareMacros, frontEnd, type CompilationInput, type PreparedMacros, type WatchCallbackContext } from "./frontend.ts";
import { tripleOs } from "../util/target.ts";
export { USAGE, parseArgs };

export interface RunningProgram {
  readonly exited: Promise<number>;
  /** SIGTERM unless told otherwise. */
  kill(signal?: string): void;
}

export interface ProgramCapture {
  readonly cwd: string;
  stdout: string;
  stderr: string;
  signal: string | null;
}

export interface WatchChange extends FileChange {
  readonly reload?: "hard" | "soft";
  readonly events?: readonly number[];
  /** Not a change: the program that has this record ended. In the one queue, so neither can be missed for the other. */
  readonly ended?: ProgramEnd;
}

/** The end of one started program. Subscribed to once; a commit in flight hears of it by `wake`. */
interface ProgramEnd { code?: number; wake?: ((code: number) => void) | undefined }

export interface WatchChanges extends AsyncIterable<WatchChange> {
  enqueue(change: WatchChange): void;
  /** Update the watched directory set when new cross-directory imports appear. */
  update?(dirs: readonly string[]): void;
  /** Drain any already-queued changes from the same debounce burst so multi-file edits compile atomically. */
  drain?(): WatchChange[];
  close(): void;
}

export interface WatchSupport {
  report(event: unknown): void;
  library(): string;
  acquireDevSession(library: string, file: string): () => void;
  listenInspector: ListenInspector;
  start(path: string, args: readonly string[], dev: Record<string, string>, write?: (text: string) => void): RunningProgram;
  changes(target: string | readonly string[]): WatchChanges;
}

export interface CommandServices {
  compile(args: readonly string[], result?: CommandResult): Promise<number>;
  /** The logical slots a project's link closure can reach (analyzeProject); `metadata` reads the fetched target metadata. */
  runtimeNeeds(target: string, text: string, abi: string, metadata: (path: string) => Uint8Array | undefined): Promise<Set<string>>;
}
type MacroExecution = { kind: "native"; openJit(llvm: Llvm): ProgramJit; start: (program: ProgramEntries) => ProgramWorker } | {
  kind: "in-process";
  load(entry: string): Promise<{
    readonly macro: MacroEntry["macro"];
    readonly finalize?: MacroEntry["finalize"] | undefined;
    /** The macro program that was loaded: every file the entry imports at run time, transitively (absolute path), with the digest of the text that runs. */
    readonly sources: ReadonlyMap<string, string>;
  }>;
};

export interface CliHost extends DriverHost {
  readonly commands: CommandIO;
  readonly control: ControlIO;
  readonly assetDirectory: (dir: string) => string[];
  readonly workers: WorkerHost;
  stdout(text: string): void;
  stderr(text: string): void;
  cwd(): string;
  resolvePath(path: string): string;
  /** Read-only file system of the front end. */
  readonly frontendFs: ReadonlyFileSystem;
  readonly macros: MacroExecution;
  /** Opens a session of the checker that this host has, in the (temporary) directory of the project. Its threads are those of the pool. */
  openChecker(cwd: string, pool: DriverPool | undefined, opts: TirClientOptions): TirClient;
  /** std package root and the tsconfig.json of @typelith/tsconfig (the temporary project extends it; it sets the required checker switches). */
  readonly stdRoot: string;
  readonly baseTsconfig: string;
  /**
   * The toolchain's own compiler sources (`<prefix>/lib/lith/compiler/src`; never derived from `stdRoot`'s real
   * path, so a `cp -RL` prefix is self-contained): the MacroWorker program imports its handler from here.
   */
  readonly compilerSrc: string;
  /** The toolchain's LLVM package root (`<prefix>/lib/lith/llvm`): the only importers allowed `lith:internal:jit`. */
  readonly llvmRoot: string;
  /** Content hash of a directory tree (driver/cache/tree-hash.ts; node_modules skipped). */
  fileSha256(path: string): string;
  treeHash(dir: string): string;
  /** Path of libLLVM (the main thread and each Worker open their own copy and share this process's InitGate). */
  readonly libllvm: string;
  openLlvm(): Llvm;
  runtimeSymbols(): bigint;
  readonly openRemoteJit: (path: string, page: number) => RemoteHotJit;
  /** Toolchain sources outside LITH_HOME (the Node host supplies liblith.a, the allocator and clang from a checkout); undefined items are found under LITH_HOME. */
  toolchainOverrides(): ToolchainOverrides;
  /** Cache root (when --cache-dir is not given) and the inputs of the tier0 version items. */
  defaultCacheDir(): string;
  /** With `withLlvm` false (`lith check`) libLLVM is not touched: the L6 version item (obj) is unavailable and the caller does not use L6. */
  cacheInputs(optionsFingerprint: string, withLlvm: boolean): CacheInputs;
  /** A new directory under `parent` (the system's temporary directory by default) that a signal removes too. */
  makeTempDir(prefix: string, parent?: string): string;
  removeDir(path: string): void;
  /** Inherit stdio, stream stdout to a callback, or fill both captured streams before `exited` settles. */
  start(path: string, args: readonly string[], propagateSpawnError?: boolean, output?: ((text: string) => void) | ProgramCapture): RunningProgram;
  /** Host support for `lith watch --run` (remote ORC shim, signed TCP channel, directory watching). */
  readonly watchSupport?: WatchSupport | undefined;
  now(): number;
}

export { sourceDirsOf, watchedDirsOf, isMissingCandidateChange, isIgnoredWatchPath, isRelevantDependencyChange, isRelevantWatchChange } from "./watch/watch-paths.ts";

/** The standard library that inspected programs are compiled with, from the installed toolchain. */
function inspectedStd(host: CliHost, index: ShardIndex): string {
  const dir = host.join(index.dir, "inspect-std");
  if (!host.exists(host.join(dir, "internal-system.d.ts"))) throw new Error("error[LITH-TC-002]: missing " + dir + ", which inspected programs are compiled with"
    + "\n  fix: run `lith toolchain prepare --all`");
  return dir;
}

/** `LITH_BUILD_STATS=1`: a line that says what the release passes did, for the tools that add it up over many programs. */
function releaseStats(host: CliHost): ((r: ReleaseResult) => void) | undefined {
  if (host.env("LITH_BUILD_STATS") !== "1") return undefined;
  return r => {
    const passes: Record<string, object> = {};
    for (const [name, pass] of r.stats) passes[name] = pass;
    host.stderr(`lith release stats: ${encodePacket({ applications: r.applications, passes, tfa: r.tfa })}\n`);
  };
}

function mirLoweringOf(host: CliHost, p: Parsed): MirLowering | undefined {
  if (!p.flags.has("--release")) return undefined;
  const options: { -readonly [K in keyof ReleaseOptions]: ReleaseOptions[K] } = {};
  if (host.env("LITH_VERIFY_MIR") === "1") options.verifyEachPass = true;
  const limit = str(p, "--opt-bisect-limit");
  if (limit !== undefined) {
    const n = Number(limit);
    if (limit.trim() === "" || !Number.isSafeInteger(n) || n < -1) throw new UsageError(`--opt-bisect-limit needs an integer ≥ -1, got ${limit}`);
    options.optBisectLimit = n;
    options.trace = (line) => host.stderr(`${line}\n`);
  }
  const disabled = str(p, "--disable-pass");
  if (disabled !== undefined) {
    const names = disabled.split(",").filter((n) => n !== "");
    for (const n of names) if (!RELEASE_PASSES.includes(n)) throw new UsageError(`--disable-pass: unknown pass ${n} (available: ${RELEASE_PASSES.join(", ")})`);
    options.disabled = new Set(names);
  }
  const facts = p.facts;
  if (facts === undefined) return releaseLowering(options, releaseStats(host));
  return (view, hirModules) => {
    const log = new FateLog(view);
    const mods = releaseLowering({ ...options, fates: log })(view, hirModules);
    const emitted = new Set<MirInstance>(liveInstances(view, mods.flatMap(m => m.instances)));
    facts.report = () => log.report(emitted, facts.sources);
    return mods;
  };
}

/** `lith inspect facts --escape …` (commands/facts.ts): a release build to .ll with the fate log, then the report. */
async function inspectFacts(host: CliHost, argv: readonly string[], json: boolean, timing: Map<string, number>): Promise<number> {
  let request;
  try { request = factsRequest(argv); } catch (e) { throw new UsageError((e as Error).message); }
  const p = parseArgs(["build", ...request.build]);
  p.flags.set("--release", true);
  p.flags.set("--emit", "ll");
  const temp = str(p, "-o") === undefined ? host.makeTempDir("lith-facts-") : undefined;
  if (temp !== undefined) p.flags.set("-o", temp);
  if (json) p.flags.set("--json", true);
  rejectUnavailable(p);
  const facts: FactsCollector = {};
  p.facts = facts;
  const result: CommandResult = { diagnostics: [] };
  p.result = result;
  try {
    let code: number;
    try {
      code = await buildOrRun(host, p, timing);
    } catch (e) {
      if (!json || !(e instanceof CompileFailure) || !result.diagnostics.length) throw e;
      code = 1;
    }
    if (code !== 0 || facts.report === undefined) {
      if (json) host.stdout(resultPacket("inspect", code || 1, { diagnostics: result.diagnostics.map(d => diagnostic(host, d)) }) + "\n");
      return code || 1;
    }
    const report = facts.report();
    host.stdout((json ? resultPacket("inspect", 0, report) : formatEscape(report)) + "\n");
    return 0;
  } finally {
    if (temp !== undefined) host.removeDir(temp);
  }
}

function jobsOf(host: CliHost, p: Parsed): number {
  const j = str(p, "--jobs");
  if (j === undefined) return maxJobs((n) => host.env(n), host.workers.logicalCpus);
  const n = Number(j);
  if (!Number.isSafeInteger(n) || n < 1) throw new UsageError(`--jobs needs a positive integer, got ${j}`);
  return n;
}

function fromLl(host: CliHost, p: Parsed): number {
  const input = p.entry;
  const output = str(p, "-o");
  if (input === undefined || output === undefined) throw new UsageError("--from ll needs <unit.ll> and -o <unit.o>");
  const llvm = host.openLlvm();
  try {
    const optLevel = llvmLevelForMode(p.flags.has("--release"));
    const level = Number(str(p, "--codegen-level") ?? optLevel);
    if (!Number.isSafeInteger(level) || level < 0 || level > 3) throw new UsageError("--codegen-level must be 0..3");
    const requested = str(p, "--target");
    const mobile = requested === undefined ? undefined : mobileTarget(requested);
    const spec: MachineSpec = {
      triple: mobile?.triple ?? requested ?? llvm.hostTriple(),
      cpu: str(p, "--cpu") ?? (requested === undefined ? cpuBaseline(host.platform, host.arch) : "generic"),
      features: str(p, "--features") ?? "",
      level,
    };
    const llPath = host.resolvePath(input);
    const text = new TextDecoder().decode(host.readFile(llPath));
    const name = llPath.replace(/^.*[\\/]/, "").replace(/\.ll$/, "");
    const inlineDir = str(p, "--inline-bitcode");
    const inline = inlineDir === undefined ? undefined : readInline(host, host.resolvePath(inlineDir));
    const object = compileUnit(host, llvm, { unit: { name, llText: text }, spec, pipeline: str(p, "--llvm-pipeline") ?? llvmPipeline(optLevel), llPath, crashDir: undefined, inline });
    if (mobile?.darwin) verifyDarwinObject(object, output, mobile.darwin);
    const path = host.resolvePath(output);
    host.mkdirp(posixDirname(path));
    host.writeFile(path, object);
    return 0;
  } finally {
    llvm.close();
  }
}

export function defaultOutput(host: CliHost, entry: string, os: string | undefined): string {
  const base = entry.replace(/^.*[\\/]/, "").replace(/\.[cm]?tsx?$/, "");
  const name = readProjectLithConfig(host.frontendFs, entry)?.name.split("/").pop();
  const dir = host.join(host.cwd(), "dist");
  const raw = name && /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(name) ? name : base;
  // `.exe` is what the target runs, not what the host does
  const file = (os ?? (host.platform === "win32" ? "windows" : "")) === "windows" && !raw.endsWith(".exe") ? `${raw}.exe` : raw;
  return host.join(dir, file);
}

function targetOf(host: CliHost, p: Parsed): CompilationInput {
  const fail = (message: string): never => { throw new UsageError(message); };
  const { os, mobile } = resolveCrossTarget(host, str(p, "--target"), p.command, frontEndOnly(p, str(p, "--emit")), str(p, "--entry"), p.flags.has("--apk"), fail);
  const project = str(p, "--project");
  if (project !== undefined && p.entry !== undefined) throw new UsageError("give only one of --project and <entry.ts>");
  const args = new Map<string, string>();
  for (const [name, path] of p.named ?? []) args.set(name, host.resolvePath(path));
  const input = project ? undefined : p.entry ?? args.get("main") ?? inferEntry(host);
  const entry = input && host.resolvePath(input);
  if (entry && !host.exists(entry)) throw new UsageError(`entry does not exist: ${entry}`);
  const dir = entry ? entryProjectRoot(host, entry) ?? posixDirname(entry) : host.cwd();
  const tsconfig = project ? host.resolvePath(project) : host.join(dir, "tsconfig.json");
  const root = posixDirname(tsconfig);
  const app = loadAppBundleConfig(host, root, p.flags.has("--bundle-app") || p.flags.has("--apk"), fail);
  const roots = namedEntries(host.frontendFs, tsconfig, entry || undefined, args, app);
  const entries = roots.size ? roots : undefined;
  if (project !== undefined || !entry && entries) {
    if (!host.exists(tsconfig)) throw new UsageError(`project file does not exist: ${tsconfig}`);
    if (p.command === "build" && str(p, "--emit") === undefined && str(p, "-o") === undefined) throw new UsageError("build --project needs -o <executable>");
    return { kind: "project", tsconfig, mobile, os, entries, app };
  }
  if (!entry) throw new UsageError(`${p.command} needs an entry .ts or --project <tsconfig.json>`);
  return { kind: "entry", entry, mobile, os, entries, app, baseConfig: host.exists(tsconfig) ? tsconfig : undefined };
}

function frontEndOnly(p: Parsed, emit: string | undefined): boolean {
  return p.command === "check" || emit === "hir";
}

function writeHirSegments(host: CliHost, dir: string, fe: BackendInput): void {
  host.mkdirp(dir);
  let index = "";
  let i = 0;
  for (const [key, seg] of fe.hirModules) {
    const b = encodeTreeSeg(seg);
    host.writeFile(host.join(dir, `${i}.hir`), new Uint8Array(b.buffer, b.byteOffset, b.byteLength));
    index += `${i} ${key}\n`;
    i++;
  }
  host.writeFile(host.join(dir, "modules.txt"), index);
}

async function runProgram(host: CliHost, output: string, args: readonly string[], propagateSpawnError = false): Promise<number> {
  return host.start(output, args, propagateSpawnError).exited;
}

/**
 * `watch` until its program runs: a first build that fails on the sources is reported, and the next save starts over (new
 * session, macros included). Anything else that goes wrong ends the command.
 */
/** What the first build of a watch is doing: a line at once, and another for every ten seconds it goes on. */
function buildProgress(host: CliHost, entry: string): { step(what: string): void; done(): void } {
  const started = host.now();
  let doing = "preparing", said = started;
  const say = (): void => {
    said = host.now();
    host.stderr(`[hot-build] ${doing} (${Math.round((said - started) / 1000)} s)\n`);
  };
  host.stderr(`[hot-build] ${entry}\n`);
  const timer = setInterval(say, 10000);
  return {
    step: (what): void => {
      // The main thread may have been too busy for the timer
      if (host.now() - said >= 10000) say();
      doing = what;
    },
    done: (): void => { clearInterval(timer); },
  };
}

async function firstBuild(host: CliHost, p: Parsed, entry: string, build: () => Promise<number>): Promise<number> {
  const result = p.result ??= { diagnostics: [] };
  const known = watchKnown(entry);
  for (;;) {
    const progress = buildProgress(host, entry);
    const over = (): void => {
      progress.done();
      result.step = undefined;
    };
    result.step = what => {
      if (what === undefined) over();
      else progress.step(what);
    };
    result.inputs = [];
    try { return await build(); }
    catch (e) {
      over();
      if (!(e instanceof CompileFailure || e instanceof BackendStageError)) throw e;
      host.stderr(failureText(e));
      if (p.flags.has("--json")) {
        host.stdout(resultPacket("dev", 1, { revision: 0, entry, state: "error", code: "compile", diagnostics: result.diagnostics, diagnostic: e.message }) + "\n");
      }
      result.diagnostics.length = 0;
      const edits = editsOf(host, entry, known);
      try { if (!await edits.next(result.inputs, result.current)) return 1; }
      finally { edits.close(); }
      result.current = undefined;
    } finally { over(); }
  }
}

function failureText(e: CompileFailure | BackendStageError): string {
  if (e instanceof CompileFailure) return `lith: compilation failed (${e.message})\n`;
  return `lith: ${e.stage === "emit" ? (e.ice ? "internal compiler error (ICE)" : "emit failed") : "LLVM failed"}: ${e.message}\n`;
}

async function buildOrRun(host: CliHost, p: Parsed, timing: Map<string, number>, sources?: SourceReads): Promise<number> {
  if (str(p, "--from") === "ll") return fromLl(host, p);
  const target = targetOf(host, p);
  if (p.command === "check" && !p.flags.has("--no-cache") && host.control && host.watchSupport && !target.os && !target.entries && !p.flags.has("--all-targets") && !p.flags.has("--lib")) {
    const entry = target.kind === "entry" ? target.entry : target.tsconfig;
    const live = await residentCheck(host.control, host.cwd(), host.watchSupport, entry, text => host.stderr(text));
    if (live) {
      const lib = resolveProjectLib(host.frontendFs, entry, rustTriple(host.platform, host.arch));
      if (lib !== undefined) checkArchiveSources(host, host.toolchainOverrides(), lib);
      const { ok, diagnostics } = live.checked;
      if (p.result) {
        p.result.resident = true;
        p.result.revision = live.revision;
        p.result.diagnostics.push(...diagnostics);
        if (live.inputs) p.result.inputs?.push(live.inputs);
      }
      for (const d of diagnostics) host.stderr(formatDiag(d, d.severity) + "\n");
      return ok ? 0 : 1;
    }
  }
  const cacheDir = p.flags.has("--no-cache") ? undefined : (str(p, "--cache-dir") !== undefined ? host.resolvePath(str(p, "--cache-dir")!) : host.defaultCacheDir());
  const emit = str(p, "--emit");
  const lowerMir = mirLoweringOf(host, p);
  const jobs = jobsOf(host, p);
  const libllvm = frontEndOnly(p, emit) ? undefined : host.libllvm;
  const pool: DriverPool | undefined = jobs > 1 ? TaskPool.open(host.workers, { libllvm }, jobs) : undefined;
  try {
    if (p.flags.has("--all-targets")) {
      for (const triple of ALL_TARGET_TRIPLES) {
        const flags = new Map(p.flags);
        flags.set("--target", triple);
        const variant = targetOf(host, { ...p, flags });
        await afterPoolStart(host, p, timing, variant, cacheDir, emit, pool, jobs, lowerMir, sources);
      }
      return await afterPoolStart(host, p, timing, { ...target, contract: true }, cacheDir, emit, pool, jobs, lowerMir, sources);
    }
    if (p.command === "watch") p.session = { promote: false };
    const build = () => afterPoolStart(host, p, timing, target, cacheDir, emit, pool, jobs, lowerMir, sources);
    const status = p.command === "watch" ? await firstBuild(host, p, target.kind === "entry" ? target.entry : target.tsconfig, build) : await build();
    if (!p.session?.promote) return status;
    p.flags.set("--inspect", "0");
    host.stderr("[hot-restart] enabling inspector\n");
    return await build();
  } finally {
    try { await p.session?.gateway?.close(); }
    finally { p.session?.release?.(); await pool?.close(); }
  }
}

/** The macros of a build, which a watch replaces when their sources change. */
interface MacroSlot {
  prepared(): PreparedMacros | undefined;
  /** Builds them again and returns the session that expands with them; throws and keeps the old ones if they do not build. */
  reload(ctx: WatchCallbackContext, failedReads: WatchInputs[]): Promise<FrontendSession>;
}

async function runWatchLoop(host: CliHost, ...rest: WatchLoopArgs): Promise<number> {
  const dir = host.makeTempDir("lith-watch-");
  try {
    const llvm = host.openLlvm();
    try { return await watchLoop(dir, llvm, host, ...rest); }
    finally { llvm.close(); }
  } finally { host.removeDir(dir); }
}

type WatchLoopArgs = Parameters<typeof watchLoop> extends [string, Llvm, CliHost, ...infer Rest] ? Rest : never;

/** `dir` and `llvm` are the caller's to release. */
async function watchLoop(
  dir: string,
  llvm: Llvm,
  host: CliHost,
  p: Parsed,
  target: CompilationInput,
  cacheDir: string | undefined,
  pool: DriverPool | undefined,
  foundManifest: LiblithManifest | undefined,
  overrides: ToolchainOverrides,
  ctx: WatchCallbackContext,
  macros: MacroSlot,
): Promise<number> {
  const ws = host.watchSupport;
  if (ws === undefined) throw new UsageError("this host does not support lith watch");
  const { versions, dependencies } = ctx;
  let session = ctx.session;
  let fe: FrontendSuccessOutput = ctx.fe;
  const targetFile = target.kind === "entry" ? target.entry : target.tsconfig;
  let child: RunningProgram | undefined;
  let end: ProgramEnd = {};
  let gateway: InspectorGateway | undefined;
  let conn: HotConnection | undefined;
  let refresh: Promise<void> = Promise.resolve();
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingRefresh: { epoch: number; fe: FrontendSuccessOutput; codegen: LiblithManifest; readonly modules: Set<string> } | undefined;
  let epoch = 0;
  let revision = 0;
  let rolledBack = false;

  const toolchain: Toolchain = resolveToolchain(host, llvm.hostTriple(), overrides, foundManifest);
  const manifest: LiblithManifest = foundManifest ?? readLiblithManifest(host.readFile(toolchain.liblith), toolchain.liblith);
  const lineTables = manifest.inspect === true || !p.flags.has("--no-line-tables");
  const watchManifest = { ...manifest, framePointers: lineTables, lineTables };
  const intlData: IntlDataProvider = intlDataProviderFor(host, toolchain.intlDatagen, cacheDir, targetFile);
  const objCache: ObjCache | undefined =
    cacheDir !== undefined && versions !== undefined ? openObjCache(host, cacheDir, versions.obj, text => host.stderr(text)) : undefined;
  const patchSpec: MachineSpec = { triple: toolchain.triple, cpu: toolchain.cpu, features: toolchain.features, level: 1 };
  const patchPipeline = llvmPipeline(1);

  const stopChild = async (): Promise<void> => {
    conn?.dispose();
    conn = undefined;
    if (child !== undefined) {
      await stopProgram(child);
      child = undefined;
    }
  };

  // The coalesced background L6 refresh of the modules hot patches replaced (epoch-zero objects for the next start).
  const startPendingRefresh = (): void => {
    const req = pendingRefresh;
    pendingRefresh = undefined;
    if (req === undefined) return;
    const refreshWorkDir = host.join(dir, `refresh-${req.epoch}`);
    const job = (async () => {
      try {
        const prepStart = host.now();
        const pending = refreshDevObjects(
          {
            frontend: req.fe,
            host,
            llvm,
            toolchain,
            manifest: { ...watchManifest, ...req.codegen },
            workDir: refreshWorkDir,
            objCache,
            pool,
            llvmLevel: 1,
            rt: watchRt,
            hirSabCache: refreshHirSabCache,
          },
          req.modules,
        );
        if (host.env("LITH_TIMING") === "1") host.stderr(`hot cache prepare: ${Math.round(host.now() - prepStart)}ms\n`);
        const result = await pending;
        if (host.env("LITH_TIMING") === "1") host.stderr(`hot cache: refreshed ${result.units.length} epoch-zero modules\n`);
      } catch (e) {
        host.stderr(`hot cache: ${e instanceof Error ? e.message : String(e)}\n`);
      } finally {
        host.removeDir(refreshWorkDir);
      }
    })();
    refresh = Promise.all([refresh, job]).then(() => {});
  };

  let state: HotImageState;
  // Cache parsed RtBindingTable + { program, stdIndex, view, native } across watch edits;
  // when program & stdIndex are unchanged, refresh the live segments map in place instead of rebuilding view/native.
  const watchRt = rtBindingsOf(watchManifest);
  const refreshHirSabCache = new Map<string, { readonly seg: ReadableSeg; readonly sab: AlignedBuffer8 }>();
  let cachedEmit: {
    program: BackendInput["program"];
    stdIndex: unknown;
    segments: Map<string, ReadableSeg>;
    ctx: EmissionContext;
  } | undefined;
  const emitCtxFor = (nextFe: BackendInput): EmissionContext => {
    if (cachedEmit !== undefined && cachedEmit.program === nextFe.program && cachedEmit.stdIndex === nextFe.std?.index) {
      cachedEmit.segments.clear();
      for (const [k, s] of nextFe.hirModules) cachedEmit.segments.set(k, s);
      return { ...cachedEmit.ctx, hirModules: nextFe.hirModules, sourceBytes: nextFe.sourceBytes };
    }
    const segments = new Map<string, ReadableSeg>(nextFe.hirModules);
    const ctx = devEmitContext({ ...nextFe, hirModules: segments }, { ...watchManifest, ...candidate.codegen }, watchRt);
    cachedEmit = { program: nextFe.program, stdIndex: nextFe.std?.index, segments, ctx };
    return { ...ctx, hirModules: nextFe.hirModules, sourceBytes: nextFe.sourceBytes };
  };

  // The shards the running image linked (runtimeLink's closure); a hot patch needing another one restarts.
  const surface = new FfiSurface();
  const watchOs = target.os ?? tripleOs(rustTriple(host.platform, host.arch))!;
  const scanNative = (feOut: FrontendSuccessOutput): {
    readonly needs: NativeRequirements;
    readonly watched: Set<string>;
    readonly absent: Set<string>;
    readonly key: string;
  } => {
    const reads = sourceReads();
    const needs = nativeRequirements(host, feOut.moduleFiles ?? new Map(), feOut.executedModules ?? runtimeNeeds(feOut), watchOs, new Set(), {
      fs: digestReads(host.frontendFs, reads),
      absent: reads.absent,
    });
    const parts: string[] = [];
    for (const k of ["frameworks", "importLibraries", "swiftModules", "swiftSources"]) {
      const vals = needs.get(k);
      if (vals !== undefined && vals.length > 0) parts.push(k, String(vals.length), ...vals);
    }
    for (const [f, d] of [...reads.files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!f.endsWith("/lith-native.json")) parts.push("file:" + f, d ?? "");
    }
    return { needs, watched: new Set(reads.files.keys()), absent: new Set(reads.absent), key: encodePacket(parts) };
  };
  let candidate = runtimePlan(overrides.index, manifest, fe, surface);
  let candidateNative = scanNative(fe);
  let committed = candidate;
  let committedNativeKey = candidateNative.key;
  let nativeWatched = candidateNative.watched;
  let nativeAbsent = candidateNative.absent;
  let resident = candidate.roots;
  /** The directory of the running image. One that was not taken over has the next one's name. */
  let imageDir: string | undefined;
  const buildAndStart = async (phase?: (name: string) => void, reason?: string): Promise<{
    readonly exitedCode?: number | undefined;
    readonly superseded?: boolean;
  }> => {
    preflight(host, candidate, fe);
    p.result?.step?.("generating code");
    let embeddedGroups: string[] = [];
    const buildDir = host.join(dir, `build-${epoch}`);
    const output = host.join(buildDir, host.platform === "win32" ? `prog-${epoch}.exe` : `prog-${epoch}`);
    let nextState: HotImageState | undefined;
    const { objects } = await compileDevObjects({
      initialImage: (ctx, mods) => { nextState = new HotImageState(ctx, mods); },
      discardText: true,
      frontend: fe,
      host,
      llvm,
      toolchain,
      manifest: { ...watchManifest, ...candidate.codegen },
      workDir: buildDir,
      objCache,
      pool,
      intlData: (groups, work) => {
        embeddedGroups = [...groups];
        return intlData(groups, work);
      },
      llvmLevel: 1,
    });
    phase?.("rebuild");
    const plan = runtimeLink(host, toolchain, candidate, fe, objects);
    const swift = await buildSwift(host, candidateNative.needs, toolchain.darwin, buildDir);
    const linkTc = swift === undefined ? plan.tc : { ...plan.tc, systemLibs: [...plan.tc.systemLibs, ...swift.linkFlags] };
    const links = [...plan.links];
    for (const framework of candidateNative.needs.get("frameworks") ?? []) links.push({ os: watchOs, framework });
    for (const lib of candidateNative.needs.get("importLibraries") ?? []) links.push({ os: watchOs, lib });
    const shared = runtimeLibraries(host, overrides, manifest.triple, links, output);
    const devInspect = host.join(posixDirname(toolchain.liblith), "dev-inspect.a");
    const inputs = manifest.inspect && !overrides.index && host.exists(devInspect) ? [...objects, devInspect] : objects;
    let assets = fe.assets;
    if (readsLicenses(fe)) {
      const file = host.join(buildDir, "licenses.txt");
      host.writeFile(file, programLicenses(host, { fe, objects, shared, links, archive: toolchain.liblith, index: overrides.index, members: plan.members, prefixDir: prefixTarget(host, overrides, manifest.triple) }).text);
      assets = withLicenses(assets, file);
    }
    p.result?.step?.("linking");
    await linkProgram(host, linkTc, [...inputs, ...swift?.objects ?? [], ...await assetObjects(host, toolchain, buildDir, assets, true)], output, forDev(links), lineTables);
    for (const lib of shared) host.writeFileAtomic(lib.to, host.readFile(lib.file));
    phase?.("relink");
    // All fallible preparation runs alongside the live process. Only the
    // handoff is exclusive, including database and port ownership.
    if (!nextState) throw new Error("missing initial hot image");
    phase?.("preflight");
    if (epoch > 0 && gateway) {
      await gateway.hot.running();
      // An in-place save can leave a valid but empty entry at snapshot time.
      // Keep the live image and its debugger until the newer edit is processed.
      if (child && !session.userSourcesCurrent()) return { superseded: true };
      if (reason !== undefined) host.stderr(reason + "\n");
      gateway.restart();
    }
    if (manifest.inspect) gateway?.registerImage(0, fe, nextState.inspectBodies());
    await stopChild();
    if (imageDir !== undefined) host.removeDir(imageDir);
    imageDir = buildDir;
    phase?.("stop");
    rolledBack = false;
    state = nextState;
    epoch++;
    if (!gateway) throw new Error("missing dev gateway");
    // Publish both discovery signals once we can service attach requests,
    // before waiting for the child that --inspect-brk deliberately holds.
    if (epoch === 1) {
      host.writeFileAtomic(discovery, new TextEncoder().encode(encodePacket({
        pid: gateway.pid, host: "127.0.0.1", port: gateway.port, controlToken: gateway.controlToken,
        entry: targetFile, target: toolchain.triple, inspectShard: !!manifest.inspect, startedAt: Date.now(),
      })), true, 0o600); // the token runs code in the app: no other user may read it
      host.keepPrivate(devDir, discovery); // nor what the session records beside it
      if (manifest.inspect) host.stderr("Debugger listening on ws://127.0.0.1:" + gateway.port + "/node\n");
    }
    p.result?.step?.();
    child = ws.start(output, p.programArgs, gateway.env(!!manifest.hot), p.flags.has("--json")
      ? text => host.stdout(resultPacket("dev", 0, { stdout: text }) + "\n")
      : undefined);
    const own: ProgramEnd = end = {};
    child.exited.then(code => {
      own.code = code;
      own.wake?.(code);
      changes.enqueue({ path: targetFile, kind: "update", ended: own });
    }, () => {}); // a program that did not start: the race below reports it
    resident = plan.slots;
    // Only data actually emitted into this image can serve a later patch.
    committed = { ...candidate, intl: embeddedGroups };
    committedNativeKey = candidateNative.key;
    if (!manifest.hot) {
      // Archive lacks `hot` capability: run without hot channel (restarts on every edit).
      return {};
    }
    let looking: ReturnType<typeof setInterval> | undefined;
    // Short-lived CLI may exit before opening the hot channel — race open() with child.exited!
    const opening = HotConnection.open(gateway.hot.channel(gateway.channel), ws.library(), host.openRemoteJit).then(
      (c) => ({ kind: "open" as const, conn: c }),
      (err: unknown) => ({ kind: "err" as const, err }),
    );
    const opened = await Promise.race([
      opening,
      child.exited.then((code) => ({ kind: "exit" as const, code })),
      // It connects at its first idle moment, which a program stuck in its modules never has: a save takes its place.
      // With --inspect-brk it waits on purpose.
      new Promise<{ readonly kind: "stuck" }>(resolve => {
        if (!p.flags.has("--inspect-brk")) looking = setInterval(() => { if (saveWaits()) resolve({ kind: "stuck" }); }, 1000);
      }),
    ]).finally(() => clearInterval(looking));
    if (opened.kind === "stuck") {
      void opening.then(late => { if (late.kind === "open") late.conn.dispose(); });
      return {};
    }
    if (opened.kind === "exit") {
      child = undefined;
      return { exitedCode: opened.code };
    }
    if (opened.kind === "err") {
      // Wait briefly to see if the child already exited cleanly (short-lived CLI closed its TCP connection on exit).
      const maybeCode = await Promise.race([
        child.exited.then((code) => code),
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 100)),
      ]);
      if (maybeCode !== undefined) {
        child = undefined;
        return { exitedCode: maybeCode };
      }
      throw opened.err;
    }
    conn = opened.conn;
    host.stderr("[hot-ready]\n");
    return {};
  };

  const ignoredDirs = [dir, ...(cacheDir !== undefined ? [cacheDir] : [])];
  // What a round depends on: the sources the session read and the project files the macros read (one set: a change to
  // either starts a round; the second kind is not a source file: the session re-reads it when it validates the
  // `macroInputs` of the modules whose expansions read it, so only those modules re-expand)
  const project = readProjectLithConfig(host.frontendFs, targetFile);
  const root = projectDirOf(host.frontendFs, targetFile);
  // What this command read once, before its first build
  const settings = (config: LithConfig | undefined): string => encodePacket([config?.macro, config?.macros, config?.lib, config?.toolchain, config?.locales]);
  const startSettings = settings(project?.config);
  const inputsOf = (inputs: ReadonlySet<string>): Set<string> =>
    new Set([...inputs].map(p => physicalMacroInput(root, p)));
  let round: FrontendOutput | undefined = fe;
  /** What `lith check` would say of the sources read last; undefined when this session cannot tell. */
  const checked = (): SourceCheck | undefined => {
    if (round === undefined || p.flags.has("--lib") || !macrosCurrent()) return undefined;
    try {
      if (projectDirOf(host.frontendFs, targetFile) !== root) return undefined;
      if (settings(readProjectLithConfig(host.frontendFs, targetFile)?.config) !== startSettings) return undefined;
      // Macros are told that this is an inspected build, which a check is not
      if (manifest.inspect && discoverMacros(host.frontendFs, targetFile).length > 0) return undefined;
      if (!round.ok) return { ok: false, diagnostics: round.diagnostics };
      nativeRequirements(host, round.moduleFiles ?? new Map(), round.executedModules ?? runtimeNeeds(round), tripleOs(rustTriple(host.platform, host.arch))!, new Set());
    } catch { return undefined; } // the check itself reports it
    return { ok: true, diagnostics: round.warnings };
  };
  let missing = new Set(dependencies.missingCandidateDirs);
  let missingFiles = new Set(dependencies.missingCandidates);
  let residentAssets = new Set(assetPaths(fe.assets).filter(p => host.exists(p)));
  let sources = new Set(dependencies.watchedFiles);
  let macroFiles = inputsOf(dependencies.macroInputs);
  /** The files of the macro programs: of the one that expands, and of a newer one that did not build. */
  let macroSources = new Set(macros.prepared()?.sources);
  /** The macros that expand are older than their sources. */
  let macrosStale = false;
  const macrosCurrent = (): boolean => !macrosStale && macros.prepared()?.current() !== false;
  const watchedFiles = (): ReadonlySet<string> => new Set([...sources, ...macroFiles, ...macroSources, ...nativeWatched, ...assetPaths(fe.assets)]);
  const nativeMissingDirs = (): string[] => [...nativeAbsent].map(posixDirname).filter(d => host.exists(d));
  const dirs = (): string[] => [...new Set([...watchedDirsOf(watchedFiles(), targetFile), ...missing, ...nativeMissingDirs()])].sort();
  const changes = ws.changes(dirs());
  const isRelevant = (c: WatchChange): boolean => c.ended === undefined && (c.reload !== undefined ||
    isRelevantDependencyChange(c.path, watchedFiles(), new Set(sourceDirsOf(sources, targetFile, root)),
      new Set([...missing, ...nativeMissingDirs()]), new Set([...missingFiles, ...nativeAbsent]), ignoredDirs, root));
  /** Whether a change that starts a round is in the queue, which stays as it is. */
  const saveWaits = (): boolean => {
    const queued = changes.drain?.() ?? [];
    for (const change of queued) changes.enqueue(change);
    return queued.some(isRelevant);
  };
  // Saved after the first build read it and before its directory was watched: no event will say so
  const saved = session.changedUserSource();
  if (saved !== undefined) changes.enqueue({ path: saved, kind: host.exists(saved) ? "update" : "delete" });
  const [macroSource] = macroSources;
  if (macroSource !== undefined && !macrosCurrent()) changes.enqueue({ path: macroSource, kind: "update" });
  const devDir = host.join(root, ".lith");
  // The dev session writes its discovery file and lock here: never a source change, even when the project root is a
  // directory where a missing candidate may appear (e2e-lapis-hot).
  ignoredDirs.push(devDir);
  const discovery = host.join(devDir, "dev.json");
  const lease = p.session!;
  try {
    host.mkdirp(devDir);
    if (!lease.release) {
      const library = ws.library();
      let unlock: () => void;
      try { unlock = ws.acquireDevSession(library, host.join(devDir, "dev.lock")); }
      catch (e) {
        if (/EACCES|EPERM/.test(String(e))) throw new Error(`Cannot write in ${devDir}: it is private to the user who owns it; run lith as that user, or remove it.`, { cause: e });
        throw new Error(lockRefused(host.control, root, targetFile), { cause: e });
      }
      lease.release = () => { try { host.cacheFs.remove(discovery); } finally { unlock(); } };
    }
    const ignore = host.join(devDir, ".gitignore");
    if (!host.exists(ignore)) host.writeFile(ignore, "*\n");
    const port = Number(str(p, "--inspect") ?? str(p, "--inspect-brk") ?? "0");
    const endpoint = host.env("LITH_DEV_ENDPOINT") ?? defaultEndpoint();
    gateway = lease.gateway ?? await InspectorGateway.open(ws.listenInspector, port, endpoint, fileUrl(targetFile), candidate.codegen.gui === true, p.flags.has("--inspect-brk"));
    if (lease.gateway) revision = gateway.status.revision;
    lease.gateway = gateway;
    gateway.enableRecords(recordFs(host), host.join(devDir, "records"), host.env("LITH_RECORD_PROFILE") ?? "");
    gateway.inspect = !!manifest.inspect;
    gateway.captureLogs = true;
    gateway.sourcesCurrent = () => session.userSourcesCurrent() && macrosCurrent();
    gateway.checked = checked;
    gateway.inputs = () => ({ watchedFiles: [...watchedFiles()], missingCandidates: [...missingFiles], missingCandidateDirs: [...missing] });
    if (manifest.inspect) {
      gateway.compileEval = evalCompiler(llText => {
        const llPath = host.join(dir, "eval.ll");
        host.writeFile(llPath, llText);
        return compileUnit(host, llvm, { unit: { name: "eval", llText }, spec: patchSpec,
          pipeline: patchPipeline, llPath, crashDir: undefined });
      }, page => host.openRemoteJit(ws.library(), page));
    }
    const initial = await buildAndStart();
    gateway.status = { revision, entry: targetFile, state: "ready", diagnostics: fe.warnings };
    if (p.flags.has("--json")) host.stdout(resultPacket("dev", 0, gateway.status) + "\n");
    /** The program ended by itself: 0 ends the watch, anything else is reported and the next save starts it again. */
    const ended = async (code: number): Promise<boolean> => {
      child = undefined;
      conn?.dispose();
      conn = undefined;
      if (code === 0) return true;
      // Ctrl-C reaches the program too: let the driver's own handler end the watch first
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      const diagnostic = `the program exited with code ${code}; the next save starts it again`;
      host.stderr(`[hot-error] ${diagnostic}\n`);
      const event = { revision, decision: "error", code: "runtime_exit", diagnostic };
      gateway!.status = { ...event, entry: targetFile, state: "error", diagnostics: [] };
      gateway!.log("error", diagnostic);
      if (p.flags.has("--json")) host.stdout(resultPacket("dev", 1, gateway!.status) + "\n");
      ws.report(event);
      return false;
    };
    if (initial.exitedCode !== undefined && await ended(initial.exitedCode)) return 0;

    const iterator = changes[Symbol.asyncIterator]();
    // RPC reloads enter the same queue as physical edits, so there is
    // always exactly one iterator read and a burst drains as one transaction.
    const request = (hard: boolean): void => changes.enqueue({
      path: targetFile, kind: "update", reload: hard ? "hard" : "soft",
    });
    gateway.reload = request;
    if (!manifest.inspect && overrides.index) {
      gateway.upgrade = () => {
        const index = installedIndex(host, overrides, "inspect");
        if (!index) throw Error("Missing inspection catalog");
        preflight(host, runtimePlan(index, manifestFromRows(index.rows, index.dir), fe, surface), fe);
        inspectedStd(host, index);
        lease.promote = true;
        request(true);
      };
    }
    let completed = false;
    /** What a round asked for that no round has delivered yet: a failed one leaves it to the next. */
    let owed = { paths: new Set<string>(), restart: false };
    /** What appeared on the way to a missing file and has had its round. */
    const appeared = new Set<string>();
    while (!completed) {
      const step = await iterator.next();
      if (step.done) break;
      const rawBatch: WatchChange[] = [step.value];
      if (changes.drain !== undefined) {
        for (const extra of changes.drain()) rawBatch.push(extra);
      }
      // Short-lived or self-terminating child exited; the end of a program that was replaced says nothing
      if (child !== undefined && end.code !== undefined && rawBatch.some(c => c.ended === end) && await ended(end.code)) return 0;
      if (lease.promote && !manifest.inspect) {
        gateway.status = { revision: revision + 1, entry: targetFile, state: "building", diagnostics: [] };
        return 0;
      }
      const tracked = watchedFiles();
      const forceRestart = owed.restart || rawBatch.some(c => c.reload === "hard");
      const readDirs = new Set(watchedDirsOf(tracked, targetFile));
      const batch = rawBatch.filter(isRelevant)
        // A directory that was replaced is a change of every file read from it
        .flatMap(c => !readDirs.has(posixNormalize(c.path)) ? [c] : [...tracked].filter(file => posixDirname(file) === posixNormalize(c.path))
          .map((path): WatchChange => ({ ...c, path, kind: host.exists(path) ? "update" : "delete" })));
      if (batch.length === 0) continue;
      const changedPaths = new Set([...owed.paths, ...batch.map(c => posixNormalize(c.path))]);
      if (refreshTimer !== undefined) {
        clearTimeout(refreshTimer);
        refreshTimer = undefined;
      }

      const t0 = host.now();
      const received = Date.now();
      const events = batch.flatMap(c => c.events ?? [received]).sort((a, b) => a - b);
      const merged = events.map(() => ++revision);
      merged.pop();
      const timing = host.env("LITH_TIMING") === "1";
      let tick = t0;
      let transferMs = 0;
      let stage = "plan";
      const phase = (name: string): void => {
        const now = host.now();
        ctx.phases.push({ name, ms: now - tick });
        if (name === "transfer") transferMs = now - tick;
        if (name === "link") stage = "transfer";
        if (name === "transfer") stage = "ack";
        if (timing) host.stderr(`hot phase ${name}: ${Math.round((now - tick) * 1000)}us\n`);
        tick = now;
      };
      if (timing) host.stderr(`hot watch: ${received}\n`);
      // a macro input is not a source: it is not reported to the session as a change (the session finds it changed when
      // it validates the inputs recorded with each module's HIR)
      const sourceChanges = batch.filter((c) => {
        const file = posixNormalize(c.path);
        return sources.has(file) || !macroFiles.has(file) && !macroSources.has(file);
      });
      gateway.status = { revision, entry: targetFile, state: "building", diagnostics: [] };
      let updated: Awaited<ReturnType<typeof session.compile>> | undefined;
      let failure = "";
      let macroFailure = false;
      // An edit of the macro program: it is built again and everything it expanded is expanded with the new one
      if (macrosStale || [...changedPaths].some(path => macroSources.has(path)) && !macrosCurrent()) {
        const attempt: WatchInputs[] = [];
        try {
          session = await macros.reload(ctx, attempt);
          macroSources = new Set(macros.prepared()?.sources);
          macrosStale = false;
          rolledBack = true;
        } catch (e) {
          macroFailure = true;
          macrosStale = true;
          failure = `the macros did not build (${e instanceof Error ? e.message : String(e)})`;
          for (const read of attempt) {
            for (const file of read.watchedFiles) macroSources.add(file);
            for (const file of read.missingCandidates) missingFiles.add(file);
            for (const dir of read.missingCandidateDirs) missing.add(dir);
          }
        }
      }
      if (!macroFailure) try {
        updated = await session.compile({ changes: sourceChanges });
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
        // What a session that threw keeps cannot be trusted, nor its next reuse report
        try { session = await ctx.reopen(); }
        catch (e) { throw new Error(`${failure}\n${e instanceof Error ? e.message : String(e)}`, { cause: e }); }
        rolledBack = true;
      }
      round = updated;
      const tFe = host.now();
      tick = tFe;
      const previous = fe;
      const report = (decision: string, code: string, diagnostic?: string, issue?: HotPlanResult["issue"]): void => {
        // The old program keeps running: without a word here the edit would seem to be in it
        if (decision === "error" && diagnostic) host.stderr(code === "compile" ? `${diagnostic}\n` : `[hot-error] ${diagnostic}\n`);
        // A rejected snapshot may still identify a new missing import. Keep
        // its recovery paths alongside the live graph until the next commit.
        const accepted = updated?.ok === true && (decision === "restart" || decision === "apply" || decision === "unchanged");
        if (!accepted) fe = previous;
        owed = accepted ? { paths: new Set(), restart: false } : { paths: changedPaths, restart: forceRestart };
        const read = updated?.dependencies;
        if (read) {
          const readByMacros = inputsOf(read.macroInputs);
          sources = new Set(accepted ? read.watchedFiles : [...sources, ...read.watchedFiles]);
          macroFiles = accepted ? readByMacros : new Set([...macroFiles, ...readByMacros]);
          missingFiles = new Set(accepted ? read.missingCandidates : [...missingFiles, ...read.missingCandidates]);
          missing = new Set(accepted ? read.missingCandidateDirs : [...missing, ...read.missingCandidateDirs]);
        }
        changes.update?.(dirs());
        const came = accepted ? undefined : appearedCandidate(read?.missingCandidates ?? missingFiles, read?.missingCandidateDirs ?? missing, appeared, host.frontendFs);
        if (accepted) appeared.clear();
        if (came !== undefined) {
          appeared.add(came);
          changes.enqueue({ path: came, kind: "update" });
        }
        const event = {
          revision, merged, events, files: batch.map(c => c.path), received, queueMs: received - events[0]!,
          decision, code, diagnostic, issue, cache: updated?.stats, phases: ctx.phases, arenaRemaining: conn?.arenaRemaining,
          frontendMs: tFe - t0, elapsedMs: host.now() - t0, completed: Date.now(),
        };
        if (gateway) {
          gateway.status = { ...event, entry: targetFile, state: decision,
            diagnostics: updated === undefined ? [] : updated.ok ? updated.warnings : updated.diagnostics };
          if (diagnostic) gateway.log(decision === "error" ? "error" : "info", diagnostic);
          if (p.flags.has("--json")) host.stdout(resultPacket("dev", decision === "error" ? 1 : 0, gateway.status) + "\n");
        }
        ws.report(event);
      };
      if (updated === undefined) {
        report("error", macroFailure ? "macro_failed" : "compiler_failed", failure);
        continue;
      }
      if (!updated.ok) {
        report("error", "compile", updated.diagnostics.map(d => formatDiag(d)).join("\n"));
        continue;
      }
      const assetChanges = new Set(assetPaths(fe.assets));
      const refreshAssets = [...changedPaths].some(path => assetChanges.has(path));
      const relinkAssets = [...changedPaths].some(path => assetChanges.has(path) && residentAssets.has(path) !== host.exists(path)) ||
        fe.assets?.size !== updated.assets?.size || Array.from(updated.assets ?? []).some(([uri, path]) => fe.assets?.get(uri) !== path);
      const previousDirs = dirs();
      fe = updated;
      // Subscribe to both snapshots while the old child still runs.
      changes.update?.([...new Set([...previousDirs, ...dirs(), ...watchedDirsOf(updated.dependencies.watchedFiles, targetFile),
        ...updated.dependencies.missingCandidateDirs])]);
      for (const d of updated.warnings) host.stderr(`${formatDiag(d, "warning")}\n`);
      if ([...changedPaths].some(path => path.endsWith("/package.json"))) {
        let notice = "";
        try {
          const now = projectDirOf(host.frontendFs, targetFile);
          if (now !== root) notice = `the project directory is now ${now}`;
          else if (project && settings(readProjectLithConfig(host.frontendFs, targetFile)?.config) !== startSettings) notice = `the "lith" settings in ${project.file} changed`;
        } catch (e) { notice = e instanceof Error ? e.message : String(e); }
        if (notice !== "") host.stderr(`[hot-notice] ${notice}; run lith watch again to apply this\n`);
      }

      const restart = async (code: string, reason: string, issue?: HotPlanResult["issue"]) => {
        pendingRefresh = undefined;
        session.flushCache();
        const running = child;
        try {
          const result = await buildAndStart(phase, reason);
          if (result.superseded) {
            // Keep the previous asset baseline. Frontend reuse is relative
            // to the discarded compile, so compare the next plan in full.
            rolledBack = true;
            if (stage === "transfer" || stage === "ack") {
              // An interrupted commit still requires replacement on the next edit.
              conn?.dispose();
              conn = undefined;
            }
            report("superseded", "source_changed");
            return;
          }
          residentAssets = new Set(assetPaths(fe.assets).filter(p => host.exists(p)));
          phase("start");
          // A short-lived replacement can finish before the hot handshake, including
          // after a debugger resume. Match the initial launch and live exit paths.
          if (result.exitedCode !== undefined && result.exitedCode !== 0) {
            report("error", "startup_exit", `replacement exited with code ${result.exitedCode}`, issue);
          } else {
            completed = result.exitedCode === 0;
            report("restart", code, reason, issue);
          }
        } catch (e) {
          rolledBack = true;
          if (stage === "transfer" || stage === "ack") {
            conn?.dispose();
            conn = undefined;
          }
          const preparing = running !== undefined && child === running;
          const message = e instanceof Error ? e.message : String(e);
          report("error", preparing ? "rebuild_failed" : "startup_failed", message, issue);
        }
      };
      try {
        candidate = runtimePlan(overrides.index, manifest, fe, surface);
        candidateNative = scanNative(fe);
        nativeWatched = candidateNative.watched;
        nativeAbsent = candidateNative.absent;
        changes.update?.(dirs());
      } catch (error) {
        rolledBack = true;
        report("error", "plan_failed", error instanceof Error ? error.message : String(error));
        continue;
      }
      if (candidate.intl.some(group => !committed.intl.includes(group))) {
        await restart("intl", "[hot-restart] Intl data changed");
        continue;
      }
      const prePlan = classifyWatchRestart({
        forceRestart,
        ffiChanged: committed.ffi !== candidate.ffi,
        relinkAssets,
        newShard: overrides.index !== undefined &&
          [...selectShards(overrides.index, runtimeNeeds(fe)).keys()].some((s) => !resident.has(s)),
        hasChannel: conn !== undefined && child !== undefined,
      });
      if (prePlan !== undefined || conn === undefined || child === undefined) {
        await restart(prePlan?.code ?? "no_channel", prePlan?.reason ?? "[hot-restart] no live hot channel");
        continue;
      }
      if (candidateNative.key !== committedNativeKey) {
        await restart("native", "[hot-restart] native link requirements changed");
        continue;
      }

      let restartReason: string | undefined;
      let code = "plan";
      let issue: HotPlanResult["issue"];
      try {
        const nextCtx = emitCtxFor(fe);
        // Frontend reuse is relative to the last compile, which may have failed at apply.
        const plan = state!.plan(nextCtx, rolledBack ? new Set<string>() : fe.reusedModules, epoch, (sym) => conn!.has(sym), phase, fe.std?.index.lib, refreshAssets);
        phase(plan.restart !== undefined ? "admission" : "emit");
        const tPlan = host.now();
        if (plan.restart !== undefined) {
          if (plan.issue?.code === "hot_certificate") {
            rolledBack = true;
            report("error", plan.issue.code, `the patch for this edit did not pass its safety check (${plan.issue.message}); the program keeps running without the edit`, plan.issue);
            continue;
          }
          restartReason = plan.restart;
          issue = plan.issue;
          code = issue?.code ?? "plan";
        } else if (plan.unit !== undefined) {
          stage = "llvm";
          const patchDir = host.join(dir, `patch-${epoch}`);
          host.mkdirp(patchDir);
          const llPath = host.join(patchDir, `${plan.unit.name}.ll`);
          host.writeFile(llPath, plan.unit.llText);
          const objBytes = compileUnit(host, llvm, {
            unit: plan.unit,
            spec: patchSpec,
            pipeline: patchPipeline,
            llPath,
            crashDir: undefined,
          });
          const tObj = host.now();
          host.removeDir(patchDir);
          phase("llvm");
          // The same link closure as runtimeLink, from the patch object: a shard the image never linked means a restart.
          const needed = overrides.index ? linkShards(host, overrides.index, resident, objectReferences([objBytes])) : resident;
          if (needed.size > resident.size || [...candidate.roots.keys()].some(key => !resident.has(key))) {
            code = "shards";
            restartReason = "[hot-restart] new runtime shard";
          } else {
            stage = "link";
            const running = end;
            if (gateway) await gateway.hot.running();
            const patchedEpoch = epoch;
            const reserve = () => {
              plan.reserve?.();
              epoch++;
            };
            const commitResult = await Promise.race([
              conn.commit(objBytes, `lith_patch_apply$v${patchedEpoch}`, plan.added ?? [], HOT_ACK_TIMEOUT_MS, phase, plan.mainOnly, reserve).then(
                (r) => ({ kind: "ack" as const, r }),
              ),
              new Promise<{ readonly kind: "exit"; readonly code: number }>(resolve => {
                running.wake = code => resolve({ kind: "exit", code });
                if (running.code !== undefined) running.wake(running.code);
              }),
            ]);
            running.wake = undefined;
            const tDone = host.now();
            phase("ack");
            if (commitResult.kind === "exit") {
              // As when it ends between two edits: this edit is not in it, and the next save starts it with both
              rolledBack = true;
              report("error", "child_exit", "the program ended before this edit was in it");
              if (await ended(commitResult.code)) return 0;
              continue;
            } else if (!commitResult.r.applied) {
              code = commitResult.r.code;
              if (commitResult.r.rolledBack) {
                host.stderr(`[hot-rollback] ${commitResult.r.reason}\n`);
                rolledBack = true;
                gateway?.discardImage(patchedEpoch);
                report("rollback", code, commitResult.r.reason);
                continue;
              }
              restartReason = `[hot-restart] ${commitResult.r.reason}`;
            } else {
              plan.accept?.();
              if (manifest.inspect) gateway?.registerImage(patchedEpoch, fe, plan.inspectBodies ?? []);
              rolledBack = false;
              report("apply", "HOT_APPLIED");
              if (timing) {
                host.stderr(`hot timing: frontend ${Math.round(tFe - t0)} plan ${Math.round(tPlan - tFe)} object ${Math.round(tObj - tPlan)} transfer ${Math.round(transferMs)} apply ${Math.round(tDone - tObj - transferMs)}\n`);
              }
              const patchedModules = plan.modules;
              // Coalesce background L6 refresh on idle (150ms) so back-to-back edits do not block the main thread or contend on pool.
              if (objCache !== undefined && patchedModules !== undefined && patchedModules.size > 0) {
                if (pendingRefresh === undefined) {
                  pendingRefresh = { epoch: patchedEpoch, fe, codegen: candidate.codegen, modules: new Set(patchedModules) };
                } else {
                  pendingRefresh.epoch = patchedEpoch;
                  pendingRefresh.fe = fe;
                  pendingRefresh.codegen = candidate.codegen;
                  for (const m of patchedModules) pendingRefresh.modules.add(m);
                }
                if (refreshTimer !== undefined) clearTimeout(refreshTimer);
                refreshTimer = setTimeout(() => {
                  refreshTimer = undefined;
                  startPendingRefresh();
                }, 150);
              }
            }
          }
        } else {
          plan.accept?.();
          rolledBack = false;
          report("unchanged", "no_patch");
        }
      } catch (e) {
        code = stage + "_failed";
        const message = e instanceof Error ? e.message : String(e);
        if (stage !== "transfer" && stage !== "ack") {
          rolledBack = true;
          report("error", code, message);
          continue;
        }
        restartReason = `[hot-restart] patch failed: ${message}`;
      }
      if (restartReason !== undefined) await restart(code, restartReason, issue);
    }
    return 0;
  } finally {
    if (refreshTimer !== undefined) {
      clearTimeout(refreshTimer);
      refreshTimer = undefined;
    }
    changes.close();
    // First: the cache writes below may fail, and nothing else would stop the program then
    await stopChild();
    // Leaving watch still writes the replaced modules' epoch-zero objects (only a restart discards them: it rebuilds)
    startPendingRefresh();
    session.flushCache();
    await refresh;
    if (gateway) {
      delete gateway.reload;
      delete gateway.upgrade;
      delete gateway.sourcesCurrent;
      delete gateway.checked;
      delete gateway.inputs;
      if (lease.promote && !manifest.inspect) gateway.restart();
    }
  }
}

async function afterPoolStart(
  host: CliHost,
  p: Parsed,
  timing: Map<string, number>,
  target: CompilationInput,
  cacheDir: string | undefined,
  emit: string | undefined,
  pool: DriverPool | undefined,
  jobs: number,
  lowerMir: MirLowering | undefined,
  sources?: SourceReads,
): Promise<number> {
  // Resolve `--lib` (CLI wins), else `package.json` `"lith": { "lib": "..." }`, else toolchain default.
  const targetFile = target.kind === "entry" ? target.entry : target.tsconfig;
  const explicitLib = str(p, "--lib");
  const explicitPath = explicitLib !== undefined ? host.resolvePath(archivePath(explicitLib, "--lib")) : undefined;
  if (explicitPath !== undefined && !host.exists(explicitPath)) throw new Error(`liblith.a not found: ${explicitPath}`);
  const mobile = target.mobile;
  const expected = mobile?.rust ?? rustTriple(host.platform, host.arch);
  const customLib = explicitPath ?? resolveProjectLib(host.frontendFs, targetFile, expected);
  let chosenLib = customLib;
  const inspect = p.flags.has("--inspect") || p.flags.has("--inspect-brk");
  const baseOverrides = host.toolchainOverrides();
  const flavor = inspect ? "inspect" : "plain";
  // Only a development program may receive code: it alone gets the hot ABI, whose entry points no other program names.
  const development = inspect || !(p.flags.has("--release") || p.command === "check");
  const base = mobile ? { prefix: baseOverrides.prefix, mobile, intlDatagen: baseOverrides.intlDatagen } : baseOverrides;
  const linux = mobile && linuxGnu(mobile.rust) && p.command === "build" && emit === undefined
    ? linuxLinkInputs(host, { ...base, liblith: chosenLib }, flavor) : undefined;
  const index = linux?.index ?? (chosenLib === undefined ? installedIndex(host, base, flavor) : undefined);
  // LITH_HOME without the version that the launcher chose is the caller's own choice, which goes before a pin
  if (index && (!host.env("LITH_HOME") || host.env("LITH_TOOLCHAIN"))) {
    const pin = readProjectLithConfig(host.frontendFs, targetFile)?.config?.toolchain;
    if (pin !== undefined && pin !== index.version) throw new Error("lith.toolchain requires " + pin + ", installed " + index.version);
  }
  if (inspect && !index) {
    const base = chosenLib ?? locateLiblith(host, baseOverrides);
    if (base === undefined) throw new Error("missing toolchain archive");
    const dir = posixDirname(base);
    // An explicit --lib may provide a sibling `<lib>.inspect.a` or be an inspect-enabled
    // monolithic archive itself; line 989 verifies `manifest.inspect && manifest.hot`.
    const variant = base + ".inspect.a";
    if (chosenLib === undefined) {
      chosenLib = variant;
      if (!host.exists(chosenLib) || !host.exists(host.join(dir, "dev-inspect.a"))) {
        throw new Error("missing inspect shards beside " + base + " (build with lith-native.mjs inspect-archive)");
      }
    } else if (host.exists(variant)) {
      chosenLib = variant;
    }
  }
  if (customLib !== undefined) checkArchiveSources(host, base, chosenLib!);
  const selected = chosenLib === undefined ? base : { ...base, liblith: chosenLib };
  const shards = index ? [host.join(index.dir, index.slots.get("core")!.path)] : [];
  const overrides = { ...selected, shards, index, ...linux };
  const liblith = index ? undefined : chosenLib ?? locateLiblith(host, overrides);
  const runtime = index ? manifestFromRows(index.rows, index.dir) : liblith !== undefined ? readLiblithManifest(host.readFile(liblith), liblith, mobile?.darwin) : undefined;
  const manifest = runtime && { ...runtime, hot: runtime.hot && development };
  if (manifest) {
    if (inspect !== (manifest.inspect === true) || (inspect && !manifest.hot)) throw new Error("incompatible inspect archive");
    if (manifest.triple !== expected) throw new Error(`liblith.a target ${manifest.triple} does not match ${expected}`);
  }
  const declarations = manifest?.appModules;
  let tempAppDir: string | undefined;
  const appModules = (mods: readonly AppModule[]): AppModuleFile[] => {
    if (cacheDir !== undefined) {
      try {
        return writeAppModules(host, host.join(cacheDir, "app-modules"), mods);
      } catch { /* the cache cannot be written: they go beside the build's other temporary files */ }
    }
    tempAppDir = host.makeTempDir("lith-app-");
    return writeAppModules(host, tempAppDir, mods);
  };

  let preparedMacros: PreparedMacros | undefined;
  let taskDir: string | undefined;
  try {
    // A named root evaluates its module. Like the test runner, make the call in
    // ordinary TS so the import, reachability guard and promise share one graph.
    if (target.os === "android" && target.app?.backgroundTasks.length && entryFormFor(str(p, "--entry"), p.flags.has("--apk")) === "library") {
      const root = posixDirname(target.kind === "project" ? target.tsconfig : target.entry);
      taskDir = posixNormalize(host.makeTempDir(".lith-tasks.tmp-", root));
      const firmware = androidFirmware(host, overrides.prefix, true)!;
      if (firmware.backgroundRunner === undefined) throw new Error(firmware.dir + "/firmware.json names no backgroundRunner, which background tasks need");
      const runner = quoteStr(firmware.backgroundRunner);
      for (const name of new Set(target.app.backgroundTasks.map(task => task.entry))) {
        const source = posixRelative(taskDir, target.entries!.get(name)!).replace(/\.tsx?$/, ".js");
        const file = host.join(taskDir, name + ".ts");
        host.writeFile(file, [
          'import { exit } from "lith:process";',
          'import { run } from ' + runner + ';',
          'import * as task from ' + quoteStr(source) + ';',
          'void run(task).then(() => exit(0), (error: unknown) => { console.error(error); exit(1); });',
          "",
        ].join("\n"));
        target.entries!.set(name, host.frontendFs.realpath(file));
      }
    }
    const apps = declarations?.length ? appModules(declarations) : [];
    const tMacro = host.now();
    // The closed-world MacroWorker runs in the host JIT. Mobile and inspect
    // archives describe the child only. Keep project.inspect for macro expansion.
    const useHostArchive = mobile !== undefined || inspect;
    const prepare = (failedReads: WatchInputs[]): Promise<PreparedMacros | undefined> => prepareMacros(
      host, targetFile, cacheDir, pool, jobs, useHostArchive ? undefined : manifest, useHostArchive ? baseOverrides : overrides,
      !frontEndOnly(p, emit), !p.flags.has("--release"), inspect, target.os, failedReads,
    );
    const failedReads: WatchInputs[] = [];
    try { preparedMacros = await prepare(failedReads); }
    finally { p.result?.inputs?.push(...failedReads); }
    if (preparedMacros !== undefined) {
      timing.set("macros", host.now() - tMacro);
      // What `check --watch` and a first build that fails wait for also has the macros' own sources
      p.result?.inputs?.push({ watchedFiles: preparedMacros.sources, missingCandidates: [], missingCandidateDirs: [] });
    }
    const macroSlot: MacroSlot = {
      prepared: () => preparedMacros,
      async reload(ctx, reads) {
        const next = await prepare(reads);
        const old = preparedMacros;
        preparedMacros = next;
        const session = await ctx.replaceMacros(next);
        await old?.dispose();
        return session;
      },
    };

    const t = host.now();
    const watchFn = p.command === "watch"
      ? (ctx: WatchCallbackContext) => runWatchLoop(host, p, target, cacheDir, pool, manifest, overrides, ctx, macroSlot)
      : undefined;

    const inspectStdDir = (() => {
      if (!inspect) return host.stdRoot;
      const beside = host.join(index?.dir ?? posixDirname(chosenLib!), "inspect-std");
      if (host.exists(beside)) return beside;
      const defaultLib = locateLiblith(host, baseOverrides);
      if (defaultLib !== undefined) {
        const prefixStd = host.join(posixDirname(defaultLib), "inspect-std");
        if (host.exists(prefixStd)) return prefixStd;
      }
      return index ? inspectedStd(host, index) : beside;
    })();
    const { out: fe, versions, status, reads } = await frontEnd(
      host, target, cacheDir, pool, !frontEndOnly(p, emit), apps, manifest?.nativeFns ?? [], preparedMacros, watchFn, inspect,
      inspectStdDir, p.result,
    );
    if (status !== undefined) return status;
    if (sources !== undefined) {
      for (const [file, digest] of reads.files) sources.files.set(file, digest);
      for (const [key, item] of reads.packages) sources.packages.set(key, item);
      for (const path of reads.absent ?? []) sources.absent?.add(path);
      const tracked = digestReads(host.frontendFs, sources);
      for (const asset of assetPaths(fe.assets)) {
        if (!host.exists(asset)) continue;
        if (tracked.readFileBytes?.(asset) === undefined) {
          const digest = sha256Bytes(host.readFile(asset));
          const asked = posixNormalize(asset);
          const real = posixNormalize(host.frontendFs.realpath(asset));
          sources.files.set(real, sources.files.has(real) && sources.files.get(real) !== digest ? undefined : digest);
          if (asked !== real) sources.files.set(asked, sources.files.has(asked) && sources.files.get(asked) !== digest ? undefined : digest);
        }
      }
    }
    timing.set("frontend", host.now() - t);
    if (target.entries && [...target.entries.values()].some((file, i) => fe.moduleFiles?.get(fe.program.entryModules[i]!)?.file !== posixNormalize(file))) {
      throw new Error("named entry did not resolve to a distinct program root");
    }
    const os = target.os ?? tripleOs(rustTriple(host.platform, host.arch))!;
    const foregroundGuard = target.app ? headlessClosure(fe, new Map([...target.entries!.keys()].map((name, i) => [name, i])), target.app) : new Set<string>();
    if (index && foregroundGuard.size) {
      const selected = selectShards(index, foregroundGuard);
      for (const row of index.rows) {
        if (row.k === "feature" && (row["name"] === "gui" || row["name"] === "gpu") &&
            selected.has(index.keys.get(row["shard"] as string)!)) throw new Error("headless entry requires " + row["name"]);
      }
    }
    const needs = nativeRequirements(host, fe.moduleFiles ?? new Map(), fe.executedModules ?? runtimeNeeds(fe), os, foregroundGuard,
      sources !== undefined ? { fs: digestReads(host.frontendFs, sources), absent: sources.absent } : undefined);
    // std is no package with a lith-native.json: its one Android permission follows the reached calls.
    if (os === "android" && usesNetwork(fe)) needs.set("permissions", [...new Set([...needs.get("permissions") ?? [], "android.permission.INTERNET"])].sort());
    if (p.command === "check") return 0;
    const requirementsFile = str(p, "--requirements");
    if (requirementsFile !== undefined) host.writeFile(host.resolvePath(requirementsFile), encodeRequirements(needs));
    if (target.app) {
      const output = host.resolvePath(str(p, "-o") ?? (emit ? host.cwd() : defaultOutput(host, targetFile, os)));
      writeAppBundle(host, target.app, os, needs, overrides.prefix, output, emit, p.flags.has("--apk"));
    }
    if (emit === "hir") {
      writeHirSegments(host, host.resolvePath(str(p, "-o") ?? host.cwd()), fe);
      return 0;
    }
    return await backEnd(host, p, timing, target, cacheDir, emit, pool, lowerMir, fe, versions, manifest, overrides, needs);
  } finally {
    await preparedMacros?.dispose();
    if (tempAppDir !== undefined) host.removeDir(tempAppDir);
    if (taskDir !== undefined) host.removeDir(taskDir);
  }
}

async function backEnd(
  host: CliHost,
  p: Parsed,
  timing: Map<string, number>,
  target: CompilationInput,
  cacheDir: string | undefined,
  emit: string | undefined,
  pool: DriverPool | undefined,
  lowerMir: MirLowering | undefined,
  fe: FrontendSuccessOutput,
  versions: CacheVersions | undefined,
  found: LiblithManifest | undefined,
  overrides: ToolchainOverrides,
  needs: NativeRequirements,
): Promise<number> {
  let t = host.now();

  const llvm = host.openLlvm();
  const workDirFlag = str(p, "--work-dir");
  let keepWork = workDirFlag !== undefined;
  const devAssets = !p.flags.has("--release") && (p.command === "run" || p.flags.has("--dev"));
  const runDir = p.command === "run" ? host.makeTempDir("lith-run-") : undefined;
  const workDir = emit !== undefined ? host.resolvePath(str(p, "-o") ?? host.cwd()) : workDirFlag !== undefined ? host.resolvePath(workDirFlag) : host.makeTempDir("lith-build-");
  const lineTables = !p.flags.has("--no-line-tables");
  try {
    const toolchain = resolveCodegen(host, llvm.hostTriple(), overrides, found);
    const manifest = found ?? readLiblithManifest(host.readFile(toolchain.liblith), toolchain.liblith);
    const entryForm = entryFormFor(str(p, "--entry"), p.flags.has("--apk"));
    // A one-shot image can use the program's shadow facts even with the hot ABI. Watch builds and
    // background object refreshes go through runWatchLoop and must tolerate writes in future patches.
    const plan = runtimePlan(overrides.index, manifest, fe, new FfiSurface());
    preflight(host, plan, fe);
    const buildManifest = { ...plan.codegen, fixedProgram: p.command !== "watch", entryNames: target.entries && [...target.entries.keys()], entryForm, debugInfo: p.flags.has("--debug-info"), framePointers: lineTables, lineTables };
    if (p.facts !== undefined) p.facts.sources = fe.sourceBytes;
    const intlData: IntlDataProvider = intlDataProviderFor(host, toolchain.intlDatagen, cacheDir, target.kind === "entry" ? target.entry : target.tsconfig);
    if (emit === "ll") {
      t = host.now();
      host.mkdirp(workDir);
      const units = emitting(() => emitDevUnits(fe, buildManifest, lowerMir, { provider: intlData, workDir }));
      for (const u of units) host.writeFile(host.join(workDir, `${u.name}.ll`), u.llText);
      timing.set("emit", host.now() - t);
      return 0;
    }
    let objCache: ObjCache | undefined;
    if (cacheDir !== undefined && versions !== undefined) {
      const version = toolchain.darwin ? darwinObjectVersion(host, toolchain.darwin, versions.obj) : versions.obj;
      objCache = openObjCache(host, cacheDir, version, text => host.stderr(text));
    }
    t = host.now();
    let objects: readonly string[];
    try {
      const built = await compileDevObjects({
        frontend: fe, host, llvm, toolchain, manifest: buildManifest, workDir, objCache, pool, lowerMir, discardText: true, intlData, keepLl: keepWork || emit !== undefined,
        llvmLevel: llvmLevelForMode(p.flags.has("--release")),
      });
      objects = built.objects;
    } catch (e) {
      if (e instanceof BackendStageError && e.stage === "llvm" && objCache === undefined && !keepWork) {
        keepWork = true;
        host.stderr(`lith: work directory kept at ${workDir} (it holds the .ll of the failed unit)\n`);
      }
      throw e;
    }
    timing.set("backend", host.now() - t);
    if (host.env("LITH_BUILD_STATS") === "1") {
      host.stderr(`lith build stats: objBytes ${objects.reduce((n, o) => n + host.readFile(o).byteLength, 0)}\n`);
    }
    if (objCache !== undefined && host.env("LITH_TIMING") === "1") {
      const stats = objCache.store.stats.obj;
      host.stderr(`object cache: obj ${stats.hits}/${stats.hits + stats.misses}\n`);
    }
    if (emit === "obj") {
      const assets = fe.assets?.size ? await assetObjects(host, resolveLinker(host, overrides, toolchain), workDir, fe.assets, devAssets) : [];
      if (toolchain.darwin) {
        for (const file of [...objects, ...assets]) verifyDarwinObject(host.readFile(file), file, toolchain.darwin);
      }
      return 0;
    }
    const apk = p.flags.has("--apk") ? host.resolvePath(str(p, "-o")!) : undefined;
    const output = apk !== undefined
      ? host.join(apk + ".bundle", "libapp.so")
      : runDir !== undefined
      ? host.join(runDir, host.platform === "win32" ? "prog.exe" : "prog")
      : host.resolvePath(str(p, "-o") ?? defaultOutput(host, target.kind === "entry" ? target.entry : "a.out", target.os));
    t = host.now();
    const resolved = runtimeLink(host, resolveLinker(host, overrides, toolchain), plan, fe, objects);
    const swift = await buildSwift(host, needs, toolchain.darwin, workDir);
    const tc = swift === undefined ? resolved.tc : { ...resolved.tc, systemLibs: [...resolved.tc.systemLibs, ...swift.linkFlags] };
    const links = [...resolved.links];
    const os = target.os ?? tripleOs(rustTriple(host.platform, host.arch))!;
    if (target.entries) links.push({ os, export: "LithEntryTable" });
    for (const framework of needs.get("frameworks") ?? []) links.push({ os, framework });
    for (const lib of needs.get("importLibraries") ?? []) links.push({ os, lib });
    // Keep the embedded runtime private even if a host loads two libraries.
    const platform = tc.platform ?? host.platform;
    const exportMap = entryForm === "library" && (platform === "linux" || platform === "android")
      ? host.join(workDir, "lith-exports.map") : undefined;
    if (exportMap !== undefined) host.writeFile(exportMap, exportMapText(links, platform,
      tc.napiExports ? new TextDecoder().decode(host.readFile(host.join(tc.napiExports, "napi.elf.list"))) : undefined));
    // What is built to be passed on has the licences of what it is made of: in the APK, or beside the program.
    if (runDir === undefined) host.mkdirp(posixDirname(output));
    const reads = readsLicenses(fe);
    const shared = runtimeLibraries(host, overrides, manifest.triple, links, output);
    const beside = apk === undefined && runDir === undefined && (reads || p.flags.has("--release"));
    let licenses: string | undefined;
    let programAssets = fe.assets;
    if (reads || beside || apk !== undefined) {
      const found = programLicenses(host, { fe, objects, shared, links, archive: tc.liblith, index: overrides.index, members: resolved.members, prefixDir: prefixTarget(host, overrides, manifest.triple) });
      licenses = found.text;
      if (runDir === undefined) for (const problem of found.problems) host.stderr(`warning: ${problem}\n`);
      // A dev program reads the list at its last place, so it has to be there before the link.
      const file = beside && devAssets ? output + ".licenses.txt" : host.join(runDir ?? workDir, "licenses.txt");
      if (reads) host.writeFileAtomic(file, new TextEncoder().encode(licenses));
      if (reads) programAssets = withLicenses(fe.assets, file);
    }
    await linkProgram(host, tc, [...objects, ...swift?.objects ?? [], ...await assetObjects(host, tc, workDir, programAssets, devAssets)], output, p.flags.has("--release") ? links : forDev(links), lineTables, entryForm, exportMap, keepWork ? undefined : workDir);
    for (const lib of shared) host.writeFileAtomic(lib.to, host.readFile(lib.file));
    // Only beside a program that was linked, and in the place of a symlink, not through it.
    if (beside && !devAssets) host.writeFileAtomic(output + ".licenses.txt", new TextEncoder().encode(licenses!));
    timing.set("link", host.now() - t);
    if (apk !== undefined) {
      finishApkBuild(host, apk, output, overrides.prefix, target.mobile!.rust, p.flags.has("--release"), needs, p.result, sharedLibraries(links, "android", tc.liblith), licenses);
      return 0;
    }
    if (runDir === undefined) { if (p.result) p.result.output = output; return 0; }
    t = host.now();
    const code = p.flags.has("--json")
      ? await host.start(output, p.programArgs, false, text => { if (p.result) p.result.stdout = (p.result.stdout ?? "") + text; }).exited
      : await runProgram(host, output, p.programArgs);
    timing.set("run", host.now() - t);
    return code;
  } finally {
    llvm.close();
    if (runDir !== undefined) host.removeDir(runDir);
    if (emit === undefined && !keepWork) host.removeDir(workDir);
  }
}

function diagnostic(host: CliHost, d: FrontendDiag): object {
  const bytes = d.utf8End > d.utf8Pos ? host.readFileIfExists(d.file) : undefined;
  const end = bytes ? resolveRawDiag({ ...d, utf8Pos: d.utf8End }, undefined, bytes) : d;
  return { code: d.code, severity: d.severity ?? "error", file: d.file, message: d.message,
    span: { line: d.line, col: d.col, endLine: end.line, endCol: end.col } };
}

async function analyzeProject(host: CliHost, triple: string, text: string, abi: string,
  metadata: (path: string) => Uint8Array | undefined): Promise<Set<string>> {
  const index = shardIndex("", triple, text, abi, "plain");
  // The symbol indexes are still in the fetched target metadata, not on disk.
  const metadataHost: SymbolSource = { join: (...parts: string[]) => parts.filter(p => p !== "").join("/"),
    exists: (path: string) => metadata(path) !== undefined, readFile: (path: string) => metadata(path)! };
  const manifest = manifestFromRows(index.rows, index.dir);
  const target = targetOf(host, parseArgs(["check", "--target", triple]));
  const dir = host.makeTempDir("lith-prepare-");
  try {
    const apps = writeAppModules(host, dir, appModulesOf(index.rows));
    const entry = target.kind === "entry" ? target.entry : target.tsconfig;
    const macros = await prepareMacros(host, entry, undefined, undefined, 1, undefined,
      host.toolchainOverrides(), false, true, false, target.os);
    const { out } = await frontEnd(host, target, undefined, undefined, false, apps, manifest.nativeFns, macros)
      .finally(async () => { await macros?.dispose(); });
    const plan = runtimePlan(index, manifest, out, new FfiSurface());
    return new Set(plannedSlots(metadataHost, plan).keys());
  } finally { host.removeDir(dir); }
}

/** Command line entry: returns the exit code (does not call process.exit; the host decides). */
export async function runCli(host: CliHost, argv: readonly string[], command?: PluginCommand, sources?: SourceReads): Promise<number> {
  let structured = false;
  const own = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;
  const timing = new Map<string, number>();
  try {
    // a dependency's `lith <command>` ("lith": { "commands" }): the same dispatch and the same program on every host; its
    // arguments (`--help` included) are its own
    const plugin = await dispatchPluginCommand(host, argv, (args, files, cmd) => runCli(host, args, cmd, files), runProgram);
    if (plugin !== undefined) return plugin;
    if (argv[0] === "bindgen") {
      try {
        if (!own.includes("--json")) return runBindgen(host, argv.slice(1));
        structured = true;
        let stdout = "";
        const status = runBindgen({ run: (cmd, args) => host.run(cmd, args), join: host.join, exists: host.exists, readFile: host.readFile,
          writeFile: host.writeFile, mkdirp: host.mkdirp, compilerSrc: host.compilerSrc,
          resolvePath: path => host.resolvePath(path), stdout: text => { stdout += text; } },
          argv.slice(1).filter(a => a !== "--json"));
        host.stdout(resultPacket("bindgen", status, { stdout }) + "\n");
        return status;
      } catch (e) {
        if (e instanceof BindgenUsageError) throw new UsageError(e.message);
        if (!structured && e instanceof IrError) { host.stderr(`lith: ${e.message}\n`); return 1; }
        throw e;
      }
    }
    if (argv.length === 0 || own.includes("--help") || argv[0] === "help") {
      host.stdout(own.includes("--json") ? resultPacket(argv[0], 0, { usage: USAGE }) + "\n" : USAGE + "\n");
      return argv.length === 0 ? 2 : 0;
    }
    const action = argv[0]!;
    const index = own.indexOf("--json");
    const json = index !== -1;
    structured = json;
    const args = json ? argv.filter((_, i) => i !== index) : argv;
    if (action === "inspect" && args[1] === "facts") {
      return await inspectFacts(host, args.slice(2), json, timing);
    }
    if (action === "inspect" || action === "explain") {
      const result = action === "explain" ? explain(args.slice(1))
        : await inspectOrOffline(host, host.watchSupport!, args.slice(1));
      host.stdout((json ? resultPacket(action, 0, result)
        : action === "inspect" && args[1] === "tree" && (result as { tree?: string }).tree ? (result as { tree: string }).tree : encodePacket(result as object, 2)) + "\n");
      return 0;
    }
    const statusCode = await runCommand(host, action, args.slice(1), json, {
      compile: async (args, result) => {
        const parsed = parseArgs(args);
        if (result) parsed.result = result;
        rejectUnavailable(parsed);
        try { return await buildOrRun(host, parsed, timing); }
        catch (e) {
          if (!(e instanceof CompileFailure)) throw e;
          host.stderr("lith: compilation failed (" + e.message + ")\n");
          return 1;
        }
      },
      runtimeNeeds: (target, text, abi, metadata) => analyzeProject(host, target, text, abi, metadata),
    });
    if (statusCode !== undefined) return statusCode;
    const watch = action === "check" && own.includes("--watch");
    const p = parseArgs(watch ? args.filter(a => a !== "--watch") : args);
    if (json) p.flags.set("--json", true);
    rejectUnavailable(p);
    const run = async (): Promise<number> => {
      const result: CommandResult = { diagnostics: [], inputs: [] };
      p.result = result;
      let code: number;
      try {
        code = await buildOrRun(host, p, timing, sources);
      } catch (e) {
        if (!json || !(e instanceof CompileFailure) || !result.diagnostics.length) throw e;
        code = 1;
      }
      if (json) host.stdout(resultPacket(action, code, { ...result, inputs: undefined, diagnostics: result.diagnostics.map(d => diagnostic(host, d)) }) + "\n");
      return code;
    };
    if (!watch) return await run();
    const target = targetOf(host, p);
    const entry = target.kind === "entry" ? target.entry : target.tsconfig;
    const edits = editsOf(host, entry);
    let status = 0;
    try {
      for (;;) {
        try { status = await run(); }
        catch (e) {
          if (!(e instanceof CompileFailure)) throw e;
          status = 1;
          if (json) host.stdout(resultPacket(action, status, { diagnostics: p.result!.diagnostics.map(d => diagnostic(host, d)) }) + "\n");
        }
        if (!await edits.next(p.result!.inputs!, p.result!.current)) return status;
      }
    } finally { edits.close(); }
  } catch (e) {
    if (structured) {
      const err = e as { code?: number | string; exitCode?: number; message?: string };
      const status = err.exitCode ?? (e instanceof UsageError ? 2 : 1);
      const error = { code: err.code ?? "LITH-CLI", message: err.message ?? String(e) };
      host.stdout(encodePacket({ schemaVersion: 1, command: argv[0], status, error }) + "\n");
      return status;
    }
    if (e instanceof UsageError) {
      host.stderr(`lith: ${e.message}\n(see lith --help for usage)\n`);
      return 2;
    }
    if (e instanceof CompileFailure) {
      if (command !== undefined) {
        host.stderr(`lith ${command.command} (${command.packageName}): command_main.ts calls ${command.module} → run(args: string[], ctx: { root, cwd, packageJson, log }): number | Promise<number>\n`);
      }
      host.stderr(failureText(e));
      return 1;
    }
    if (e instanceof BackendStageError) {
      host.stderr(failureText(e));
      return 1;
    }
    host.stderr(`lith: ${e instanceof Error ? e.message : String(e)}\n`);
    return (e as { exitCode?: number }).exitCode ?? 1;
  } finally {
    if (host.env("LITH_TIMING") === "1" && timing.size > 0) {
      host.stderr(`lith timing: ${[...timing].map(([k, v]) => `${k} ${Math.round(v)} ms`).join(", ")}\n`);
    }
  }
}
