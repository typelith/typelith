// `lith watch --run`: the first build until the sources are right, then hot swap or restart for each change.
import { resultPacket } from "../commands/run.ts";
import { lockRefused, type SourceCheck } from "../commands/control.ts";
import type { Llvm } from "../codegen/backend.ts";
import { physicalMacroInput } from "../../fe/macro-input.ts";
import { runtimeNeeds, runtimePlan, runtimeLink, preflight } from "../project/build-plan.ts";
import type { AlignedBuffer8 } from "../../hir/ids.ts";
import type { ReadableSeg } from "../../hir/tree/segment.ts";
import type { FrontendOutput, FrontendSuccessOutput } from "../../fe/index.ts";
import { posixDirname, posixNormalize } from "../../fe/spec/module-keys.ts";
import { appearedCandidate, editsOf, isRelevantDependencyChange, sourceDirsOf, watchedDirsOf, watchKnown } from "./watch-paths.ts";
import { digestReads, sourceReads } from "../cache/program.ts";
import { forDev, linkProgram } from "../toolchain/link.ts";
import { compileUnit, openObjCache, type MachineSpec, type ObjCache } from "../codegen/llvm-task.ts";
import { discoverMacros, projectDirOf, readProjectLithConfig, type LithConfig } from "../project/lith-config.ts";
import { BackendStageError, compileDevObjects, devEmitContext, llvmPipeline, refreshDevObjects, rtBindingsOf, type EmissionContext, type BackendInput, type DriverPool } from "../pipeline.ts";
import { inlinePool } from "../workers/worker-tasks.ts";
import { nativeRequirements, type NativeRequirements } from "../project/app-modules.ts";
import { buildSwift } from "../toolchain/swift.ts";
import { FfiSurface } from "../commands/surface.ts";
import { linkShards, runtimeLibraries, objectReferences, selectShards, rustTriple, prefixTarget, readLiblithManifest, resolveToolchain, type LiblithManifest, type Toolchain, type ToolchainOverrides } from "../project/prefix.ts";
import { intlDataProvider, type IntlDataProvider } from "../project/intl-data.ts";
import { evalCompiler } from "../inspector/eval-jit.ts";
import { encodePacket } from "../../host/cdp.ts";
import { InspectorGateway } from "../inspector/gateway.ts";
import { recordFs } from "../inspector/record-fs.ts";
import { defaultEndpoint } from "../inspector/endpoint.ts";
import { fileUrl } from "../inspector/source.ts";
import { assetObjects, assetPaths } from "../project/assets.ts";
import { programLicenses, readsLicenses, withLicenses } from "../packaging/licenses.ts";
import { classifyWatchRestart, HOT_ACK_TIMEOUT_MS, HotConnection, HotImageState, type HotPlanResult } from "./watch.ts";
import { str, type Parsed } from "../commands/build-args.ts";
import { UsageError } from "../commands/args.ts";
import { stopProgram } from "./stop-program.ts";
import { formatDiag, CompileFailure, type CompilationInput, type WatchCallbackContext } from "../frontend.ts";
import { ProjectMacros } from "../project-macros.ts";
import { tripleOs } from "../../util/target.ts";
import type { RunningProgram, WatchChange, ProgramEnd, CliHost } from "../cli-host.ts";
import { failureText } from "../build.ts";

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

/**
 * `watch` until its program runs: a first build that fails on the sources is reported, and the next save starts over (new
 * session, macros included). Anything else that goes wrong ends the command.
 */
