#!/usr/bin/env node
// The native lith: assembles the checkout's toolchain prefix and builds packages/host-native/bin/lith.ts into <prefix>/bin/lith. Only this
// tool knows the checkout; the native lith finds everything relative to its prefix, so a copy made with `cp -RL` works anywhere.
//
//   node tools/lith-native.mjs prefix                      assemble out/toolchain/<rust triple>/ (read-only: no cargo; prints the path)
//   node tools/lith-native.mjs archive | lapis-archive [--test-probes] | db-archive   install the shards of the runtime into the prefix;
//        --target <Linux GNU triple>: compile against its distribution sysroot, also for native releases
//   node tools/lith-native.mjs build [--release] [--fresh]   prefix + bin/lith, stage 1: built by the previous generation
//        (LITH_BOOTSTRAP, build/previous.mjs), or stage 2 when that one has another ABI; kept when its stamp (native-stamp.mjs: sources,
//        toolchain, binary) is current, unless --fresh
//   node tools/lith-native.mjs stage <2|3> [--release]     stage 2 is stage 1 building the compiler into <prefix>/stage2/lith, stage 3 is
//        stage 2 doing the same; prints the sha256. Stage 3 has to have the bytes of stage 2
//   node tools/lith-native.mjs next-abi [--release]      stage 3 builds the compiler on the way that a new ABI takes, and gets its own bytes
//   node tools/lith-native.mjs relocatable                 the prefix copied with `cp -RL` out of the checkout: --help,
//        build hello.ts and run it there (LITH_HOME unset)
//   node tools/lith-native.mjs gate                        the gate `bootstrap`: stages 1 to 3, next-abi and relocatable, in a new cache
//   node tools/lith-native.mjs release <directory> --version <v> --llvm <LLVM>   stages 1 to 3 as a release, then the toolchain of this
//        platform as an OCI layout in <directory> and as the offline bundle <directory>.tar (build/release-toolchain.mjs)
//   Exit code 0 when everything is right, 1 when not, 2 when something that is needed is missing.
//
// Prefix layout (packages/host-native/src/prefix.ts): bin/{lith,clang,ld.lld|ld64.lld}, lib/lith/{std,tsconfig},
// lib/lith/<rust triple>/{manifest.json,abi-manifest.json,shards/,lithalloc.o}, lib/<libLLVM>.

import { rustTriple } from "../packages/compiler/src/util/target.ts";
import { linuxGnu } from "../packages/compiler/src/driver/toolchain/toolchain.ts";
import { compileAllocator, HOST_FLAGS } from "../packages/host-node/src/allocator.mjs";
import { admit, nativeBuildThreads } from "./lib/joblock.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { options } from "./lib/cli.mjs";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { RELEASE_FILE } from "../packages/compiler/src/host/commands/toolchain.ts";
import { NAPI_TABLES } from "../packages/compiler/src/driver/toolchain/cas/napi-tables.ts";
import { locateTools } from "./corpus/toolchain.mjs";
import { defaultCacheDir } from "../packages/host-node/src/cache-root.mjs";
import { remoteShim } from "../packages/host-node/src/remote-shim.mjs";
import { generate } from "./gen.mjs";
import { holdLock } from "./lib/file-lock.mjs";
import { checkerArchive, prepareChecker, stage1Archive } from "./build/checker-archive.mjs";
import { SHARED } from "./build/component-inputs.mjs";
import { archiveSources, CHECKER_CRATE, linuxArchive, shardsProblem } from "./build/liblith-cas.mjs";
import { nativeBuildInputs, nativeIsCurrent, nativeStampProblem, stampNativeBuild } from "./build/native-stamp.mjs";
import { abiOf, checkoutRelease, NoPrevious, previousGeneration } from "./build/previous.mjs";
import { publishBuilt, publishCopy, publishLink, publishText } from "./build/prefix-publish.mjs";
import { selfhostProject } from "./build/selfhost-project.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const command = process.argv[2];
const archive = command === "archive" || command?.endsWith("-archive");
const opts = options(process.argv.slice(command === "stage" || command === "release" ? 4 : 3),
  ["jobs", ...(archive ? ["target"] : []), ...(command === "release" ? ["version", "llvm"] : [])], ["release", "fresh", "gui",
    ...(command === "lapis-archive" ? ["test-probes"] : [])]);
