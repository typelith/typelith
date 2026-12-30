#!/usr/bin/env node
// Run time benchmarks: the awfy bench sources (tools/corpus/bench.mjs) and the hot-loop programs of tests/bench/*.ts, each compiled as dev and --release
// (lith CLI, the same path as a user build), each executable run N times and compared with the time of Node running the same .ts (strip-only); the output must be
// byte-identical to Node's, otherwise it counts as wrong, exit code 1 (no time given).
//
//   node tools/bench.mjs [--filter <substring>] [--modes dev,release,node] [--runs N] [--scale X] [--jobs N] [--out <dir>]
//                        [--pin <cpu>] [--release-args "<CLI options>"] [--json <file>]
//   node tools/bench.mjs --ratchet [--prebuilt <dir of release executables>] [--baseline <file, default tools/bench/ratchet-baseline.json>] [--threshold <percent>]
//                        [--update] [--runs N] [--pin <cpu>] [--filter <substring>] [--jobs N] [--out <dir>]
//                        [--release-args "<CLI options>"] [--json <file>]
//
//   --runs     runs per mode, the median is taken (default 3); --scale: multiplier of the awfy repeat counts (default 1, tools/corpus/bench.mjs)
//   --jobs     parallel builds (default 4; runs are always serial); --pin: on Linux bind runs to this core with taskset (builds are not bound)
//   --release-args  extra CLI options for release builds (example: --disable-pass m3-licm-bce)
//   --ratchet  hardware instruction count ratchet over 13 items (perf stat -e instructions:u, median of 5 by default, NOT-RUN when missing or restricted; red above +5%)
// Times are whole-process wall milliseconds (including startup and std initialization). The tool needs what corpus-run needs (tools/corpus/toolchain.mjs); missing it exits 2 (not run).
// Exit codes: 0 all outputs match and are within bounds; 1 wrong / build failure / run failure / ratchet regression; 2 not run or bad arguments (including no ratchet baseline / missing current target key).

import { admit } from "./lib/joblock.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BENCH_PROGRAMS, benchSource } from "./corpus/bench.mjs";
import { nativeLith } from "./lib/native-lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_RATCHET_BASELINE = join(LITH, "tools/bench/ratchet-baseline.json");

import { exec } from "./lib/exec.mjs";
import { median, summarizeStats } from "./lib/stats.mjs";
import { watchFixtureSource, WATCH_FUNCTION_COUNT } from "./lib/watch.mjs";
import { shards } from "./gates/suites/archives.mjs";
import { end } from "./lib/end.mjs";
import { loadRatchetBaseline, parseInstructions, ratchetResult, tightenRatchet } from "./lib/ratchet.mjs";

export { summarizeStats, watchFixtureSource, WATCH_FUNCTION_COUNT, loadRatchetBaseline, ratchetResult, tightenRatchet };

function optFrom(argv, name, dflt) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : dflt;
}

// A benchmark that never ends would hold the exclusive cores of the machine for good
const HANG = { timeout: 10 * 60_000, killSignal: "SIGKILL" };

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await main();
}

