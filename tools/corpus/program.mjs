// One program of corpus-run: `lith build` (the native compiler, one process for each program) -> run with a timeout -> compareRun.
// Executables and intermediate files live in a temporary directory and are deleted right after the program. `nativeOptions` of
// the build are those of a user's `lith build <file>`, without line tables (--debug-info asks for them).
// tier0 cache (cfg.cacheDir): shared by all programs, std is compiled once per run (not at all when unchanged across runs). Each
// result carries the hits this build reported (cache); a VERIFY mismatch is cache-mismatch.
// cfg.bench (corpus-run --bench): compiles the bench source of tools/corpus/bench.mjs (original program + repeat loop, written to
// the temp dir) and runs it runs times, comparing each with .expected; ms.runs are the run times, ms.run the median.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { exec } from "../lib/exec.mjs";
import { buildFailure, buildStats, lithBuild } from "./lith.mjs";
import { BENCH_PROGRAMS, benchSource, median } from "./bench.mjs";
import { compareRun } from "./compare.mjs";
import { frames } from "./shard-bundler.mjs";

const MAX_OUTPUT = 64 << 20;
const firstLine = (s) => String(s).split("\n")[0].slice(0, 400);

/** `lith build c.file` into `dir`: { exe, ms, objBytes, release, cache } or { fail, ms, cache }. `onRetry` hears of a SIGBUS. */
async function build(cfg, c, dir, onRetry) {
  const exe = join(dir, "prog");
  const args = [c.file, "-o", exe, "--jobs", "1", ...(cfg.cacheDir === undefined ? ["--no-cache"] : ["--cache-dir", cfg.cacheDir]),
    ...(cfg.debugInfo ? ["--debug-info"] : ["--no-line-tables"])];
  if (cfg.release !== undefined) {
    args.push("--release");
    if (cfg.release.optBisectLimit >= 0) args.push("--opt-bisect-limit", String(cfg.release.optBisectLimit));
    if (cfg.release.disabled.length > 0) args.push("--disable-pass", cfg.release.disabled.join(","));
  }
  const r = await lithBuild(cfg.lith, args, { env: cfg.env });
  if (r.retried) onRetry?.();
  const { times, cache, objBytes, release } = buildStats(r.stderr);
  const ms = { fe: (times.macros ?? 0) + (times.frontend ?? 0), backend: (times.emit ?? 0) + (times.backend ?? 0) + (times.link ?? 0) };
  const failure = buildFailure(r);
  if (failure !== undefined) return { fail: failure, ms, cache };
  if (c.ffiLibrary) {
    const mode = process.platform === "darwin" ? "-dynamiclib" : "-shared";
    const cc = await exec(cfg.clang, [mode, "-fPIC", "-O2", c.ffiLibrary, "-o", join(dir, "fixture.so")]);
    if (cc.status !== 0) return { fail: { category: "link", detail: firstLine(cc.stderr), full: cc.stderr }, ms, cache };
  }
  return { exe, ms, objBytes, release, cache };
}

function runExe(cfg, c, exe, scratch) {
  let cwd = c.ffiLibrary ? scratch : cfg.repoRoot;
  if (c.io) {
    cwd = join(scratch, "io");
    mkdirSync(join(cwd, "out/tmp", c.ioDir), { recursive: true });
  }
  const env = { ...process.env, LC_ALL: "C.UTF-8", TZ: c.directives.tz ?? "UTC", LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" };
  return new Promise((resolve) => {
    const t0 = performance.now();
    // @max-vm-mb: on Linux sh's ulimit -v sets RLIMIT_AS and then execs the program (over-limit allocations fail, the program exits non-zero or is killed, classified crash /
    // wrong-exit); if it cannot be set it exits 125, also not a pass. Not enforced on other platforms (macOS has no RLIMIT_AS), as the corpus-run report states.
    const capped = c.directives.maxVmMb !== null && process.platform === "linux";
    const child = capped
      ? spawn("/bin/sh", ["-c", 'ulimit -v "$1" || exit 125; exec "$2"', "sh", String(c.directives.maxVmMb * 1024), exe], { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
      : spawn(exe, [], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    const err = [];
    let outLen = 0;
    let errLen = 0;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, c.timeoutMs);
    child.stdout.on("data", (b) => { if (outLen < MAX_OUTPUT) { out.push(b); outLen += b.length; } });
    child.stderr.on("data", (b) => { if (errLen < MAX_OUTPUT) { err.push(b); errLen += b.length; } });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, signal: null, stdout: Buffer.alloc(0), stderr: String(e), timedOut: false, ms: 0 }); });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal: timedOut ? null : signal, timedOut, timeoutMs: c.timeoutMs, stdout: Buffer.concat(out), stderr: Buffer.concat(err).toString(), ms: performance.now() - t0 });
    });
  });
}

function runCategory(run, cmp) {
  if (run.timedOut) return "timeout";
  if (run.signal) return "crash";
  if (cmp.detail.startsWith("stdout differs")) return "wrong-output";
  return "wrong-exit";
}

