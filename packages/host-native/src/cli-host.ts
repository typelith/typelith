import { ownMacros } from "#own-macros";
import { watchQueue } from "../../compiler/src/driver/watch/watch-queue.ts";
import { commandIO } from "./commands.ts";
import { controlIO } from "./control.ts";
import { listenInspector } from "./inspector.ts";
// The native lith's CliHost (packages/compiler/src/driver/cli.ts), the counterpart of
// packages/host-node/src/cli-host.mjs, written only against std's platform modules (lith:fs, lith:path, lith:process,
// lith:crypto) so `lith build` turns driver/cli.ts plus this package into the native lith (bin/lith.ts):
//
// - toolchain: everything from the prefix (prefix.ts); the driver gets the prefix as ToolchainOverrides.prefix;
// - front end: lith:fs read-only file system, the checker in this process (compiler/src/fe/checker), native lith:worker task pool;
// - libLLVM through lith:ffi (packages/llvm);
// - typed HIR macros run in independent MacroWorkers (driver/workers/macro-worker-pool.ts).

import type { CliHost, ProgramCapture, RunningProgram, WatchChanges } from "../../compiler/src/driver/cli-host.ts";
import type { CacheInputs } from "../../compiler/src/driver/cache/keys.ts";
import { fromTerminal, OUTPUT_GRACE_MS } from "../../compiler/src/driver/started-program.ts";
import type { ToolchainOverrides } from "../../compiler/src/driver/project/prefix.ts";
import type { DriverPool } from "../../compiler/src/driver/pipeline.ts";
import { CheckerClient } from "../../compiler/src/fe/checker/client.ts";
import type { TirClient, TirClientOptions } from "../../compiler/src/fe/checker/snapshot-client.ts";
import { acquireDevSession, RemoteHotJit } from "../../llvm/src/orc-remote.ts";
import { Llvm, hostNames, loadProgramLibrary, runtimeSymbols, startProgramWorker } from "../../llvm/src/index.ts";
import type { LoadedProgram } from "../../llvm/src/index.ts";
import { readdirSync, existsSync, mkdtempSync, realpathSync, rmSync, watch } from "lith:fs";
import { stdout, stderr } from "lith:process";
import { dirname, join, resolve } from "./host-path.ts";
import { cwd, env, platform, signalNumber, spawn, tmpdir, type ChildProcess } from "lith:process";
import { sha256File, NativeCacheInputs, nativeDefaultCacheDir, nativeTreeHash } from "./cache-inputs.ts";
import { createNativeDriverHost } from "./driver-host.ts";
import { createNativeReadonlyFs } from "./frontend-host.ts";
import { LiveWork } from "./live-work.ts";
import { locateLibLlvm, locatePrefix } from "./prefix.ts";
import { checkerThreads, createNativeWorkerHost } from "./worker-pool.ts";

export interface NativeCliHost extends CliHost {
  closeOutput(): Promise<void>;
}

const live = new LiveWork();

/** Ends every program the driver started that is still running (bin/lith.ts calls it before any exit). */
export function stopLivePrograms(): void {
  live.stop();
}

function nativeWatchChanges(target: string | readonly string[]): WatchChanges {
  return watchQueue({
    dirname, exists: existsSync, realpath: path => realpathSync(path),
    subscribe(dir, emit) {
      const watcher = watch(dir, { recursive: false, debounce: 0 });
      void (async () => {
        try {
          for (;;) {
            const step = await watcher.next();
            if (step.done) return;
            emit(join(dir, step.value.filename), step.value.eventType === "rename");
          }
        } catch { /* watcher closed or directory removed */ }
      })();
      return watcher;
    },
  }, target, 4);
}

