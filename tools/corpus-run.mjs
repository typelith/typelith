#!/usr/bin/env node
// Behavior gate: compiles every program of tests/trace into an executable with the dev chain of the compiler, runs it and compares with expected
// (judging as tools/corpus/compare.mjs); the pass list only grows.
//
//   node tools/corpus-run.mjs [--jobs N] [--filter <substring>] [--out <dir>] [--keep]   run and report (the list is not changed)
//     [--cache-dir <dir> | --no-cache]   tier0 cache root, default LITH_CACHE_DIR / lith-cache next to the main checkout;
//                                          all workers share it, std is compiled once. LITH_CACHE_VERIFY=1: hits are also recomputed and compared, mismatches recorded as cache-mismatch.
//   node tools/corpus-run.mjs --check [--listed]   every program of the list must pass (--listed: run only the listed programs)
//   node tools/corpus-run.mjs --update             run and add newly passing programs to the list; failing listed ones are still reported, not removed
//   node tools/corpus-run.mjs --remove <name> --reason "…"   remove one program from the list, the reason goes into the list's history
//   --release [--opt-bisect-limit K] [--disable-pass p1,p2]   the MIR stage uses the release pipeline (mir/pipeline/release-pipeline.ts);
//     with --check it is the release gate: every program of the dev list must pass in release too. Cannot be combined with --update (the list grows only from dev results).
//     The report defaults to out/corpus-run-release and also records each pass's applications / rewrites and the total .o bytes.
//   --debug-info / -g   as lith build, with DWARF v5 variable and line tables.
//   --bench [--bench-scale X] [--bench-runs N]   benchmark mode (tools/corpus/bench.mjs): runs only the programs in BENCH_PROGRAMS (then filtered by --filter),
//     appends a repeat loop to the source so a run takes seconds, builds each program once and runs it N times (default 5), comparing every output with .expected as usual; the report records the median run time.
//     Can be combined with --release; not with --check / --update. --jobs 1 is recommended (parallel runs compete for cores and times are not comparable).
//
// Exit codes: 0 pass; 1 failures (--check / --update: a listed program did not pass; in any mode: cache-mismatch); 2 not run (no native lith of this checkout).
// Report: <out>/summary.txt, <out>/results.json, <out>/programs/<name>.json (default out/corpus-run, gitignored).
// Each program is one process of the native compiler (tools/corpus/lith.mjs), --jobs at a time.

import { admit, capacity } from "./lib/joblock.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { BENCH_PROGRAMS, median } from "./corpus/bench.mjs";
import { bucketOf } from "./corpus/buckets.mjs";
import { discoverCases, selectCases } from "./corpus/cases.mjs";
import { addPasses, readPassList, removePass } from "./corpus/passlist.mjs";
import { checkExpectReject, evaluateCorpusLists, readExpectReject } from "./corpus/expect-reject.mjs";
import { bundle, isolationReason, shards } from "./corpus/shard-bundler.mjs";
import { pooled, runJob } from "./corpus/program.mjs";
import { locateLith } from "./corpus/lith.mjs";
import { defaultCacheDir } from "../packages/host-node/src/cache-inputs.mjs";
import { TIER_NAMES } from "../packages/compiler/src/driver/cache/store.ts";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TRACE = join(LITH, "tests", "trace");
const PASS_LIST = join(LITH, "tests", "pass-dev.txt");

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : d;
};

if (flag("--remove")) {
  const name = opt("--remove");
  const reason = opt("--reason");
  if (!name || !reason || !reason.trim()) {
    console.error('corpus-run: --remove <name> requires --reason "…"');
    process.exit(2);
  }
  removePass(PASS_LIST, name, reason);
  console.log(`removed ${name} from ${PASS_LIST} (reason recorded in history)`);
  process.exit(0);
}

const mode = flag("--check") ? "check" : flag("--update") ? "update" : "report";
const release = flag("--release")
  ? { optBisectLimit: Number(opt("--opt-bisect-limit", "-1")), disabled: (opt("--disable-pass", "") || "").split(",").filter((x) => x !== "") }
  : undefined;