if (opts.target !== undefined && (process.platform !== "linux" || !linuxGnu(opts.target)))
  throw Error("expected --target x86_64-unknown-linux-gnu or aarch64-unknown-linux-gnu on Linux");
const budget = nativeBuildThreads();
// The stages in `gate` inherit its lease. A --jobs of their own may narrow it, never expand it.
const stageJobs = Number(opts.jobs ?? budget);
if (!Number.isSafeInteger(stageJobs) || stageJobs < 1) throw new Error("invalid build concurrency");
const lease = admit({ threads: Math.min(stageJobs, budget) });
const sha256 = (data) => createHash("sha256").update(data).digest("hex");

function prefixDir(triple) {
  return join(LITH, "out", "toolchain", triple);
}

const WIN = process.platform === "win32";
const EXE = WIN ? ".exe" : "";

function link(target, path) {
  // LITH_HOME can already name this prefix. Never replace an installed
  // archive (or tool) with a symlink to itself when reassembling it.
  if (resolve(target) === resolve(path)) return;
  // The frame pacing run and bootstrap dispose of their Cargo and cache trees: their products are copied, everything else linked. Both are
  // published atomically, so assemblies running at once neither collide nor show a reader a missing entry.
  const cargo = process.env.CARGO_TARGET_DIR;
  if ((cargo && resolve(target).startsWith(resolve(LITH, cargo) + sep)) ||
      resolve(target).startsWith(resolve(defaultCacheDir()) + sep)) {
    publishCopy(target, path);
    return;
  }
  publishLink(target, path);
}

/** Assembles the prefix; returns { prefix, triple } or exits 2 naming what is missing. */
function assemblePrefix() {
  const tools = locateTools(LITH, { ...process.env, LITH_LIBLITH_A: undefined, LITH_HOME: undefined }, { archive: false });
  if (tools.missing.length > 0) {
    console.error(`NOT RUN: missing ${tools.missing.join("; ")}`);
    process.exit(2);
  }
  const rt = rustTriple(process.platform, process.arch);
  const prefix = prefixDir(rt);
  for (const file of SHARED) link(join(LITH, file), join(prefix, file));
  link(join(LITH, "packages/std"), join(prefix, "lib/lith/std"));
  link(join(LITH, "packages/tsconfig"), join(prefix, "lib/lith/tsconfig"));
  // the compiler sources a MacroWorker program imports, and the toolchain's LLVM package (the prefix is self-contained)
  link(join(LITH, "packages/compiler/src"), join(prefix, "lib/lith/compiler/src"));
  link(join(LITH, "packages/compiler/package.json"), join(prefix, "lib/lith/compiler/package.json"));
  link(join(LITH, "packages/llvm"), join(prefix, "lib/lith/llvm"));
  // the Android firmware (crates/lapis-host/android: firmware.json + the .java sources it lists): `lith build --apk` reads the descriptor and compiles them (driver/packaging/apk.ts)
  link(join(LITH, "crates/lapis-host/android"), join(prefix, "lib/lith/android/firmware"));
  const dir = join(prefix, "lib/lith", rt);
  for (const file of NAPI_TABLES)
    publishCopy(join(LITH, "crates/lith-core/src/napi/exports", file), join(dir, "exports", file));
  link(tools.libllvm, join(prefix, "lib", basename(tools.libllvm)));
  // The LLVM of llvm.json has libraries of its own beside it, and a copy of the prefix needs them as well
  const { files } = JSON.parse(readFileSync(join(LITH, "tools/build/llvm.json"), "utf8")), beside = dirname(dirname(realpathSync(tools.libllvm)));
  for (const path of new Set(files.filter(file => file.group === "llvm").flatMap(file => Object.values(file.take)).map(path => path.replace(/\/$/, ""))))
    if (path.startsWith("lib/") && basename(path) !== basename(tools.libllvm) && existsSync(join(beside, path))) link(join(beside, path), join(prefix, path));
  const shim = remoteShim({ ...process.env, LITH_HOME: undefined }, defaultCacheDir());
  link(shim, join(prefix, "lib", basename(shim)));
  link(tools.clang, join(prefix, "bin/clang" + EXE));
  if (process.platform === "linux") {
    const orig = [tools.clang, realpathSync(tools.clang)].map(file => join(dirname(file), "../nix-support/orig-cc")).find(existsSync);
    const unwrapped = join(prefix, "bin/clang-unwrapped");
    if (orig) {
      const cc = readFileSync(orig, "utf8").trim();
      const compiler = statSync(cc).isDirectory() ? join(cc, "bin/clang") : cc;
      if (!existsSync(compiler)) throw Error(`${orig}: missing unwrapped clang ${compiler}`);
      link(compiler, unwrapped);
    } else rmSync(unwrapped, { force: true });
  }
  for (const lld of WIN ? ["lld-link.exe", "ld.lld.exe", "lld.exe"] : ["ld.lld", "ld64.lld"]) {
    const found = [dirname(tools.clang), ...(process.env.PATH ?? "").split(delimiter)].find((d) => d && existsSync(join(d, lld)));
    if (found !== undefined) link(join(found, lld), join(prefix, "bin", lld));
  }
  // Leave the installed release allocator intact when refreshing host tools.
  const manifest = join(dir, "manifest.json");
  if ((!archive || (opts.target && opts.target !== rt)) &&
      !(process.platform === "linux" && existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).glibc))
    installAllocator(dir, tools.clang);
  return { prefix, triple: rt, libllvm: tools.libllvm, clang: tools.clang };
}

