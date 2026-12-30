// `lith build | run | check`: one compilation, from the arguments to the program. What only some of them need is handed in.
import { residentCheck } from "./commands/control.ts";
import { writeEditorTypes } from "./project/editor-types.ts";
import { ensureShards } from "./project/fetch-shards.ts";
import { runtimeNeeds, runtimePlan, runtimeLink, preflight, usesNetwork } from "./project/build-plan.ts";
import { encodeTreeSeg } from "../hir/wire/wire.ts";
import type { FrontendSuccessOutput } from "../fe/index.ts";
import { posixDirname, posixNormalize, posixRelative, type AppModuleFile } from "../fe/spec/module-keys.ts";
import { RELEASE_PASSES, releaseLowering, type ReleaseOptions, type ReleaseResult } from "../mir/pipeline/release-pipeline.ts";
import { FateLog } from "../mir/analysis/escape-report.ts";
import type { MirInstance } from "../mir/optimization/m3-instantiate.ts";
import type { CacheVersions } from "./cache/keys.ts";
import { digestReads, type SourceReads } from "./cache/program.ts";
import { sha256Bytes } from "../hir/shared/hash.ts";
import { entryProjectRoot, inferEntry } from "./project/entry-project.ts";
import { exportMapText, forDev, linkProgram } from "./toolchain/link.ts";
import { compileUnit, openObjCache, readInline, type MachineSpec, type ObjCache } from "./codegen/llvm-task.ts";
import { discoverMacros, namedEntries, archivePath, readProjectLithConfig, tooNewPackages, resolveProjectLibs } from "./project/lith-config.ts";
import { BackendStageError, compileDevObjects, emitDevUnits, emitting, llvmLevelForMode, llvmPipeline, liveInstances, type BackendInput, type DriverPool, type MirLowering } from "./pipeline.ts";
import { inlinePool } from "./workers/worker-tasks.ts";
import { encodeRequirements, headlessClosure, nativeRequirements, type NativeRequirements, writeAppModules, type AppModule } from "./project/app-modules.ts";
import { buildSwift } from "./toolchain/swift.ts";
import { FfiSurface } from "./commands/surface.ts";
import { verifyDarwinObject, type ShardIndex } from "./toolchain/archive.ts";
import { androidFirmware, darwinObjectVersion, mobileTarget, entryFormFor } from "./packaging/mobile.ts";
import { linuxGnu } from "./toolchain/toolchain.ts";
import { quoteStr } from "./workers/macro-worker-program.ts";
import { ALL_TARGET_TRIPLES, loadAppBundleConfig, resolveCrossTarget, writeAppBundle } from "./commands/mobile.ts";
import { checkArchiveSources, installedIndex, linuxLinkInputs, withArchives, runtimeLibraries, sharedLibraries, manifestFromRows, selectShards, resolveCodegen, resolveLinker, rustTriple, cpuBaseline, locateLiblith, prefixTarget, readLiblithManifest, type LiblithManifest, type ToolchainOverrides } from "./project/prefix.ts";
import { intlDataProvider, type IntlDataProvider } from "./project/intl-data.ts";
import { TaskPool, maxJobs } from "./workers/scheduler.ts";
import { encodePacket } from "../host/cdp.ts";
import { assetObjects, assetPaths } from "./project/assets.ts";
import { programLicenses, readsLicenses, withLicenses } from "./packaging/licenses.ts";
import { str, type Parsed } from "./commands/build-args.ts";
import { UsageError } from "./commands/args.ts";
import { formatDiag, CompileFailure, prepareMacros, frontEnd, type CompilationInput, type WatchCallbackContext } from "./frontend.ts";
import { ProjectMacros } from "./project-macros.ts";
import { tripleOs } from "../util/target.ts";
import type { CliHost } from "./cli-host.ts";
import type { finishApkBuild } from "./packaging/apk.ts";

/** What only some builds need. Handed in, because the others read nothing of it: tools/gates/boundaries.mjs refuses an import. */
export interface Parts {
  /** Repeats `build` until the sources are right once. */
  first(host: CliHost, p: Parsed, entry: string, build: () => Promise<number>): Promise<number>;
  /** Follows the program of the first build until it is over. */
  loop(host: CliHost, p: Parsed, target: CompilationInput, cacheDir: string | undefined, pool: DriverPool | undefined, manifest: LiblithManifest | undefined,
    overrides: ToolchainOverrides, ctx: WatchCallbackContext, macros: ProjectMacros): Promise<number>;
  /** Makes the APK of a linked library. */
  finishApk: typeof finishApkBuild;
}