if (release !== undefined && mode === "update") {
  console.error("corpus-run: --release cannot be combined with --update (the pass list grows only from dev results)");
  process.exit(2);
}
if (release !== undefined && !Number.isSafeInteger(release.optBisectLimit)) {
  console.error("corpus-run: --opt-bisect-limit needs an integer (-1 for no limit)");
  process.exit(2);
}
if (release === undefined && (flag("--opt-bisect-limit") || flag("--disable-pass"))) {
  console.error("corpus-run: --opt-bisect-limit / --disable-pass are only for --release");
  process.exit(2);
}
const bench = flag("--bench") ? { scale: Number(opt("--bench-scale", "1")), runs: Number(opt("--bench-runs", "5")) } : undefined;
const bundled = flag("--bundled");
if (bundled && (bench !== undefined || mode === "update")) {
  console.error("corpus-run: --bundled cannot be combined with --bench / --update");
  process.exit(2);
}
if (bench !== undefined && mode !== "report") {
  console.error("corpus-run: --bench cannot be combined with --check / --update (bench sources are not the corpus originals)");
  process.exit(2);
}
if (bench !== undefined && (!(bench.scale > 0) || !Number.isSafeInteger(bench.runs) || bench.runs < 1)) {
  console.error("corpus-run: --bench-scale needs a positive number, --bench-runs a positive integer");
  process.exit(2);
}
let jobs = Number(opt("--jobs", Math.min(16, Number(process.env.LITH_MAX_JOBS ?? capacity ?? 4))));
if (!Number.isSafeInteger(jobs) || jobs < 1) {
  console.error("corpus-run: --jobs needs a positive integer");
  process.exit(2);
}
jobs = admit({ workers: jobs, quiet: !!bench }).workers;
const filter = opt("--filter", "");
const onlyOpt = opt("--only", "");
const onlySet = onlyOpt ? new Set(onlyOpt.split(",").map((s) => s.trim()).filter(Boolean)) : undefined;
const outDir = resolve(opt("--out", join(LITH, "out", `${bench ? "bench" : "corpus-run"}${release ? "-release" : ""}`)));
const keep = flag("--keep");
const cacheDir = flag("--no-cache") ? undefined : resolve(opt("--cache-dir", defaultCacheDir()));
const cacheVerify = process.env.LITH_CACHE_VERIFY === "1";
if (mode === "check" && !existsSync(PASS_LIST)) {
  console.error(`corpus-run --check: no pass list ${PASS_LIST} (create it with --update first)`);
  process.exit(1);
}
const passList = readPassList(PASS_LIST);
const listed = new Set(passList.names);

