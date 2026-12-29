// The driver of this checkout from source in Node: the host of its tests. On top of DriverHost (driver-host.mjs) it adds the Worker pool
// (driver-pool.mjs), the checker of the native lith, libLLVM, toolchain and cache root lookup, temporary directory cleanup on signals, typed
// macro loading and watch support. The compiler that programs are built with is the native one (tools/lib/native-lith.mjs).
import { watchQueue } from "../../compiler/src/driver/watch/watch-queue.ts";
import { commandIO } from "./commands/index.mjs";
import { controlIO } from "./commands/control.mjs";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, watch } from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { acquireDevSession, RemoteHotJit } from "../../llvm/src/orc-remote.ts";
import { Llvm, runtimeSymbols } from "../../llvm/src/index.ts";
import { SYSTEM_DSYMUTIL, rustTriple } from "../../compiler/src/driver/project/prefix.ts";
import { createNodeDriverHost } from "./driver-host.mjs";
import { createNodeWorkerHost, processInitGate } from "./driver-pool.mjs";
import { fileSha256, nodeCacheInputs, defaultCacheDir, treeHash } from "./cache-inputs.mjs";
import { createNodeReadonlyFs } from "./frontend-host.mjs";
import { findLibLlvm } from "./libllvm.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { openChecker } from "../../../tools/lib/checker.mjs";
import { locateIntlDatagen } from "./intl-datagen.mjs";
import { publishFileSync, publishedFileExists, tempPathFor } from "./atomic-file.mjs";
import { plainArchive } from "./checkout-archive.mjs";
import { compileAllocator } from "./allocator.mjs";
import { listenInspector } from "./inspector.mjs";
import { startHotProgram } from "./hot-program.mjs";
import { LiveWork } from "../../compiler/src/driver/watch/live-work.ts";
import { fromTerminal } from "../../compiler/src/driver/watch/stop-program.ts";
import { remoteShim } from "./remote-shim.mjs";
import { loadNodeTypedMacro } from "./typed-macro.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const STD_ROOT = join(LITH, "packages/std");
const BASE_TSCONFIG = join(LITH, "packages/tsconfig/tsconfig.json");

function checkoutToolchain(env, cacheDir) {
  const triple = rustTriple(process.platform, process.arch);
  const prefix = join(LITH, "out/toolchain", triple);
  const installed = existsSync(join(prefix, "lib/lith", triple, "manifest.json"));
  const liblith = env.LITH_LIBLITH_A ?? (installed ? undefined : plainArchive(LITH, triple, env));
  const exe = process.platform === "win32" ? ".exe" : "";
  const clangDir = [env.LITH_LLVM, "/opt/homebrew/opt/llvm@23/bin"].filter(Boolean).find((d) => existsSync(join(d, "clang" + exe)));
  const linker = clangDir !== undefined ? join(clangDir, "clang" + exe) : undefined;
  const dsymutil = process.platform !== "darwin"
    ? undefined
    : [clangDir === undefined ? undefined : join(clangDir, "dsymutil"), SYSTEM_DSYMUTIL].find((p) => p !== undefined && existsSync(p));
  let allocator;
  const source = join(LITH, "crates/lith-runtime/allocator/system.c");
  if (linker !== undefined && existsSync(source)) {
    const hash = createHash("sha256").update(readFileSync(source)).digest("hex").slice(0, 16);
    const dir = join(cacheDir ?? tmpdir(), "lith-cli");
    allocator = join(dir, `lithalloc-${triple}-${hash}.o`);
    if (!publishedFileExists(allocator)) {
      mkdirSync(dir, { recursive: true });
      const tmp = tempPathFor(allocator);
      compileAllocator(linker, source, tmp);
      publishFileSync(tmp, allocator);
    }
  }
  const datagen = locateIntlDatagen({ lithRoot: LITH, cacheRoot: cacheDir, env });
  return { prefix: installed ? prefix : undefined, liblith, allocator, linker, dsymutil, intlDatagen: datagen };
}

const live = new LiveWork({
  onSignal: (signal, handler) => process.on(signal, handler),
  signalNumber: (signal) => constants.signals[signal],
  // process.exit can truncate a final JSON result queued on a pipe.
  flushOutput: () => new Promise(resolve => process.stdout.write("", resolve)),
  exit: (code) => process.exit(code),
  removeDir: (dir) => rmSync(dir, { recursive: true, force: true }),
});
process.once("exit", () => live.stop());