function installAllocator(dir, clang, flags = HOST_FLAGS) {
  const source = join(LITH, "crates/lith-runtime/allocator/system.c");
  const alloc = join(dir, "lithalloc.o");
  const stampFile = `${alloc}.src-sha256`;
  const want = sha256(readFileSync(source)) + (flags.length ? sha256(JSON.stringify([clang, ...flags])) : "");
  if (!existsSync(alloc) || !existsSync(stampFile) || readFileSync(stampFile, "utf8") !== want) {
    // Compiled under a private name and renamed in: a parallel assembly never sees the object missing or half written
    publishBuilt(alloc, temp => compileAllocator(clang, source, temp, flags));
    publishText(stampFile, want);
  }
}

function timed(cmd, argv, opts = {}) {
  const t0 = performance.now();
  const r = spawnSync(cmd, argv, { encoding: "utf8", maxBuffer: 256 << 20, ...opts });
  return { code: r.signal ? 128 : r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", ms: performance.now() - t0, signal: r.signal };
}

/** Does the checker in a new compiler answer? One module it accepts and one with a type error. A compiler that fails is not installed. */
function tryChecker(exe, env) {
  const dir = mkdtempSync(join(tmpdir(), "lith-try-"));
  try {
    for (const [name, text, code] of [["good", "const n: number = [1, 2].length;\nconsole.log(n);\n", 0], ["bad", "const n: number = \"a\";\nconsole.log(n);\n", 1]]) {
      writeFileSync(join(dir, name + ".ts"), text);
      const r = timed(exe, ["check", name + ".ts", "--no-cache"], { cwd: dir, env });
      if (r.code !== code || (code !== 0 && !r.stderr.includes("TS2322"))) throw Error(`the new compiler answers ${r.code} to ${name}.ts:\n${r.stdout}${r.stderr}`);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/**
 * Builds the compiler into `out` with the compiler `exe`, the toolchain `home` and the archive `lib`. `install` puts it in place. Each
 * stage has to make its own bytes, so nothing comes from a cache; `cached` is for daily work on stage 1.
 */
function buildSelf({ exe, home, lib, target, ownMacros }, out, release, install, cached = false) {
  // Its own name in a directory of its own: a signature on macOS holds the name of the file
  mkdirSync(dirname(out), { recursive: true });
  const made = mkdtempSync(join(dirname(out), ".new-")), tmp = join(made, basename(out)), project = selfhostProject(LITH, home, ownMacros);
  const env = { ...process.env, LITH_LIBLITH_A: undefined, LITH_HOME: home, LITH_MAX_JOBS: String(lease.threads) };
  try {
    const r = timed(exe, ["build", ...(cached ? [] : ["--no-cache"]), ...(release ? ["--release"] : []), ...(target ? ["--target", target] : []),
      "--project", join(project, "tsconfig.json"), "--lib", lib, "-o", tmp], { env, stdio: ["ignore", "inherit", "inherit"] });
    if (r.code !== 0) {
      console.error(`FAIL  build ${out} exit code ${r.code} (${Math.round(r.ms)} ms)`);
      process.exitCode = 1;
      return false;
    }
    // A stack trace reads the debug sections. The symbol table, a seventh of the file, only helps profilers: the development build has it.
    if (release && process.platform === "linux") execFileSync("llvm-objcopy", ["--strip-all", "--wildcard", "--keep-section=.debug_*", tmp], { stdio: "inherit" });
    // The debug map names the archives on this machine. Stack traces read the .dSYM. `strip` signs again
    if (release && process.platform === "darwin") execFileSync("/usr/bin/strip", ["-S", tmp], { stdio: "inherit" });
    tryChecker(tmp, { ...env, LITH_HOME: prefixDir(rustTriple(process.platform, process.arch)) });
    if (install) install(tmp);
    else renameSync(tmp, out);
    // The notices of a release, and on macOS the lines for its stack traces. Those of the compiler before it go
    for (const beside of [".licenses.txt", ".dSYM"]) {
      rmSync(out + beside, { recursive: true, force: true });
      if (existsSync(tmp + beside)) renameSync(tmp + beside, out + beside);
    }
    console.log(`built ${relative(LITH, out)} (${(statSync(out).size / 1048576).toFixed(1)} MB, ${Math.round(r.ms / 1000)} s) sha256 ${sha256(readFileSync(out))}`);
    return true;
  } finally {
    rmSync(project, { recursive: true, force: true });
    rmSync(made, { recursive: true, force: true });
  }
}

function requireFresh(prefix) {
  const problem = nativeStampProblem(LITH, prefix);
  if (problem) throw Error(problem);
}

/** The target to link for, when the runtime in the prefix was built against the sysroot of an old glibc. */
function portableTarget(prefix, triple) {
  const manifest = join(prefix, "lib/lith", triple, "manifest.json");
  return existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).glibc ? triple : undefined;
}

/** What stage 2 and all after it are built with, beside the compiler that builds them: the runtime of this checkout. */
const ownRuntime = (prefix, triple) => ({ home: prefix, lib: checkerArchive(prefix), target: portableTarget(prefix, triple) });

/**
 * Builds the compiler twice. Macros are programs for the runtime of this checkout, and lith runs them on its own: a stage 1 with another ABI runs
 * only those that it is made with.
 */
function buildThroughStage1(first, { prefix, triple }, out, release, install, cached) {
  const dir = mkdtempSync(join(prefix, "bin/.stage1-")), exe = join(dir, "lith" + EXE);
  try {
    return buildSelf({ ...first, ownMacros: true }, exe, release, undefined, cached) && buildSelf({ exe, ...ownRuntime(prefix, triple) }, out, release, install, cached);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const stagePath = (prefix, n) => n === 1 ? join(prefix, "bin/lith" + EXE) : join(prefix, `stage${n}`, "lith" + EXE);

function stage(n) {
  if (n !== 2 && n !== 3) {
    console.error("stage <2|3>: the one before stage 2 is bin/lith, made by build");
    process.exit(2);
  }
  const { prefix, triple } = assemblePrefix();
  const exe = stagePath(prefix, n - 1), out = stagePath(prefix, n);
  requireStage(prefix, n - 1);
  if (!buildSelf({ exe, ...ownRuntime(prefix, triple) }, out, opts.release) || n === 2) return;
  compareStages(exe, out, "stage 2 and stage 3 have the same bytes");
}

function requireStage(prefix, n) {
  const exe = stagePath(prefix, n);
  if (!existsSync(exe)) {
    console.error(`NOT RUN: no stage ${n} (${exe})`);
    process.exit(2);
  }
  requireFresh(prefix);
}

function compareStages(a, b, what) {
  const same = readFileSync(a).equals(readFileSync(b));
  console.log(`${same ? "PASS" : "FAIL"}  ${what}`);
  if (!same) process.exitCode = 1;
}

/** The previous generation of the next change of the ABI is a compiler like this one, and nothing else builds with it what `build` then needs. */
function nextAbi() {
  const { prefix, triple } = assemblePrefix(), exe = stagePath(prefix, 3), out = join(prefix, "next-abi", "lith" + EXE);
  requireStage(prefix, 3);
  if (buildThroughStage1({ exe, ...ownRuntime(prefix, triple) }, { prefix, triple }, out, opts.release)) compareStages(exe, out, "a compiler with its macros built in makes the bytes of stage 3");
}

/**
 * The relocatable-prefix test: the assembled prefix copied with `cp -RL` to a temporary directory outside the
 * checkout runs `lith --help` and `lith build hello.ts && ./hello` there with LITH_HOME unset (the prefix is found from the
 * executable), and the program prints what Node prints.
 */
function relocatable() {
  const { prefix } = assemblePrefix();
  const binLith = join(prefix, "bin", "lith" + EXE);
  if (!existsSync(binLith)) {
    console.error(`NOT RUN: no native lith ${binLith} (run node tools/lith-native.mjs build first)`);
    process.exit(2);
  }
  requireFresh(prefix);
  const dir = mkdtempSync(join(tmpdir(), "lith-reloc-"));
  try {
    const copy = join(dir, "prefix");
    if (WIN) {
      cpSync(prefix, copy, { recursive: true, dereference: true });
    } else {
      const cp = spawnSync("cp", ["-RL", prefix, copy], { stdio: "inherit" });
      if (cp.status !== 0) {
        console.error("FAIL  cp -RL of the prefix failed");
        process.exit(1);
      }
    }
    const env = { ...process.env, LITH_CACHE_DIR: join(dir, "cache") };
    delete env.LITH_HOME;
    // the literal-class members (an object literal with a getter or a `this` method) capture a binding of the
    // function around the literal: t6 hashes each capture's lexical coordinate by walking the owners outwards, and that walk
    // ran off the module (`owners[-1]`) in the compiled compiler — a TypeError only the native lith raised (Lapis traces)
    const src = 'const xs = [1, 2, 3].map((x) => x * 2);\n'
      + 'function counter(start: number) {\n  let n = start;\n'
      + '  return { step: 2, get value(): number { return n; }, bump(): number[] { return [1, 2].map((k) => (n += k * this.step)); } };\n}\n'
      + 'const c = counter(1);\n'
      + 'console.log("hello", xs.join(","), new Map([["k", xs.length]]).get("k"), c.bump().join(","), c.value);\n';
    writeFileSync(join(dir, "hello.ts"), src);
    const lith = join(copy, "bin", "lith" + EXE);
    const help = timed(lith, ["--help"], { cwd: dir, env });
    const build = timed(lith, ["build", "hello.ts", "-o", "hello" + EXE, "--jobs", "1"], { cwd: dir, env });
    const run = build.code === 0 ? timed(join(dir, "hello" + EXE), [], { cwd: dir }) : undefined;
    const node = timed(process.execPath, [join(dir, "hello.ts")], { cwd: dir });
    // A project with a macro builds its MacroWorker program from the copy's own compiler sources
    const pkg = join(dir, "app/node_modules/macro-pkg");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "macro-pkg", type: "module", exports: "./api.ts" }));
    writeFileSync(join(pkg, "api.ts"), 'export { tag } from "./macro.js" with { type: "macro" };\n');
    writeFileSync(join(pkg, "macro.ts"), 'import { defineMacro, TK_CALL } from "@typelith/compiler/macro-sdk";\n'
      + 'export const tag = defineMacro<(x: number) => number>(({ reader, editor, site }) => editor.replaceNode(site, editor.moveNode(reader.readCallArgs(reader.at(site, TK_CALL))[0]!)));\n');
    writeFileSync(join(dir, "app/package.json"), JSON.stringify({ name: "app", type: "module", dependencies: { "macro-pkg": "*" } }));
    writeFileSync(join(dir, "app/main.ts"), 'import { tag } from "macro-pkg";\n' + src.replace("counter(1)", "counter(tag(1))"));
    const macro = timed(lith, ["build", "main.ts", "-o", "main" + EXE, "--jobs", "1"], { cwd: join(dir, "app"), env });
    const macroRun = macro.code === 0 ? timed(join(dir, "app", "main" + EXE), [], { cwd: dir }) : undefined;
    const ok = help.code === 0 && build.code === 0 && run !== undefined && run.code === 0 && run.stdout === node.stdout
      && macroRun !== undefined && macroRun.code === 0 && macroRun.stdout === node.stdout;
    console.log(ok ? `PASS  the cp -RL prefix (${dir}) is outside the checkout: --help, build hello.ts (${Math.round(build.ms / 1000)} s) and a project with a macro (${Math.round(macro.ms / 1000)} s) work, with output equal to Node's`
      : `FAIL  cp -RL prefix: --help ${help.code}, build ${build.code} (${build.stderr.trim().split("\n").slice(-2).join(" | ")}), run ${run?.code}, output ${JSON.stringify(run?.stdout)} expected ${JSON.stringify(node.stdout)}; `
        + `macro build ${macro.code} (${macro.stderr.trim().split("\n").slice(-2).join(" | ")}), run ${macroRun?.code}, output ${JSON.stringify(macroRun?.stdout)}`);
    process.exit(ok ? 0 : 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Runs the steps one after the other, each as a process of this tool, until one fails; prints a line for each. Returns its exit code. */
function steps(list, env) {
  const rows = [];
  for (const args of list) {
    const t0 = performance.now();
    const r = spawnSync(process.execPath, ["--no-warnings", fileURLToPath(import.meta.url), ...args], { cwd: LITH, env, stdio: "inherit" });
    rows.push({ args, code: r.status ?? 1, s: Math.round((performance.now() - t0) / 1000) });
    if (r.status !== 0) break;
  }
  for (const r of rows) console.log(`${r.code === 0 ? "PASS" : r.code === 2 ? "NOT RUN" : "FAIL"}  bootstrap ${r.args.join(" ")}  ${r.s} s`);
  for (const args of list.slice(rows.length)) console.log(`NOT RUN  bootstrap ${args.join(" ")}`);
  return rows.at(-1).code;
}

/** The gate `bootstrap`. The stages share a new cache; what LITH_BOOTSTRAP names stays where it was unpacked. */
function gate() {
  const cache = mkdtempSync(join(tmpdir(), "lith-bootstrap-cache-"));
  try {
    process.exitCode = steps([["build", "--fresh"], ["stage", "2"], ["stage", "3"], ["next-abi"], ["relocatable"]], { ...process.env, LITH_CACHE_DIR: cache });
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
}

/** Everything of this platform for a registry or an offline installation. The compiler in it is stage 2, and stage 3 has its bytes. */
async function release() {
  const { releaseCommit, releaseToolchain } = await import("./build/release-toolchain.mjs");
  const dir = process.argv[3];
  if (!dir || dir.startsWith("--") || !opts.version || !opts.llvm) {
    console.error("release <directory> --version <v> --llvm <directory with the LLVM of llvm.json>");
    process.exit(2);
  }
  if (process.platform === "linux") opts.target = rustTriple(process.platform, process.arch);
  releaseCommit(LITH); // what refuses a release at the end refuses it now
  // A stage for the old glibc runs with the loader of the system, and the libLLVM of the build shell may need a newer one than that has
  process.env.LITH_LLVM = join(resolve(opts.llvm), "bin");
  const prefix = await installShards(opts.version);
  const code = steps([["build", "--release", "--fresh"], ["stage", "2", "--release"], ["stage", "3", "--release"]], process.env);
  if (code !== 0) { process.exitCode = code; return; }
  // The compile cache of the toolchain has macros of the npm packages, which are packed with what they build
  const outputs = spawnSync(process.execPath, [join(LITH, "tools/build/package-outputs.mjs")], { cwd: LITH, stdio: "inherit" });
  if (outputs.status !== 0) { process.exitCode = 1; return; }
  const { builtBy } = await previousOrExit(prefix);
  await releaseToolchain({ root: LITH, prefix, compiler: stagePath(prefix, 2), version: opts.version, builtBy, llvm: resolve(opts.llvm), dir: resolve(dir) });
}

async function installShards(version = "dev") {
  const { produce } = await import("./build/liblith-cas.mjs");
  const { prefix, triple: host, clang } = assemblePrefix();
  const triple = opts.target ?? host;
  const linux = opts.target && linuxArchive(triple, prefix);
  // Prepare the shared schema before compiling on a clean checkout.
  const { generateStyleFields } = await import("./lapis/gen-style-fields.mjs");
  await generateStyleFields();
  process.chdir(LITH);
  const testProbes = command === "lapis-archive" && opts["test-probes"];
  if (linux) installAllocator(join(prefix, "lib/lith", triple), linux.clang, linux.cflags);
  produce(triple, prefix, version, {}, { lapis: true, testProbes, linux });
  if (!linux) installAllocator(join(prefix, "lib/lith", triple), clang);
  // The declarations of std, which a fresh checkout does not have
  await generate(["rt", "dts"]);
  // internal-system.d.ts is checked in and made of this archive: a stale one would stop the build far from its cause
  if (!opts.target) await generate(["internal-system"], true);
  return prefix;
}

async function previousOrExit(prefix) {
  try {
    return await previousGeneration(LITH, prefix);
  } catch (error) {
    if (!(error instanceof NoPrevious)) throw error;
    console.error(`NOT RUN: ${error.message}`);
    process.exit(2);
  }
}

switch (command) {
  case "prefix": {
    console.log(assemblePrefix().prefix);
    break;
  }
  case "archive":
  case "lapis-archive":
  case "db-archive": {
    console.log(await installShards());
    break;
  }
  case "build": {
    // Two builds of one checkout remove each other's files. Held until this process ends.
    mkdirSync(join(LITH, "out"), { recursive: true });
    holdLock(join(LITH, "out/native-lith.lock"));
    const { prefix, triple } = assemblePrefix();
    // The declarations of the runtime are not in a fresh checkout. They are no part of the stamp: the sources they are made from are.
    await generate(["rt", "dts"]);
    prepareChecker(); // what can fail for want of a network comes before what takes long
    // Shards of another branch are as good as none: the compiler would be linked with them, and so would every program it builds
    const shards = join(prefix, "lib/lith", basename(prefix));
    let previous;
    if (!existsSync(join(shards, "manifest.json")) || shardsProblem(shards, archiveSources(LITH), { lapis: true })) {
      previous = await previousOrExit(prefix);
      await installShards();
    }
    if (!opts.fresh && nativeIsCurrent(LITH, prefix, opts.release)) {
      console.log("native lith is current: " + join(prefix, "bin", "lith" + EXE));
      break;
    }
    const before = nativeBuildInputs(LITH, prefix, opts.release);
    previous ??= await previousOrExit(prefix);
    // With this a copy of the prefix is the previous generation of another build
    publishText(join(prefix, RELEASE_FILE), checkoutRelease(LITH));
    const out = stagePath(prefix, 1), cached = !opts.release && !opts.fresh, first = { ...previous, lib: stage1Archive(previous.runtime) };
    const install = stage => tmp => stampNativeBuild(LITH, prefix, before, stage, tmp);
    if (abiOf(previous.runtime) === abiOf(LITH)) {
      buildSelf(first, out, before.release, install(1), cached);
      break;
    }
    console.log("the previous generation has another ABI than this checkout: lith is built twice, the second time by the first");
    buildThroughStage1(first, { prefix, triple }, out, before.release, install(2), cached);
    break;
  }
  case "stage":
    stage(Number(process.argv[3]));
    break;
  case "next-abi":
    nextAbi();
    break;
  case "relocatable":
    relocatable();
    break;
  case "gate":
    gate();
    break;
  case "release":
    await release();
    break;
  default:
    console.error("usage: node tools/lith-native.mjs prefix | archive [--target T] | lapis-archive [--test-probes] [--target T] | db-archive | build [--release] | stage <2|3> | next-abi | relocatable | gate | release <directory> (see the file header)");
    process.exit(2);
}
