#!/usr/bin/env node
// Runs the front end, over the checker of the native compiler, on the trace corpus (tests/trace) and writes a categorized
// failure log, a work list. `--compare-typs` is the gate step compare-typs.
//
//   node tools/corpus/check-corpus.mjs [--jobs N] [--filter <substring>] [--out <dir>] [--cache-dir <dir> | --no-cache] [--compare-typs]
//
// Each program is compiled in its own temporary project (tsconfig `files: [<program>]`, inheriting the suite tsconfig
// when configured — e.g. `lith.ffi` — or `@typelith/tsconfig` default libs, strict, moduleDetection force) through FrontendSession -> TIR of the native checker -> tv-verify-tir -> t3..t6 -> HIR, then the
// HIR is checked with verifyHirSeg. The session carries std like the dev chain (stdClosure): the front end
// calls std's lang items directly for runtime operations (spreads, dictionaries, typed-array indexing, …). Outcomes: ok, rejected (diagnostics; bucketed by code + construct), crash
// (an exception in the TS front end; bucketed by message). Without the native compiler it exits 2 and says NOT RUN.
// Programs run in --jobs worker processes (default LITH_MAX_JOBS, else 4; tools/corpus/pool.mjs + fe-worker.mjs, the same
// pool and front-end step as corpus-run), sharing a tier0 L1/L2 cache by default (defaultCacheDir(), override with
// --cache-dir <dir> or disable with --no-cache) so std is compiled once across all workers. a program that takes
// more than 180 s is reported as crash.

import { options } from "../lib/cli.mjs";
import { hasTypsCoverage } from "./typs.mjs";
import { diagBucket } from "./buckets.mjs";
import { admit } from "../lib/joblock.mjs";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { checkExpectReject, readExpectReject } from "./expect-reject.mjs";
import { discoverCases } from "./cases.mjs";
import { runPool } from "./pool.mjs";
import { nativeLith } from "../lib/native-lith.mjs";
import { defaultCacheDir, nodeCacheInputs } from "../../packages/host-node/src/cache-inputs.mjs";
import { cacheVersions } from "../../packages/compiler/src/driver/cache/keys.ts";
import { sessionOptionsFingerprint } from "../../packages/compiler/src/driver/cache/frontend-store.ts";
import { ENTRY_PROJECT_DESCRIBE } from "../../packages/compiler/src/driver/project/entry-project.ts";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TRACE = join(LITH, "tests", "trace");
const STD_ROOT = join(LITH, "packages", "std");
// hard limit per whole program (tools/corpus/fe-worker.mjs): when the JS part of the frontend hangs the pool kills the worker and records a crash.
const JOB_TIMEOUT_MS = 180000;

let args;
try {
  args = options(process.argv.slice(2), ["jobs", "cache-dir", "filter", "out"], ["no-cache", "compare-typs"]);
} catch (err) {
  if (!err.code?.startsWith("ERR_PARSE_ARGS_")) throw err;
  console.error("check-corpus:", err.message);
  process.exit(2);
}
let jobs = Number(args.jobs ?? process.env.LITH_MAX_JOBS ?? "4");
if (!Number.isSafeInteger(jobs) || jobs < 1) {
  console.error("check-corpus: --jobs needs a positive integer");
  process.exit(2);
}
jobs = admit({ workers: jobs }).workers;
if (args["cache-dir"] !== undefined) {
  const v = args["cache-dir"];
  if (!v || v.startsWith("--")) {
    console.error("check-corpus: --cache-dir needs a directory path");
    process.exit(2);
  }
}
const cacheDir = args["no-cache"] ? undefined : resolve(args["cache-dir"] ?? defaultCacheDir());
const compareTypsEnabled = args["compare-typs"];
const filter = args.filter ?? "";
const outDir = resolve(args.out ?? join(LITH, "out", "check-corpus"));

let binary;
try {
  binary = nativeLith({ checkerOnly: true });
} catch (e) {
  console.log(`NOT RUN: ${e.message}`);
  process.exit(2);
}
if (compareTypsEnabled && !existsSync(join(LITH, "formal", ".lake", "build", "bin", "lith-formal-gen"))) {
  console.log("NOT RUN: missing formal/.lake/build/bin/lith-formal-gen (run bash formal/check.sh first)");
  process.exit(2);
}