function watchDirectories(target) {
  return watchQueue({
    dirname, exists: existsSync, realpath: realpathSync,
    // Windows reports the watched directory itself going away as an error; the watcher above it reports it as well
    subscribe: (dir, emit) => watch(dir, { recursive: false }, (type, name) => { if (name) emit(join(dir, name.toString()), type === "rename"); }).on("error", () => {}),
  }, target, 20);
}

export function createNodeCliHost(env = process.env) {
  const base = createNodeDriverHost(env, (tool, result) => live.tool(tool, result));
  let libllvm;
  let overrides;
  const cacheDirOrUndefined = () => {
    try {
      return defaultCacheDir(env);
    } catch {
      return undefined;
    }
  };
  return {
    ...base,
    commands: commandIO, control: controlIO,
    runtimeSymbols,
    openRemoteJit: (path, page) => new RemoteHotJit(path, page),
    workers: createNodeWorkerHost(),
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t),
    cwd: () => process.cwd(),
    resolvePath: (p) => resolve(p),
    assetDirectory: (dir) => readdirSync(dir),
    frontendFs: createNodeReadonlyFs(),
    macros: { kind: "in-process", load: loadNodeTypedMacro },
    openChecker: (cwd, _pool, opts) => openChecker(cwd, opts),
    stdRoot: STD_ROOT,
    baseTsconfig: BASE_TSCONFIG,
    compilerSrc: join(LITH, "packages/compiler/src"),
    llvmRoot: join(LITH, "packages/llvm"),
    fileSha256,
    treeHash: (dir) => treeHash(dir, [dir]),
    get libllvm() {
      libllvm ??= findLibLlvm(env);
      return libllvm;
    },
    openLlvm() {
      return Llvm.open(this.libllvm, processInitGate());
    },
    toolchainOverrides() {
      overrides ??= env.LITH_HOME ? {} : checkoutToolchain(env, cacheDirOrUndefined());
      return overrides;
    },
    defaultCacheDir: () => defaultCacheDir(env),
    cacheInputs(options, withLlvm) {
      return nodeCacheInputs({ checker: nativeLith({ checkerOnly: true }), libllvm: withLlvm ? this.libllvm : undefined, stdRoot: STD_ROOT, options });
    },
    makeTempDir: (prefix, parent) => live.addDir(parent === undefined ? realpathSync(mkdtempSync(join(tmpdir(), prefix))) : mkdtempSync(join(parent, prefix))),
    removeDir: (p) => live.removeDir(p),
    start(path, args, propagateSpawnError = false, output) {
      const capture = typeof output === "object" ? output : undefined;
      const stdio = capture ? ["ignore", "pipe", "pipe"] : output ? ["inherit", "pipe", "inherit"] : "inherit";
      const child = spawn(path, args, { stdio, env, cwd: capture?.cwd });
      if (capture) {
        for (const name of ["stdout", "stderr"]) child[name].setEncoding("utf8").on("data", text => { capture[name] += text; });
      } else if (output) child.stdout.setEncoding("utf8").on("data", output);
      const exited = new Promise((res, reject) => {
        child.on("error", (e) => {
          if (propagateSpawnError) return reject(e);
          process.stderr.write(`lith: cannot run ${path}: ${e.message}\n`);
          res(127);
        });
        child.on("close", (code, signal) => {
          if (capture) capture.signal = signal;
          res(code ?? 128 + (constants.signals[signal] ?? 0));
        });
      });
      return live.track({ exited, kill: (signal) => { if (!fromTerminal(signal, !!process.stderr.isTTY)) child.kill(signal); } });
    },
    watchSupport: {
      report: event => process.stderr.write(`[hot-revision] ${JSON.stringify(event)}\n`),
      library: () => remoteShim(env, cacheDirOrUndefined() ?? tmpdir()),
      acquireDevSession,
      listenInspector,
      start: (path, args, dev, write) => live.track(startHotProgram(path, args, { ...env, ...dev }, write), true),
      changes: (target) => watchDirectories(target),
    },
    now: () => performance.now(),
  };
}