// Before anything is made or started: a compiler or a runtime of other sources is built anew or ends the run.
const lith = locateLith();
if (lith.problem !== undefined) {
  console.log(`NOT RUN: corpus-run: ${lith.problem}`);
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

// The Intl data generator is the one the compiler takes: LITH_INTL_DATAGEN, else the one in its prefix. Without it, programs using Intl
// data are recorded as "not run" (they are not run linked with an empty package).
const datagenExe = process.env.LITH_INTL_DATAGEN || join(lith.home, "bin", process.platform === "win32" ? "lith-intl-datagen.exe" : "lith-intl-datagen");
const intlDatagen = existsSync(datagenExe) ? datagenExe : undefined;
if (intlDatagen === undefined) console.log(`Intl data generator unavailable: ${datagenExe} is missing; programs using Intl data are recorded as "not run"`);

const expectSpec = readExpectReject(join(LITH, "tests", "expect-reject.txt"));
const expectListed = new Set(expectSpec.entries.map((e) => e.name));
const knownRed = new Set(readPassList(join(LITH, "tests", "known-red.txt")).names.map((line) => line.split(/\s+/)[0])); // <program> <decision>
const all = discoverCases(TRACE);
const onlyListed = mode === "check" && flag("--listed");
const { selected, problem } = selectCases(all, { only: onlySet, filter, keep: (c) => (bench === undefined || BENCH_PROGRAMS.has(c.name)) &&
  (!onlyListed || listed.has(c.name) || (release === undefined && (expectListed.has(c.name) || knownRed.has(c.name)))) });
if (problem !== undefined) {
  console.log(`NOT RUN: ${problem}`);
  process.exit(2);
}

// B16: only dev appends source locations to compiler-generated errors.
// Keep exact byte comparisons and the original release and Node references.
if (release === undefined) {
  for (const c of selected) {
    const located = c.file.replace(/\.tsx?$/, ".located.dev.expected");
    if (existsSync(located)) c.expectedFile = located;
    if (c.row?.devUncaught !== undefined) c.row = { ...c.row, uncaught: c.row.devUncaught };
  }
}

// Cases known before running to be unrunnable: explicitly "not run", with a reason.
function notRunReason(c) {
  if (c.manifestMissing) return "the manifest (expected.jsonl) has no row for it";
  if (!existsSync(c.expectedFile)) return `no expected output ${c.expectedFile}`;
  if (c.directives.includes.length > 0) return "corpus-run does not support the @include directive yet";
  return null;
}

const tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), "lith-corpus-run-")));
const cfg = {
  lith, clang: join(lith.home, "bin", process.platform === "win32" ? "clang.exe" : "clang"), tmpRoot, keep, cacheDir, release, bench,
  debugInfo: flag("--debug-info") || flag("-g"),
  env: {
    LITH_TIMING: "1", LITH_BUILD_STATS: "1", LITH_VERIFY_HIR: "1", LITH_MAX_JOBS: "1",
  },
  repoRoot: LITH,
};