export async function firstBuild(host: CliHost, p: Parsed, entry: string, build: () => Promise<number>): Promise<number> {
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

export async function runWatchLoop(host: CliHost, ...rest: WatchLoopArgs): Promise<number> {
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
  macros: ProjectMacros,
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
  const intlData: IntlDataProvider = intlDataProvider(host, cacheDir, targetFile);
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
  let candidate = runtimePlan(overrides.index, manifest, fe, surface, "binary");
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
    await preflight(host, candidate, fe);
    p.result?.step?.("generating code");
    let embeddedGroups: string[] = [];
    const buildDir = host.join(dir, `build-${epoch}`);
    const output = host.join(buildDir, host.platform === "win32" ? `prog-${epoch}.exe` : `prog-${epoch}`);
    const { objects } = await compileDevObjects({
      discardText: true,
      frontend: fe,
      host,
      llvm,
      toolchain,
      manifest: { ...watchManifest, ...candidate.codegen },
      workDir: buildDir,
      objCache,
      pool: pool ?? inlinePool(host, llvm),
      intlData: (groups, work) => {
        embeddedGroups = [...groups];
        return intlData(groups, work);
      },
      llvmLevel: 1,
    });
    phase?.("rebuild");
    const plan = await runtimeLink(host, toolchain, candidate, fe, objects, buildDir);
    const swift = await buildSwift(host, candidateNative.needs, toolchain.darwin, buildDir);
    const linkTc = swift === undefined ? plan.tc : { ...plan.tc, systemLibs: [...plan.tc.systemLibs, ...swift.linkFlags] };
    const links = [...plan.links];
    for (const framework of candidateNative.needs.get("frameworks") ?? []) links.push({ os: watchOs, framework });
    for (const lib of candidateNative.needs.get("importLibraries") ?? []) links.push({ os: watchOs, lib });
    const shared = runtimeLibraries(host, overrides, manifest.triple, links, output);
    let assets = fe.assets;
    if (readsLicenses(fe)) {
      const file = host.join(buildDir, "licenses.txt");
      host.writeFile(file, programLicenses(host, { fe, objects, shared, links, archive: toolchain.liblith, index: overrides.index, members: plan.members, prefixDir: prefixTarget(host, overrides, manifest.triple) }).text);
      assets = withLicenses(assets, file);
    }
    p.result?.step?.("linking");
    await linkProgram(host, linkTc, [...objects, ...swift?.objects ?? [], ...await assetObjects(host, toolchain, buildDir, assets, true)], output, forDev(links), lineTables);
    for (const lib of shared) host.writeFileAtomic(lib.to, host.readFile(lib.file));
    phase?.("relink");
    // All fallible preparation runs alongside the live process. Only the
    // handoff is exclusive, including database and port ownership.
    // A context of its own: the one that emitCtxFor keeps follows the later compiles
    const nextState = new HotImageState(devEmitContext({ ...fe, hirModules: new Map(fe.hirModules) }, { ...watchManifest, ...candidate.codegen }, watchRt));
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
        entry: targetFile, target: toolchain.triple, inspect: !!manifest.inspect, startedAt: Date.now(),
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
      if (overrides.libraries?.some(library => !host.exists(library.file) || host.fileSha256(library.file) !== library.sha256)) return undefined;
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
  let macroSources = new Set(macros.sources());
  /** The macros that expand are older than their sources. */
  let macrosStale = false;
  const macrosCurrent = (): boolean => !macrosStale && macros.current();
  const libraries = new Set((overrides.libraries ?? []).map(library => posixNormalize(host.frontendFs.realpath(library.file)))); // as a watcher reports it
  const watchedFiles = (): ReadonlySet<string> => new Set([...sources, ...macroFiles, ...macroSources, ...nativeWatched, ...libraries, ...assetPaths(fe.assets)]);
  const nativeMissingDirs = (): string[] => [...nativeAbsent].map(posixDirname).filter(d => host.exists(d));
  const dirs = (): string[] => [...new Set([...watchedDirsOf(watchedFiles(), targetFile), ...missing, ...nativeMissingDirs()])].sort();
  let watchedDirs = new Set(dirs());
  const changes = ws.changes([...watchedDirs]);
  const isRelevant = (c: WatchChange): boolean => c.ended === undefined && (c.reload !== undefined ||
    isRelevantDependencyChange(c.path, watchedFiles(), new Set(sourceDirsOf(sources, targetFile, root)),
      new Set([...missing, ...nativeMissingDirs()]), new Set([...missingFiles, ...nativeAbsent]), ignoredDirs, root));
  /** Whether a change that starts a round is in the queue, which stays as it is. */
  const saveWaits = (): boolean => {
    const queued = changes.drain?.() ?? [];
    for (const change of queued) changes.enqueue(change);
    return queued.some(isRelevant);
  };
  /**
   * A file that was saved after the session read it and before its directory was watched: no event will say so. An asset is not among
   * them, the session keeps no hash of it: such a save is not announced to the program, which reads the new bytes when it next asks.
   */
  const enqueueSaved = (): void => {
    const saved = session.changedInput();
    if (saved !== undefined) changes.enqueue({ path: saved, kind: host.exists(saved) ? "update" : "delete" });
  };
  enqueueSaved();
  const watchDirs = (...lists: readonly Iterable<string>[]): void => {
    const next = new Set(lists.flatMap(list => [...list])), more = [...next].some(dir => !watchedDirs.has(dir));
    watchedDirs = next;
    changes.update?.([...next]);
    if (more) enqueueSaved();
  };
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
      }, page => host.openRemoteJit(ws.library(), page, false));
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
    if (!manifest.inspect && manifest.debuggers.length > 0) {
      gateway.upgrade = () => {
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
      // A system can report a save when a round has read it already, FSEvents even one from before its directory was watched. The program has
      // it, unless there is none, or a round failed since
      const assets = new Set(assetPaths(fe.assets));
      if (child !== undefined && owed.paths.size === 0 && !owed.restart && batch.every(({ path, reload }) => {
        const file = posixNormalize(path);
        return reload === undefined && !assets.has(file) && !macroSources.has(file) && session.inputCurrent(file);
      })) {
        gateway.wake(); // a check may have seen another text meanwhile
        continue;
      }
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
      const macrosFailed = (e: unknown): void => {
        macroFailure = true;
        failure = `the macros did not build (${e instanceof Error ? e.message : String(e)})`;
        for (const read of macros.failedReads) {
          for (const file of read.watchedFiles) macroSources.add(file);
          for (const file of read.missingCandidates) missingFiles.add(file);
          for (const dir of read.missingCandidateDirs) missing.add(dir);
        }
      };
      // An edit of the macro program: it is built again and everything it expanded is expanded with the new one
      if (macrosStale || [...changedPaths].some(path => macroSources.has(path)) && !macrosCurrent()) {
        try {
          await macros.reload();
          session = await ctx.reopen();
          macroSources = new Set(macros.sources());
          macrosStale = false;
          rolledBack = true;
        } catch (e) {
          macrosStale = true;
          macrosFailed(e);
        }
      }
      if (!macroFailure) try {
        updated = await session.compile({ changes: sourceChanges });
      } catch (e) {
        failure = e instanceof Error ? e.message : String(e);
        // A macro that this round was the first to use: the next round tries again
        if (macros.failedReads.length > 0) macrosFailed(e);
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
          for (const file of macros.sources()) macroSources.add(file);
          macroFiles = accepted ? readByMacros : new Set([...macroFiles, ...readByMacros]);
          missingFiles = new Set(accepted ? read.missingCandidates : [...missingFiles, ...read.missingCandidates]);
          missing = new Set(accepted ? read.missingCandidateDirs : [...missing, ...read.missingCandidateDirs]);
        }
        watchDirs(dirs());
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
      // Subscribe to both snapshots while the old child still runs, until the round is reported.
      const bothDirs = [...previousDirs, ...dirs(), ...watchedDirsOf(updated.dependencies.watchedFiles, targetFile), ...updated.dependencies.missingCandidateDirs];
      watchDirs(bothDirs);
      for (const d of updated.warnings) host.stderr(`${formatDiag(d, "warning")}\n`);
      for (const path of changedPaths) if (libraries.has(path)) host.stderr(`[hot-notice] ${path} changed; run lith watch again to apply this\n`);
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
        candidate = runtimePlan(overrides.index, manifest, fe, surface, "binary");
        candidateNative = scanNative(fe);
        nativeWatched = candidateNative.watched;
        nativeAbsent = candidateNative.absent;
        watchDirs(bothDirs, dirs());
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
      await gateway.ended();
      if (lease.promote && !manifest.inspect) gateway.restart();
    }
  }
}