/** The standard library that inspected programs are compiled with, from the installed toolchain. */
export function inspectedStd(host: CliHost, index: ShardIndex): string {
  const dir = host.join(index.dir, "inspect-std");
  if (!host.exists(host.join(dir, "internal-system.d.ts"))) throw new Error("error[LITH-TC-002]: missing " + dir + ", which inspected programs are compiled with"
    + "\n  fix: run `lith toolchain prepare`");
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

export function targetOf(host: CliHost, p: Parsed): CompilationInput {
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

export async function runProgram(host: CliHost, output: string, args: readonly string[], propagateSpawnError = false): Promise<number> {
  return host.start(output, args, propagateSpawnError).exited;
}

export function failureText(e: CompileFailure | BackendStageError): string {
  if (e instanceof CompileFailure) return `lith: compilation failed (${e.message})\n`;
  return `lith: ${e.stage === "emit" ? (e.ice ? "internal compiler error (ICE)" : "emit failed") : "LLVM failed"}: ${e.message}\n`;
}

export async function buildOrRun(host: CliHost, p: Parsed, timing: Map<string, number>, parts: Parts, sources?: SourceReads): Promise<number> {
  if (str(p, "--from") === "ll") return fromLl(host, p);
  const target = targetOf(host, p);
  if (p.command === "check" && !p.flags.has("--no-cache") && host.control && host.watchSupport && !target.os && !target.entries && !p.flags.has("--all-targets") && !p.flags.has("--lib")) {
    const entry = target.kind === "entry" ? target.entry : target.tsconfig;
    const live = await residentCheck(host.control, host.cwd(), host.watchSupport, entry, text => host.stderr(text));
    if (live) {
      for (const lib of resolveProjectLibs(host.frontendFs, entry, rustTriple(host.platform, host.arch))) checkArchiveSources(host, host.toolchainOverrides(), lib);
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
        await afterPoolStart(host, p, timing, variant, cacheDir, emit, pool, jobs, lowerMir, parts, sources);
      }
      return await afterPoolStart(host, p, timing, { ...target, contract: true }, cacheDir, emit, pool, jobs, lowerMir, parts, sources);
    }
    if (p.command === "watch") p.session = { promote: false };
    const build = () => afterPoolStart(host, p, timing, target, cacheDir, emit, pool, jobs, lowerMir, parts, sources);
    const status = p.command === "watch" ? await parts.first(host, p, target.kind === "entry" ? target.entry : target.tsconfig, build) : await build();
    if (!p.session?.promote) return status;
    p.flags.set("--inspect", "0");
    host.stderr("[hot-restart] enabling inspector\n");
    return await build();
  } finally {
    try { await p.session?.gateway?.close(); }
    finally { p.session?.release?.(); await pool?.close(); }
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
  parts: Parts,
  sources?: SourceReads,
): Promise<number> {
  // Resolve `--lib` (CLI wins), else `package.json` `"lith": { "lib": … }`, else toolchain default.
  const targetFile = target.kind === "entry" ? target.entry : target.tsconfig;
  const explicitLibs = p.libs?.map(path => host.resolvePath(archivePath(path, "--lib")));
  for (const path of explicitLibs ?? []) if (!host.exists(path)) throw new Error(`archive not found: ${path}`);
  const mobile = target.mobile;
  const expected = mobile?.rust ?? rustTriple(host.platform, host.arch);
  const inspect = p.flags.has("--inspect") || p.flags.has("--inspect-brk");
  const archives = (explicitLibs ?? resolveProjectLibs(host.frontendFs, targetFile, expected)).map(path => {
    // An archive with the runtime in it has another build for inspection beside it, or is that build itself
    const variant = path + ".inspect.a";
    return inspect && host.exists(variant) ? variant : path;
  });
  const baseOverrides = host.toolchainOverrides();
  const flavor = inspect ? "inspect" : "plain";
  // Only a development program may receive code: it alone gets the hot ABI, whose entry points no other program names.
  const development = inspect || !(p.flags.has("--release") || p.command === "check");
  const base = withArchives(host, mobile ? { prefix: baseOverrides.prefix, mobile } : baseOverrides, archives);
  let chosenLib = archives.length > 0 ? base.liblith : undefined;
  // Every program links these, and what comes next looks for them on disk
  const catalog = chosenLib === undefined ? installedIndex(host, base, flavor) : undefined;
  if (catalog && !frontEndOnly(p, emit)) await ensureShards(host, catalog, selectShards(catalog, new Set()));
  const linux = mobile && linuxGnu(mobile.rust) && p.command === "build" && emit === undefined
    ? linuxLinkInputs(host, base, flavor) : undefined;
  const index = linux?.index ?? catalog;
  const project = readProjectLithConfig(host.frontendFs, targetFile);
  if (project?.config?.editorTypes) writeEditorTypes(host, project.dir, host.stdRoot);
  // LITH_HOME without the version that a dispatching `lith` chose is the caller's own choice, which goes before a pin
  if (index && (!host.env("LITH_HOME") || host.env("LITH_TOOLCHAIN"))) {
    const pin = project?.config?.toolchain;
    if (pin !== undefined && pin !== index.version) throw new Error("lith.toolchain requires " + pin + ", installed " + index.version);
  }
  const tooNew = index ? tooNewPackages(host.frontendFs, targetFile, index.version) : [];
  if (tooNew.length > 0) throw new Error(tooNew.join("\n") + "\n  fix: a newer toolchain (lith toolchain use <version>), or an older version of the package");
  if (inspect && !index && chosenLib === undefined) {
    const base = locateLiblith(host, baseOverrides);
    if (base === undefined) throw new Error("missing toolchain archive");
    chosenLib = base + ".inspect.a";
    if (!host.exists(chosenLib) || !host.exists(host.join(posixDirname(base), "dev-inspect.a"))) {
      throw new Error("missing inspect shards beside " + base + " (build with lith-native.mjs inspect-archive)");
    }
  }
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

  let macros: ProjectMacros | undefined;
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
    // The closed-world MacroWorker runs in the host JIT. Mobile and inspect
    // archives describe the child only. Keep project.inspect for macro expansion.
    const useHostArchive = mobile !== undefined || inspect;
    macros = new ProjectMacros(() => discoverMacros(host.frontendFs, targetFile), (names, failedReads) => prepareMacros(
      host, targetFile, cacheDir, pool, jobs, useHostArchive ? undefined : manifest, useHostArchive ? baseOverrides : overrides,
      !frontEndOnly(p, emit), !p.flags.has("--release"), inspect, target.os, failedReads, names,
    ), () => host.now());

    const projectMacros = macros;
    const t = host.now();
    const watchFn = p.command === "watch"
      ? (ctx: WatchCallbackContext) => parts.loop(host, p, target, cacheDir, pool, manifest, overrides, ctx, projectMacros)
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
    let built: Awaited<ReturnType<typeof frontEnd>>;
    try {
      built = await frontEnd(
        host, target, cacheDir, pool, !frontEndOnly(p, emit), apps, manifest?.nativeFns ?? [], projectMacros, watchFn, inspect,
        inspectStdDir, p.result,
      );
    } finally {
      // What `check --watch` and a first build that fails wait for also has the macros own sources
      p.result?.inputs?.push({ watchedFiles: projectMacros.sources(), missingCandidates: [], missingCandidateDirs: [] }, ...projectMacros.failedReads);
    }
    const { out: fe, versions, status, reads } = built;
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
    if (projectMacros.spent > 0) timing.set("macros", projectMacros.spent);
    timing.set("frontend", host.now() - t - projectMacros.spent);
    if (target.entries && [...target.entries.values()].some((file, i) => fe.moduleFiles?.get(fe.program.entryModules[i]!)?.file !== posixNormalize(file))) {
      throw new Error("named entry did not resolve to a distinct program root");
    }
    const os = target.os ?? tripleOs(rustTriple(host.platform, host.arch))!;
    const foregroundGuard = target.app ? headlessClosure(fe, new Map([...target.entries!.keys()].map((name, i) => [name, i])), target.app) : new Set<string>();
    if (index && foregroundGuard.size) {
      const selected = selectShards(index, foregroundGuard);
      for (const row of index.rows) {
        // An inspected headless entry has no window to show; without the inspector the gui row only describes the archive
        if (row.k === "feature" && (row["name"] === "gui" && inspect || row["name"] === "gpu") &&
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
      await writeAppBundle(host, target.app, os, needs, overrides.prefix, output, emit, p.flags.has("--apk"));
    }
    if (emit === "hir") {
      writeHirSegments(host, host.resolvePath(str(p, "-o") ?? host.cwd()), fe);
      return 0;
    }
    return await backEnd(host, p, timing, target, cacheDir, emit, pool, lowerMir, fe, versions, manifest, overrides, needs, parts);
  } finally {
    await macros?.dispose();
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
  parts: Parts,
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
    await preflight(host, plan, fe);
    const buildManifest = { ...plan.codegen, fixedProgram: p.command !== "watch", entryNames: target.entries && [...target.entries.keys()], entryForm, debugInfo: p.flags.has("--debug-info"), framePointers: lineTables, lineTables };
    if (p.facts !== undefined) p.facts.sources = fe.sourceBytes;
    const intlData: IntlDataProvider = intlDataProvider(host, cacheDir, target.kind === "entry" ? target.entry : target.tsconfig);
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
        frontend: fe, host, llvm, toolchain, manifest: buildManifest, workDir, objCache, pool: pool ?? (lowerMir ? undefined : inlinePool(host, llvm)), lowerMir, discardText: true, intlData, keepLl: keepWork || emit !== undefined,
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
    const resolved = await runtimeLink(host, resolveLinker(host, overrides, toolchain), plan, fe, objects, workDir);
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
      await parts.finishApk(host, apk, output, overrides.prefix, target.mobile!.rust, p.flags.has("--release"), needs, p.result, sharedLibraries(links, "android", tc.liblith), licenses);
      return 0;
    }
    if (runDir === undefined) { if (p.result) p.result.output = output; return 0; }
    t = host.now();
    const code = p.flags.has("--json")
      ? await host.telling(async () => {
        const status = await host.start(output, p.programArgs, false, text => { if (p.result) p.result.stdout = (p.result.stdout ?? "") + text; }).exited;
        p.ran?.(status);
        return status;
      })
      : await runProgram(host, output, p.programArgs);
    timing.set("run", host.now() - t);
    return code;
  } finally {
    llvm.close();
    if (runDir !== undefined) host.removeDir(runDir);
    if (emit === undefined && !keepWork) host.removeDir(workDir);
  }
}