async function main() {
const argv = process.argv.slice(2);
const opt = (name, dflt) => optFrom(argv, name, dflt);
if (argv.includes("--watch")) {
  console.error("bench: NOT RUN (the --watch hot reload latency benchmark was removed)");
  process.exit(2);
}
const ratchet = argv.includes("--ratchet");
const filter = opt("--filter", "");
const modes = opt("--modes", "dev,release,node").split(",").filter(Boolean);
const runs = Number(opt("--runs", ratchet ? "5" : "3"));
const scale = Number(opt("--scale", "1"));
let jobs = Number(opt("--jobs", "4"));
const pin = opt("--pin", undefined);
const releaseArgs = (opt("--release-args", "") ?? "").split(/\s+/).filter(Boolean);
const jsonOut = opt("--json", undefined);
const outDir = resolve(opt("--out", join(LITH, "out", ratchet ? "bench-ratchet" : "bench")));
if (!ratchet) {
  for (const m of modes) {
    if (!["dev", "release", "node"].includes(m)) {
      console.error(`bench: unknown mode ${m} (dev, release, node)`);
      process.exit(2);
    }
  }
}
if (!Number.isSafeInteger(runs) || runs < 1 || !(scale > 0) || !Number.isSafeInteger(jobs) || jobs < 1) {
  console.error("bench: --runs / --jobs must be positive integers, --scale positive");
  process.exit(2);
}
// The compiler is found, and built if it is of other sources, before the quiet window is taken (the ratchet: runRatchet).
let lith;
if (!ratchet && modes.some((m) => m !== "node")) {
  try {
    lith = nativeLith();
  } catch (e) {
    console.error(`bench: NOT RUN (${e.message})`);
    process.exit(2);
  }
}
if (!ratchet) jobs = admit({ workers: jobs, quiet: true }).workers;

if (ratchet) await end(await runRatchet());

// programs: name → source file (awfy bench sources are written into <out>/src)
const srcDir = join(outDir, "src");
mkdirSync(srcDir, { recursive: true });
const programs = [];
for (const [name, spec] of BENCH_PROGRAMS) {
  const file = join(srcDir, `${basename(name)}.ts`);
  writeFileSync(file, benchSource(readFileSync(join(LITH, "tests/trace", `${name}.ts`), "utf8"), spec, scale));
  programs.push({ name, file });
}
const benchDir = join(LITH, "tests/bench");
for (const f of readdirSync(benchDir).filter((f) => f.endsWith(".ts")).sort()) {
  programs.push({ name: `bench/${f.slice(0, -3)}`, file: join(benchDir, f) });
}
const selected = programs.filter((p) => p.name.includes(filter));
if (!selected.length) throw Error(`no benchmarks matched --filter ${JSON.stringify(filter)}`);

function exeOf(p, mode) {
  return join(outDir, "bin", mode, p.name.replace("/", "-"));
}
async function build(p, mode) {
  const args = ["build", p.file, "-o", exeOf(p, mode), ...(mode === "release" ? ["--release", ...releaseArgs] : [])];
  const r = await exec(lith, args);
  if (r.status === 0) return undefined;
  return (r.stdout + r.stderr).trim().split("\n").slice(-3).join(" | ") || r.signal || "build failed";
}

const t0 = Date.now();
const builds = selected.flatMap((p) => modes.filter((m) => m !== "node").map((m) => ({ p, m })));
mkdirSync(join(outDir, "bin", "dev"), { recursive: true });
mkdirSync(join(outDir, "bin", "release"), { recursive: true });
const buildErrors = new Map();
let next = 0;
await Promise.all(Array.from({ length: Math.min(jobs, builds.length) }, async () => {
  while (next < builds.length) {
    const { p, m } = builds[next++];
    const e = await build(p, m);
    if (e !== undefined) buildErrors.set(`${p.name}@${m}`, e);
  }
}));
const buildSec = (Date.now() - t0) / 1000;

function timeRun(cmd, args) {
  const full = pin !== undefined && process.platform === "linux" ? ["taskset", ["-c", pin, cmd, ...args]] : [cmd, args];
  const start = process.hrtime.bigint();
  const r = spawnSync(full[0], full[1], { encoding: "utf8", maxBuffer: 64 << 20, ...HANG });
  const ms = Number(process.hrtime.bigint() - start) / 1e6;
  return { ms, status: r.status, signal: r.signal, stdout: r.stdout ?? "" };
}

const results = [];
let bad = false;
for (const p of selected) {
  // expected output: Node running the same source (needed as the reference even when node is not in --modes, just not timed)
  const ref = timeRun(process.execPath, ["--no-warnings", p.file]);
  const row = { name: p.name, ms: {}, status: {} };
  if (ref.status !== 0) {
    row.status.node = `node-failed(${ref.status ?? ref.signal})`;
    bad = true;
    results.push(row);
    continue;
  }
  for (const m of modes) {
    const key = `${p.name}@${m}`;
    if (buildErrors.has(key)) {
      row.status[m] = `build-failed: ${buildErrors.get(key)}`;
      bad = true;
      continue;
    }
    const times = [];
    for (let i = 0; i < runs; i++) {
      const r = m === "node" ? timeRun(process.execPath, ["--no-warnings", p.file]) : timeRun(exeOf(p, m), []);
      if (r.status !== 0) {
        row.status[m] = `exit-${r.status ?? r.signal}`;
        break;
      }
      if (r.stdout !== ref.stdout) {
        row.status[m] = "wrong";
        break;
      }
      times.push(r.ms);
    }
    if (row.status[m] !== undefined) bad = true;
    else row.ms[m] = { median: median(times), runs: times };
  }
  results.push(row);
}

// table: median per mode (ms) and ratio to Node, last row the geometric mean
const fmt = (x) => (x === undefined ? "—" : x >= 100 ? x.toFixed(0) : x.toFixed(1));
const ratioModes = modes.filter((m) => m !== "node");
const header = ["program", ...modes.map((m) => `${m} ms`), ...(modes.includes("node") ? ratioModes.map((m) => `${m}/node`) : [])];
const lines = [`bench ${new Date().toISOString()}  ${process.platform}-${process.arch}  runs=${runs} scale=${scale}${pin ? ` pin=${pin}` : ""}${releaseArgs.length ? `  release-args=${releaseArgs.join(" ")}` : ""}  build ${buildSec.toFixed(0)} s`];
lines.push(`| ${header.join(" | ")} |`, `|${header.map((_, i) => (i === 0 ? "---" : "---:")).join("|")}|`);
const logs = new Map(ratioModes.map((m) => [m, []]));
for (const r of results) {
  const cells = [r.name, ...modes.map((m) => r.status[m] ?? fmt(r.ms[m]?.median))];
  if (modes.includes("node")) {
    for (const m of ratioModes) {
      const a = r.ms[m]?.median;
      const n = r.ms.node?.median;
      if (a !== undefined && n !== undefined) logs.get(m).push(Math.log(a / n));
      cells.push(a !== undefined && n !== undefined ? `${(a / n).toFixed(2)}×` : "—");
    }
  }
  lines.push(`| ${cells.join(" | ")} |`);
}
if (modes.includes("node") && ratioModes.length > 0) {
  const geo = (xs) => (xs.length === 0 ? "—" : `${Math.exp(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2)}×`);
  lines.push(`| geomean | ${modes.map(() => "").join(" | ")} | ${ratioModes.map((m) => geo(logs.get(m))).join(" | ")} |`);
}
console.log(lines.join("\n"));
writeFileSync(join(outDir, "summary.md"), lines.join("\n") + "\n");
if (jsonOut !== undefined) writeFileSync(resolve(jsonOut), JSON.stringify({ runs, scale, pin, releaseArgs, results }, null, 1));
await end(bad ? 1 : 0);

// Only hardware retired user instructions are comparable to the PMU baseline.
async function runRatchet() {
  const sources = new Map([
    ...["derived-fields", "shape16-read", "reduce-inline", "u8-hot", "int32-hot",
      "template", "dictionary", "closure-call", "richards", "deltablue"]
      .map(id => [id, "tools/bench/ratchet"]),
    ["string-build", "tests/bench"], ["havlak", "tests/trace/awfy"], ["json", "tests/trace/awfy"],
  ]);
  // Paired experiment. This probe takes the measured pre-change file
  // via --baseline until it is promoted to the shared ratchet.
  if (filter === "json-roundtrip" || filter === "array-fill") sources.set(filter, "tools/bench/ratchet");
  const baselinePath = opt("--baseline", DEFAULT_RATCHET_BASELINE);
  const update = argv.includes("--update");
  const prebuilt = opt("--prebuilt");
  const thresholdPct = Number(opt("--threshold", "5"));
  const backend = "perf";
  const targetKey = `${process.platform}-${process.arch}-${backend}`;
  const probes = [...sources.keys()].filter(id => id.includes(filter)).map(id => ({
    id, name: id, file: join(LITH, sources.get(id), id + ".ts"),
  }));
  function notRun(reason) {
    console.error("bench --ratchet NOT-RUN: " + reason);
    return 2;
  }
  if (!baselinePath || !probes.length || runs < 3 || runs % 2 === 0 || !Number.isFinite(thresholdPct) || thresholdPct < 0 ||
      argv.includes("--write-baseline") || !["auto", "perf"].includes(opt("--backend", "perf")) ||
      (argv.includes("--prebuilt") && (!prebuilt || releaseArgs.length)) ||
      (update && (filter || releaseArgs.length || argv.includes("--threshold")))) {
    return notRun("needs matching probes, an odd number of samples (>=3), perf and a non-negative threshold; --update accepts only the complete standard release set");
  }

  const tool = (name) => name.includes("/") ? resolve(name)
    : (process.env.PATH ?? "").split(delimiter).map(d => join(d, name)).find(p => existsSync(p)) ?? name;
  const perf = tool("perf"), setarch = tool("setarch"), taskset = tool("taskset");
  let cpu;
  function count(exe) {
    // The collector scans the stack conservatively, so the same program runs a different number of full collections (havlak:
    // 8 to 13, 1-2% of its instructions) when its addresses change: no randomization, and one environment and program path,
    // whose bytes lie at the top of the stack.
    const cmd = [setarch, "-R", perf, "stat", "--log-fd", "3", "-e", "instructions:u", "-x", ",", "--", "./" + basename(exe)];
    if (cpu) cmd.unshift(taskset, "-c", cpu);
    const start = process.hrtime.bigint();
    const r = spawnSync(cmd[0], cmd.slice(1), {
      cwd: dirname(exe), env: { LC_ALL: "C" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe", "pipe"], ...HANG,
    });
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    const stat = r.output?.[3] ?? "";
    const instructions = parseInstructions(stat);
    if (r.status !== 0 || instructions === undefined) {
      return { error: r.error?.message ?? (r.stderr || stat || r.signal || "exit " + r.status).trim() };
    }
    return { instructions, ms, stdout: r.stdout };
  }
  const fixed = spawnSync(setarch, ["-R", tool("true")], { encoding: "utf8" });
  if (fixed.status !== 0) return notRun("setarch -R is unavailable, cannot disable address randomization: " + (fixed.error?.message ?? fixed.stderr.trim()));
  const check = count(tool("true"));
  if (check.error !== undefined) return notRun("perf stat -e instructions:u: " + check.error);

  const initial = update && !existsSync(baselinePath);
  const loaded = initial ? { map: {}, raw: { targets: {} } }
    : loadRatchetBaseline(baselinePath, targetKey, probes.map(p => p.id));
  if (loaded.error) return notRun(loaded.error);
  const baselineMap = loaded.map;
  if (!prebuilt) {
    try {
      const failed = shards();
      if (failed) return notRun(failed.why);
      lith = nativeLith();
    } catch (e) {
      return notRun(e.message);
    }
  }
  // The quiet window only now, once nothing can make this run NOT-RUN: a quiet request waits at the head of the machine
  // FIFO until the box drains and holds every later request behind it, so a ratchet that ends NOT-RUN (no perf, no
  // baseline, no tools) must never have entered the queue (it stalled every queued test job).
  jobs = admit({ workers: jobs, quiet: true }).workers;
  // Pin perf itself so taskset startup instructions are outside the measured interval (inside the lease's CPUs).
  const allowed = process.platform === "linux" && existsSync("/proc/self/status")
    ? /^Cpus_allowed_list:\s*(\d+)/m.exec(readFileSync("/proc/self/status", "utf8"))?.[1] : undefined;
  const canPin = allowed && spawnSync("taskset", ["-c", allowed, "true"]).status === 0;
  cpu = pin ?? (canPin ? allowed : undefined);
  mkdirSync(join(outDir, "bin", "release"), { recursive: true });
  const tBuild = Date.now();
  const bErrs = new Map();
  let idx = 0;
  if (!prebuilt) await Promise.all(Array.from({ length: Math.min(jobs, probes.length) }, async () => {
    while (idx < probes.length) {
      const p = probes[idx++];
      const e = await build(p, "release");
      if (e !== undefined) bErrs.set(p.id, e);
    }
  }));
  const bSec = (Date.now() - tBuild) / 1000;

  const rows = [];
  for (const p of probes) {
    const ref = spawnSync(process.execPath, ["--no-warnings", p.file], { encoding: "utf8" });
    if (ref.status !== 0) { rows.push({ id: p.id, status: "node-failed" }); continue; }
    if (bErrs.has(p.id)) { rows.push({ id: p.id, status: "build-failed: " + bErrs.get(p.id) }); continue; }
    const exe = prebuilt ? resolve(prebuilt, p.id) : exeOf(p, "release");
    const samples = [];
    const times = [];
    for (let i = 0; i < runs; i++) {
      const m = count(exe);
      if (m.error !== undefined || m.stdout !== ref.stdout) {
        rows.push({ id: p.id, status: m.error !== undefined ? "count-failed: " + m.error : "wrong" });
        break;
      }
      samples.push(m.instructions);
      times.push(m.ms);
    }
    if (samples.length !== runs) continue;
    rows.push({ id: p.id, samples, ms: median(times), ...ratchetResult(samples, baselineMap[p.id], thresholdPct) });
  }
  const failed = rows.some(r => r.status !== "OK" && r.status !== "INIT");

  const outLines = [
    `bench --ratchet ${new Date().toISOString()}  ${process.platform}-${process.arch}  backend=${backend} cpu=${cpu || "unpinned"} runs=${runs}  threshold=+${thresholdPct}%${releaseArgs.length ? `  release-args=${releaseArgs.join(" ")}` : ""}  build ${bSec.toFixed(1)} s`,
    "| probe | instructions | baseline | delta | ms | status |",
    "|---|---:|---:|---:|---:|---|",
    ...rows.map((r) => `| ${r.id} | ${r.instructions?.toLocaleString("en-US") ?? "—"} | ${r.baseline?.toLocaleString("en-US") ?? "—"} | ${r.deltaPct === undefined ? "—" : `${r.deltaPct >= 0 ? "+" : ""}${r.deltaPct.toFixed(2)}%`} | ${r.ms === undefined ? "—" : r.ms.toFixed(0)} | ${r.status} |`),
  ];
  console.log(outLines.join("\n"));
  writeFileSync(join(outDir, "ratchet.md"), outLines.join("\n") + "\n");
  const payload = {
    platform: process.platform,
    arch: process.arch,
    backend,
    cpu,
    runs,
    thresholdPct,
    releaseArgs,
    probes: Object.fromEntries(rows.filter((r) => r.instructions !== undefined).map((r) => [r.id, r.instructions])),
    results: rows,
  };
  if (jsonOut !== undefined) writeFileSync(resolve(jsonOut), JSON.stringify(payload, null, 2) + "\n");
  if (update && !failed) {
    loaded.raw.targets[targetKey] = tightenRatchet(baselineMap, payload.probes);
    writeFileSync(baselinePath, JSON.stringify(loaded.raw, null, 2) + "\n");
  }
  return failed ? 1 : 0;
}
}