const t0 = Date.now();
const rawResults = new Array(selected.length);
const sigbusRetried = [];
let bundledCount = 0;
let shardCount = 0;
// Programs a shard did not pass: they run again alone, and passing there is a failure of its own (see bundleOnly).
const fallback = new Map();
try {
  const indexByName = new Map(selected.map((c, idx) => [c.name, idx]));
  const eligible = [];
  const standaloneIndices = [];
  if (bundled) {
    for (let i = 0; i < selected.length; i++) {
      const c = selected[i];
      if (listed.has(c.name) && notRunReason(c) === null && !isolationReason(c, readFileSync(c.file, "utf8"), true)) {
        eligible.push(c);
      } else {
        standaloneIndices.push(i);
      }
    }
  } else {
    for (let i = 0; i < selected.length; i++) standaloneIndices.push(i);
  }

  const shardRoot = join(cacheDir ?? tmpRoot, "corpus-shards");
  if (eligible.length > 0) mkdirSync(shardRoot, { recursive: true });
  const groups = eligible.length >= 4 ? shards(eligible, 90) : [];
  if (groups.length === 0 && eligible.length > 0) {
    for (const c of eligible) standaloneIndices.push(indexByName.get(c.name));
  } else {
    bundledCount = eligible.length;
    shardCount = groups.length;
  }

  const shardJobs = groups.map((group, idx) => {
    const { source, marker, modules } = bundle(group, true);
    // The nearest package.json decides the Intl languages, as for the programs themselves.
    modules.set("package.json", JSON.stringify({ type: "module", lith: JSON.parse(readFileSync(join(LITH, "package.json"), "utf8")).lith }));
    const hash = createHash("sha256").update(source);
    for (const text of modules.values()) hash.update("\0").update(text);
    const project = join(shardRoot, hash.digest("hex").slice(0, 32));
    const file = join(project, "main.ts");
    if (!existsSync(file)) {
      const stage = mkdtempSync(join(shardRoot, "stage-")); // beside its target: rename cannot cross a file system
      for (const [name, text] of modules) writeFileSync(join(stage, name), text);
      writeFileSync(join(stage, "main.ts"), source);
      try { renameSync(stage, project); } catch (e) {
        rmSync(stage, { recursive: true, force: true });
        if (!existsSync(file)) throw e;
      }
    }
    return { shard: true, name: `shard-${idx}`, file, marker, cases: group, timeoutMs: 180000 };
  });

  const poolTasks = [
    ...shardJobs.map((sj) => ({ kind: "shard", job: sj })),
    ...standaloneIndices.map((si) => ({ kind: "single", si })),
  ];

  const firstPass = await pooled(poolTasks, jobs, (item) => {
    if (item.kind === "shard") return runJob(cfg, item.job, () => sigbusRetried.push(item.job.name));
    const c = selected[item.si];
    const why = notRunReason(c);
    return why !== null ? { category: "not-run", detail: why } : runJob(cfg, c, () => sigbusRetried.push(c.name));
  });

  for (let k = 0; k < poolTasks.length; k++) {
    const item = poolTasks[k];
    const res = firstPass[k];
    if (item.kind === "single") {
      rawResults[item.si] = res;
    } else if (res?.cacheMismatch) {
      for (const c of item.job.cases) rawResults[indexByName.get(c.name)] = res.cacheMismatch;
    } else if (res?.shardOk) {
      item.job.cases.forEach((c, idx) => {
        const sub = res.items[idx];
        const si = indexByName.get(c.name);
        if (sub.fallback) fallback.set(si, item.job.name);
        else rawResults[si] = sub;
      });
    } else {
      for (const c of item.job.cases) fallback.set(indexByName.get(c.name), `${item.job.name}: ${res?.detail ?? "no result"}`);
    }
  }

  const fallbackIndices = [...fallback.keys()];
  if (fallbackIndices.length > 0) {
    const retryPass = await pooled(fallbackIndices, jobs, (si) => runJob(cfg, selected[si], () => sigbusRetried.push(selected[si].name)));
    for (let m = 0; m < fallbackIndices.length; m++) rawResults[fallbackIndices[m]] = retryPass[m];
  }
} finally {
  if (!keep) rmSync(tmpRoot, { recursive: true, force: true });
}
const results = rawResults.map((r, i) => ({ name: selected[i].name, outcome: selected[i].outcome, ...r }));
// A program that passes alone but not in its shard was compiled wrong next to other modules, or shares process state and
// belongs in isolationReason. A shard that failed as a whole counts only when none of its programs fails alone.
const failedAlone = new Set([...fallback].filter(([si]) => results[si].category !== "pass").map(([, why]) => why));
const bundleOnly = [...fallback].filter(([, why]) => !failedAlone.has(why) || !why.includes(":")).filter(([si]) => results[si].category === "pass");