// Fresh checkouts need the generated lith:internal:runtime declarations before compiling std modules.
{
  const gen = spawnSync(process.execPath, [join(LITH, "tools", "gen.mjs"), "--only", "rt"], { stdio: "inherit" });
  if (gen.status !== 0) {
    console.log("NOT RUN: tools/gen.mjs --only rt failed");
    process.exit(2);
  }
}

const cases = discoverCases(TRACE).filter((c) => c.name.includes(filter)); // detour-ok: --filter CLI substring
if (!cases.length) throw Error(`no trace cases matched --filter ${JSON.stringify(filter)}`);

// each program is checked in a worker process of tools/corpus/pool.mjs (tools/corpus/fe-worker.mjs: the JS part of the frontend takes about 2/3 of each program's time,
// and the checker is synchronous in its caller); results are filed by index, independent of the number of workers.
const execArgv = ["--no-warnings", "--import", join(LITH, "packages/host-node/src/ts-loader.mjs")];
const versions = cacheDir === undefined ? undefined : cacheVersions(nodeCacheInputs({
  checker: binary,
  libllvm: undefined,
  stdRoot: STD_ROOT,
  options: sessionOptionsFingerprint({ stdClosure: true }, ENTRY_PROJECT_DESCRIBE),
}));
const t0 = Date.now();
const sigbusRetried = [];
// Identical raw TYPS and string table bytes have the same two pure subtype decisions.
const comparedSections = compareTypsEnabled ? mkdtempSync(join(tmpdir(), "lith-typs-")) : undefined;
const workerInit = { checker: binary, stdRoot: STD_ROOT, comparedSections, cacheDir, versions };
const runBatch = (offset, count, batchJobs) => runPool({
  worker: join(LITH, "tools/corpus/fe-worker.mjs"), execArgv, init: workerInit, jobs: batchJobs, count,
  task: (i) => {
    const c = cases[offset + i];
    return { job: { name: c.name, file: c.file, ffiLibrary: c.ffiLibrary } };
  },
  timeoutMs: JOB_TIMEOUT_MS,
  onRetry: (i) => sigbusRetried.push(cases[offset + i].name),
  onExit: (detail) => ({ outcome: "crash", error: `tool error: ${detail}` }),
  onTimeout: () => ({ outcome: "crash", error: `tool timeout: one program exceeded ${JOB_TIMEOUT_MS / 1000} s` }),
  onProgress: (finished) => {
    const done = offset + finished;
    if (done % 50 === 0) process.stderr.write(`${done}/${cases.length}\n`);
  },
});
let rawResults;
try {
  // With a shared tier0 cache, warm std once in a single worker before fanning out so cold caches compile std 1x, not Nx.
  if (cacheDir !== undefined && cases.length > 1 && jobs > 1) {
    const first = await runBatch(0, 1, 1);
    const rest = await runBatch(1, cases.length - 1, jobs);
    rawResults = [...first, ...rest];
  } else {
    rawResults = await runBatch(0, cases.length, jobs);
  }
} finally {
  if (comparedSections) rmSync(comparedSections, { recursive: true, force: true });
}
const results = rawResults.map((r, i) => ({ name: cases[i].name, ...r }));