/** `complete`: whether the command needs the standard library of the prefix. */
export function createNativeCliHost(complete = true): NativeCliHost {
  const base = createNativeDriverHost(start => live.tool(start));
  const pool = createNativeWorkerHost();
  const prefix = locatePrefix(complete);
  const cache = new NativeCacheInputs(prefix);
  const out = stdout().getWriter();
  const errStream = stderr();
  const err = errStream.getWriter();
  const encoder = new TextEncoder();
  let written: Promise<void> = Promise.resolve();
  let libllvm: string | undefined;
  const libllvmPath = (): string => {
    const found = libllvm ?? locateLibLlvm(prefix);
    libllvm = found;
    return found;
  };
  const orcShim = (): string => {
    const path = join(prefix.root, "lib", platform === "darwin" ? "liblith_orc_remote.dylib" : platform === "win32" ? "lith_orc_remote.dll" : "liblith_orc_remote.so");
    if (!existsSync(path)) throw new Error(`no ${path}: hot patches and macro programs are linked with it, and every toolchain contains it`);
    return path;
  };
  const startProgram = (path: string, args: readonly string[], propagateSpawnError = false,
    output?: ((text: string) => void) | ProgramCapture, dev?: Record<string, string>): RunningProgram => live.making((): RunningProgram => {
    const capture = typeof output === "object" ? output : undefined;
    let child: ChildProcess;
    try {
      child = spawn(path, [...args], {
        stdio: capture ? ["ignore", "pipe", "pipe"] : output ? ["inherit", "pipe", "inherit"] : "inherit",
        ...(capture ? { cwd: capture.cwd } : {}),
        ...(dev !== undefined || capture?.env ? { env: { ...env, ...dev, ...capture?.env } as Record<string, string> } : {}),
      });
    } catch (e) {
      if (propagateSpawnError) throw e;
      void err.write(encoder.encode(`lith: cannot run ${path}: ${e instanceof Error ? e.message : String(e)}\n`));
      return { exited: Promise.resolve(127), kill: (): void => {} };
    }
    const exited = child.exited.then((st): number => {
      if (capture) capture.signal = st.signal;
      return st.status !== null ? st.status : 128 + (st.signal !== null ? (signalNumber(st.signal) ?? 0) : 0);
    });
    const drain = async (stream: ReadableStream<Uint8Array>, append: (text: string) => void): Promise<void> => {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let timer: ReturnType<typeof setTimeout> | undefined, open = true;
      void exited.then(() => { if (open) timer = setTimeout(() => { reader.cancel().catch(() => {}); }, OUTPUT_GRACE_MS); });
      for (;;) {
        const part = await reader.read();
        if (part.done) break;
        append(decoder.decode(part.value, { stream: true }));
      }
      open = false;
      clearTimeout(timer);
      append(decoder.decode());
    };
    let done = exited;
    if (capture) {
      const stdout = drain(child.stdout!, text => { capture.stdout += text; });
      const stderr = drain(child.stderr!, text => { capture.stderr += text; });
      done = Promise.all([exited, stdout, stderr]).then(([code]) => code);
    } else if (typeof output === "function") done = drain(child.stdout!, output).then(() => exited);
    return live.track({ exited: done, kill: (signal?: string): void => {
      if (!fromTerminal(signal, errStream.isTTY)) child.kill(signal ?? "SIGTERM");
    }, identity: child.identity, inTerminal: errStream.isTTY }, dev !== undefined);
  }, signal => ({ exited: Promise.resolve(128 + signal), kill: (): void => {} }));
  return {
    ...base,
    runtimeSymbols,
    control: controlIO,
    commands: commandIO(base, prefix.root, prefix.compilerSrc),
    macros: ownMacros?.(prefix.stdRoot) ?? {
      kind: "native",
      runtimeNames: (): ReadonlySet<string> => hostNames(runtimeSymbols()),
      load: (path: string): LoadedProgram => loadProgramLibrary(path, runtimeSymbols(), base.platform),
      start: startProgramWorker,
    },
    openRemoteJit: (path: string, page: number, traces: boolean): RemoteHotJit => new RemoteHotJit(path, page, traces),
    workers: pool.workers,
    stdout: (text: string): void => { written = out.write(encoder.encode(text)); },
    stderr: (text: string): void => { void err.write(encoder.encode(text)); },
    closeOutput: async (): Promise<void> => {
      await out.close();
      await err.close();
    },
    cwd: (): string => cwd(),
    resolvePath: (path: string): string => resolve(path),
    assetDirectory: (dir: string): string[] => readdirSync(dir),
    frontendFs: createNativeReadonlyFs(),
    openChecker: (dir: string, pool: DriverPool | undefined, opts: TirClientOptions): TirClient => new CheckerClient(dir, pool && checkerThreads(pool), opts),
    stdRoot: prefix.stdRoot,
    baseTsconfig: prefix.baseTsconfig,
    compilerSrc: prefix.compilerSrc,
    llvmRoot: prefix.llvmRoot,
    fileSha256: sha256File,
    treeHash: (dir: string): string => nativeTreeHash(dir),
    get libllvm(): string {
      return libllvmPath();
    },
    openLlvm: (): Llvm => Llvm.open(libllvmPath(), pool.gate),
    toolchainOverrides: (): ToolchainOverrides => ({ prefix: prefix.root }),
    defaultCacheDir: (): string => nativeDefaultCacheDir(),
    cacheInputs: (options: string, withLlvm: boolean): CacheInputs => cache.inputs(options, withLlvm ? libllvmPath() : undefined),
    makeTempDir: (name: string, parent?: string): string => live.addDir(() => parent === undefined ? realpathSync(mkdtempSync(join(tmpdir(), name))) : mkdtempSync(join(parent, name))),
    removeDir: (path: string): void => live.removeDir(path),
    start: startProgram,
    telling: work => live.telling(work, () => written),
    watchSupport: {
      report: (event: unknown): void => { void err.write(encoder.encode(`[hot-revision] ${JSON.stringify(event)}\n`)); },
      library: orcShim,
      acquireDevSession,
      listenInspector,
      start: (path: string, args: readonly string[], dev: Record<string, string>, write?: (text: string) => void): RunningProgram =>
        startProgram(path, args, true, write, dev),
      changes: nativeWatchChanges,
    },
    now: (): number => performance.now(),
  };
}