// ---- report ----
const ORDER = ["cache-mismatch", "pass", "fe-reject", "fe-crash", "fe-timeout", "ice", "llvm", "link", "backend-crash", "crash", "timeout", "wrong-exit", "wrong-output", "tool-error", "tool-timeout", "not-run"];
const byCat = new Map(ORDER.map((k) => [k, []]));
for (const r of results) byCat.get(r.category).push(r);
const lines = [];
const relDesc = release === undefined ? "dev" : `release${release.optBisectLimit >= 0 ? ` opt-bisect-limit=${release.optBisectLimit}` : ""}${release.disabled.length > 0 ? ` disabled=${release.disabled.join(",")}` : ""}`;
lines.push(`corpus-run (${relDesc}${bundled ? ` bundled=${bundledCount}->${shardCount}shards` : ""}${bench ? ` bench scale=${bench.scale} runs=${bench.runs}` : ""}) ${new Date().toISOString()}  ${process.platform}-${process.arch}  jobs=${jobs}${filter ? `  filter=${filter}` : ""}  ${((Date.now() - t0) / 1000).toFixed(1)} s`);
// Results depend on the compiler and the runtime it links: the report records the binary and the first 16 digits of its sha256.
const fingerprint = (f) => createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 16);
{
  const capped = selected.filter((c) => c.directives.maxVmMb !== null).length;
  if (capped > 0 && process.platform !== "linux") lines.push(`note: ${capped} programs have @max-vm-mb; the address space limit is not enforced on ${process.platform} (checked only on Linux)`);
}
lines.push(`lith=${lith.bin} (${fingerprint(lith.bin)})  intl-datagen=${intlDatagen ? `${intlDatagen} (${fingerprint(intlDatagen)})` : "none"}`);
// tier0: hits per layer, as the builds reported them (under VERIFY, whether it "would have hit")
const mb = (n) => (n / 1048576).toFixed(1);
const tierLine = (tier) => {
  const [hits, n] = results.reduce(([h, l], r) => [h + (r.cache?.[tier]?.hits ?? 0), l + (r.cache?.[tier]?.lookups ?? 0)], [0, 0]);
  return `${TIER_NAMES[tier]} ${hits}/${n} hit${n ? ` (${((100 * hits) / n).toFixed(1)}%)` : ""}`;
};
lines.push(cacheDir === undefined ? "tier0: off (--no-cache)" : `tier0: ${cacheDir}${cacheVerify ? "  VERIFY" : ""}  ${["tir", "hir", "obj"].map(tierLine).join("; ")}`);
// code size and release per-pass statistics (passing programs only, so the same programs compare across modes)
{
  const ok = results.filter((r) => r.category === "pass");
  const objBytes = ok.reduce((a, r) => a + (r.objBytes ?? 0), 0);
  const runMs = ok.reduce((a, r) => a + (r.ms?.run ?? 0), 0);
  lines.push(`passed programs: .o total ${mb(objBytes)} MB, run time total ${(runMs / 1000).toFixed(1)} s`);
  if (release !== undefined) {
    const agg = new Map();
    for (const r of results) {
      for (const [k, v] of Object.entries(r.release?.passes ?? {})) {
        const a = agg.get(k) ?? { applied: 0, skipped: 0, rewrites: 0 };
        a.applied += v.applied; a.skipped += v.skipped; a.rewrites += v.rewrites;
        agg.set(k, a);
      }
    }
    lines.push(`release passes: ${[...agg].map(([k, v]) => `${k} applied ${v.applied} skipped ${v.skipped} rewrites ${v.rewrites}`).join("; ")}`);
    const tfa = { closedFuncs: 0, narrowedParams: 0, narrowedReturns: 0, flowRewrites: 0 };
    for (const r of results) for (const k of Object.keys(tfa)) tfa[k] += r.release?.tfa?.[k] ?? 0;
    lines.push(`release tfa: ${Object.entries(tfa).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  }
}
if (bench !== undefined) {
  // one row per program: median run time and each run (milliseconds, including process startup); failing programs get no time
  for (const r of results) {
    lines.push(r.category === "pass" ? `bench ${r.name} median ${median(r.ms.runs)} ms runs ${r.ms.runs.join(",")}` : `bench ${r.name} ${r.category}`);
  }
}
lines.push(`programs=${results.length}  ${ORDER.map((k) => `${k}=${byCat.get(k).length}`).join("  ")}  sigbus-retry=${sigbusRetried.length}${bundled ? `  bundle-only=${bundleOnly.length}` : ""}`);
if (sigbusRetried.length > 0) lines.push(`sigbus-retry (run once more): ${sigbusRetried.join(", ")}`);
for (const k of ORDER) {
  if (k === "pass" || byCat.get(k).length === 0) continue;
  const buckets = new Map();
  for (const r of byCat.get(k)) {
    const b = bucketOf(r);
    if (!buckets.has(b)) buckets.set(b, []);
    buckets.get(b).push(r.name);
  }
  lines.push("", `== ${k} (${byCat.get(k).length}): programs | cause | example`);
  for (const [b, names] of [...buckets].sort((x, y) => y[1].length - x[1].length || (x[0] < y[0] ? -1 : 1))) {
    lines.push(`${String(names.length).padStart(4)} | ${b} | ${names.slice(0, 3).join(", ")}`);
  }
}
lines.push("", "== pass", ...byCat.get("pass").map((r) => r.name));

rmSync(join(outDir, "programs"), { recursive: true, force: true });
mkdirSync(join(outDir, "programs"), { recursive: true });
for (const r of results) {
  const f = join(outDir, "programs", `${r.name}.json`);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify({ ...r, bucket: bucketOf(r) }, null, 1));
}
writeFileSync(join(outDir, "results.json"), JSON.stringify(results.map((r) => ({ name: r.name, category: r.category, bucket: bucketOf(r), objBytes: r.objBytes, runMs: r.ms?.run })), null, 1));
writeFileSync(join(outDir, "summary.txt"), lines.join("\n") + "\n");
console.log(lines.slice(0, (release ? 7 : 5) + (bench ? results.length : 0)).join("\n"));
for (const r of byCat.get("not-run")) console.log(`NOT RUN  ${r.name}: ${r.detail}`);
console.log(`report: ${join(outDir, "summary.txt")}`);

// ---- pass list ----
const passed = new Set(byCat.get("pass").map((r) => r.name));
const ran = new Set(results.map((r) => r.name));
const known = new Set(all.map((c) => c.name));
const regressions = [];
let skippedByFilter = 0;
for (const n of passList.names) {
  if (!known.has(n)) regressions.push(`${n}: the program is no longer in tests/trace (remove it with --remove and a reason)`);
  else if (!ran.has(n)) {
    if (onlySet !== undefined || filter !== "") skippedByFilter++;
    else if (mode !== "report") console.log(`NOT RUN  ${n} (listed, not selected)`);
  }
  else if (!passed.has(n)) {
    const r = results.find((x) => x.name === n);
    regressions.push(`${n}: ${r.category} ${bucketOf(r)}`);
  }
}
if (mode !== "report" && skippedByFilter > 0) console.log(`NOT RUN  the other ${skippedByFilter} programs of the pass list (not selected by --only / --filter)`);
const fresh = [...passed].filter((n) => !listed.has(n)).sort();
if (mode === "update") {
  const added = addPasses(PASS_LIST, [...passed]);
  console.log(`pass list ${PASS_LIST}: added ${added.length}, now ${readPassList(PASS_LIST).names.length}${added.length ? `\n  + ${added.join("\n  + ")}` : ""}`);
} else if (fresh.length > 0) {
  console.log(`${fresh.length} newly passing programs are not listed (add with --update): ${fresh.slice(0, 10).join(", ")}${fresh.length > 10 ? " …" : ""}`);
}
// Two-way check of the expected-reject list (tests/expect-reject.txt), known reds (tests/known-red.txt) and unlisted compiler ICEs / crashes.
for (const line of evaluateCorpusLists({
  expectSpec,
  knownRed,
  listed,
  hasIntlDatagen: intlDatagen !== undefined,
  results: results.map((r) => ({ ...r, bucket: bucketOf(r) })),
})) regressions.push(line);
for (const [si, why] of bundleOnly) regressions.push(`${results[si].name}: compiles alone but not bundled (${why})`);
// tier0 VERIFY mismatch: a key misses an input; fails in every mode
const mismatched = byCat.get("cache-mismatch");
for (const r of mismatched) console.log(`FAIL  cache-mismatch ${r.name}: ${r.detail}`);
if (mismatched.length > 0 && mode === "report") process.exit(1);
if (mismatched.length > 0) regressions.push(`cache-mismatch: ${mismatched.length} programs (see above)`);
if (mode !== "report") {
  for (const line of regressions) console.log(`FAIL  ${line}`);
  console.log(regressions.length === 0 ? `all ${passList.names.length - skippedByFilter} programs of the pass list passed` : `${regressions.length} programs of the pass list failed (not removed automatically)`);
  process.exit(regressions.length === 0 ? 0 : 1);
}