const ok = results.filter((r) => r.outcome === "ok");
const rejected = results.filter((r) => r.outcome === "rejected");
const crashed = results.filter((r) => r.outcome === "crash");
const buckets = new Map(); // key -> { programs: Set, count }
const firstBucket = new Map(); // key -> programs whose *first* diagnostic is in it
for (const r of rejected) {
  const seen = new Set();
  r.diags.forEach((d, idx) => {
    const k = diagBucket(d);
    if (!buckets.has(k)) buckets.set(k, { programs: new Set(), count: 0 });
    const b = buckets.get(k);
    b.count++;
    if (!seen.has(k)) b.programs.add(r.name);
    seen.add(k);
    if (idx === 0) firstBucket.set(k, (firstBucket.get(k) ?? 0) + 1);
  });
}
const crashBuckets = new Map();
for (const r of crashed) {
  const k = r.error.replace(/#\d+/g, "#N").replace(/\b\d+\b/g, "N").slice(0, 200);
  if (!crashBuckets.has(k)) crashBuckets.set(k, []);
  crashBuckets.get(k).push(r.name);
}

const lines = [];
lines.push(`check corpus run ${new Date().toISOString()}  binary=${binary}  tier0=${cacheDir ?? "off"}`);
lines.push(`programs=${results.length} ok=${ok.length} rejected=${rejected.length} crash=${crashed.length} sigbus-retry=${sigbusRetried.length} (${((Date.now() - t0) / 1000).toFixed(1)} s, jobs=${jobs})`);
if (sigbusRetried.length > 0) lines.push(`sigbus-retry (rerun once): ${sigbusRetried.join(", ")}`);
lines.push("");
lines.push("== rejected: buckets by programs affected (programs | as-first-diagnostic | diagnostics | bucket | examples)");
for (const [k, b] of [...buckets].sort((a, b) => b[1].programs.size - a[1].programs.size || (a[0] < b[0] ? -1 : 1))) {
  lines.push(`${String(b.programs.size).padStart(4)} | ${String(firstBucket.get(k) ?? 0).padStart(4)} | ${String(b.count).padStart(5)} | ${k} | ${[...b.programs].slice(0, 3).join(", ")}`);
}
lines.push("");
lines.push("== crash: front-end exceptions by message (programs | message | examples)");
for (const [k, list] of [...crashBuckets].sort((a, b) => b[1].length - a[1].length)) {
  lines.push(`${String(list.length).padStart(4)} | ${k} | ${list.slice(0, 3).join(", ")}`);
}
lines.push("");
lines.push("== ok programs");
lines.push(ok.map((r) => r.name).join("\n"));

mkdirSync(outDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const logPath = join(outDir, `corpus-${stamp}.log`);
writeFileSync(logPath, lines.join("\n") + "\n");
writeFileSync(join(outDir, `corpus-${stamp}.json`), JSON.stringify(results, null, 1));
console.log(lines.slice(0, 2).join("\n"));
console.log(`log: ${logPath}`);

// expected-reject list (tests/expect-reject.txt): two-way check; with --filter only programs that ran are checked.
const expected = readExpectReject(join(LITH, "tests", "expect-reject.txt"));
const expect = checkExpectReject(
  expected,
  results.map((r) => ({ name: r.name, codes: r.outcome === "rejected" ? r.diags.map((d) => d.code) : [] })),
);
// Whatever the code: a program that nobody expects to be rejected is not checked
const names = new Set(expected.entries.map((e) => e.name));
for (const r of rejected) if (!names.has(r.name)) expect.violations.push(`${r.name}: rejected (${r.diags[0]?.code}: ${r.diags[0]?.message}) but not in the expected-reject list`);
for (const v of expect.violations) console.log(`FAIL  expect-reject  ${v}`);
console.log(expect.violations.length === 0
  ? `the expected-reject list matches (${expect.pending} entries await review)`
  : `the expected-reject list does not match: ${expect.violations.length} places`);
// --compare-typs: both directions must agree on every decoded pair (TypsCompare.lean).
let typsDisagreements = 0;
if (comparedSections) {
  const classes = new Map();
  let pairs = 0, total = 0, skipped = 0, exact = 0;
  const examples = [];
  for (const r of results) {
    if (!r.typs) continue;
    pairs += r.typs.pairs;
    total += r.typs.total;
    skipped += r.typs.skipped;
    exact += r.typs.exact;
    typsDisagreements += r.typs.disagreements;
    for (const [k, n] of Object.entries(r.typs.classes)) classes.set(k, (classes.get(k) ?? 0) + n);
    for (const e of r.typs.examples) if (examples.length < 40) examples.push(`${r.name}: ${e}`);
  }
  console.log(`compare-typs: ${total} rows, ${skipped} skipped, ${pairs} pairs (${exact} bidirectional, ${pairs - exact} forward only), ${typsDisagreements} disagreements`);
  if (!hasTypsCoverage(pairs, exact, filter !== "")) {
    console.error("FAIL compare-typs: insufficient comparison coverage");
    process.exitCode = 1;
  }
  for (const [k, n] of [...classes].sort((a, b) => b[1] - a[1])) console.log(`  ${n}\t${k}`);
  for (const e of examples) console.log(`  e.g. ${e}`);
}
if (expect.violations.length > 0 || crashed.length > 0 || typsDisagreements > 0) process.exitCode = 1;