/** Why no program of the shard ran: corpus-run prints it for every program that then passes alone. */
function shardFailure({ category, detail, diags = [] }) {
  const first = diags.slice(0, 3).map(d => `${d.code}${d.line === undefined ? "" : ` (line ${d.line})`} ${firstLine(d.message)}`);
  return [category, detail, ...first, diags.length > 3 ? `… ${diags.length - 3} more` : undefined].filter(Boolean).join(" | ");
}

async function oneShard(cfg, job, scratch, onRetry) {
  const entry = { name: job.name, file: job.file, ffiLibrary: undefined, io: false, directives: { tz: null, maxVmMb: null }, timeoutMs: job.timeoutMs };
  const be = await build(cfg, entry, scratch, onRetry);
  if (be.fail?.category === "cache-mismatch") return { cacheMismatch: { ...be.fail, cache: be.cache } };
  if (be.fail) return { shardFailed: true, detail: shardFailure(be.fail) };
  const run = await runExe(cfg, entry, be.exe, scratch);
  if (run.timedOut || run.signal || run.code !== 0) return { shardFailed: true, detail: `exit ${run.signal ?? run.code}` };
  let decoded;
  try {
    decoded = frames(run.stdout, job.marker, job.cases.length);
  } catch (e) {
    return { shardFailed: true, detail: firstLine(e.message) };
  }
  const items = job.cases.map((c, idx) => {
    const f = decoded[idx];
    if (f.status !== "OK") return { fallback: true };
    const cmp = compareRun(c, readFileSync(c.expectedFile), { code: 0, stdout: f.stdout, stderr: "" });
    if (!cmp.pass) return { fallback: true };
    return {
      category: "pass",
      detail: `${cmp.detail} (bundled ${job.name})`,
      // The times and sizes of the first program are those of the whole shard
      shard: idx === 0 ? job.name : undefined,
      bundled: true,
      ...(idx === 0 ? { ms: { ...be.ms, run: Math.round(run.ms) }, objBytes: be.objBytes, release: be.release, cache: be.cache } : { ms: { fe: 0, backend: 0, run: 0 }, objBytes: 0 }),
    };
  });
  return { shardOk: true, items };
}

async function oneProgram(cfg, c, scratch, onRetry) {
  let src = c;
  if (cfg.bench !== undefined) {
    const file = join(scratch, "bench-src", basename(c.file));
    mkdirSync(join(scratch, "bench-src"), { recursive: true });
    writeFileSync(file, benchSource(readFileSync(c.file, "utf8"), BENCH_PROGRAMS.get(c.name), cfg.bench.scale));
    src = { ...c, file };
  }
  const be = await build(cfg, src, scratch, onRetry);
  const { ms, cache } = be;
  if (be.fail) return { ...be.fail, ms, cache };
  const expected = readFileSync(c.expectedFile);
  let run = await runExe(cfg, c, be.exe, scratch);
  let cmp = compareRun(c, expected, run);
  if (cfg.bench !== undefined) {
    ms.runs = [Math.round(run.ms)];
    while (cmp.pass && ms.runs.length < cfg.bench.runs) {
      run = await runExe(cfg, c, be.exe, scratch);
      cmp = compareRun(c, expected, run);
      ms.runs.push(Math.round(run.ms));
    }
    ms.run = median(ms.runs);
  } else {
    ms.run = Math.round(run.ms);
  }
  const runInfo = {
    code: run.code, signal: run.signal, timedOut: run.timedOut,
    uncaught: /^Uncaught .*$/m.exec(run.stderr)?.[0] ?? null,
    stdoutHead: run.stdout.toString("utf8", 0, Math.min(run.stdout.length, 2000)),
    stderrHead: run.stderr.slice(0, 2000),
  };
  const info = { objBytes: be.objBytes, release: be.release, cache };
  if (cmp.pass) return { category: "pass", detail: cmp.detail, run: runInfo, ms, ...info };
  return { category: runCategory(run, cmp), detail: cmp.detail, run: runInfo, ms, ...info };
}

/** A case or a shard of corpus-run. cfg: { lith, env, clang, tmpRoot, keep, cacheDir, release, bench, debugInfo, repoRoot }. */
export async function runJob(cfg, job, onRetry) {
  const scratch = realpathSync(mkdtempSync(join(cfg.tmpRoot, job.shard ? "s-" : "p-")));
  try {
    return await (job.shard ? oneShard : oneProgram)(cfg, job, scratch, onRetry);
  } catch (e) {
    return { category: "tool-error", detail: firstLine(e.message), full: String(e.stack ?? e).slice(0, 4000) };
  } finally {
    if (!cfg.keep) rmSync(scratch, { recursive: true, force: true });
  }
}

/** `fn` over `items`, `jobs` at a time; the results in the order of the items. */
export async function pooled(items, jobs, fn) {
  const results = new Array(items.length);
  let next = 0, finished = 0;
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
      if (++finished % 50 === 0) process.stderr.write(`${finished}/${items.length}\n`);
    }
  }));
  return results;
}
