#!/usr/bin/env node
// GC pause harness. Builds a workload (heap.ts or editor.ts) with the native compiler (dev and --release), runs each
// executable with LITH_GC_TRACE=1 and without it, runs the same source under Node, and summarizes every collection the
// runtime traced: count, pause distribution, heap size, graph shape and trigger. --summarize reads a saved stderr
// (for example the native lith self-build, `LITH_GC_TRACE=1 node tools/lith-native.mjs stage 2 2> trace.txt`).
//
//   node tools/gc-pause/run.mjs [--workload heap|editor] [--out <dir>] [--modes dev,release] [--json <file>] [-- <name=N, the names on the workload's PARAMS line>]
//   node tools/gc-pause/run.mjs --summarize <stderr file> [--json <file>]
//
// The executables link the prefix's shards (lib/lith/<triple>/shards): after a runtime change, reinstall them first
// (`node tools/lith-native.mjs lapis-archive`), or the trace lacks the kind=full-shape line.
// Exit code 0 when everything ran, 1 when a build or run failed or the checksum differs from Node, 2 on bad arguments. Numbers only, no thresholds:
// this is a measurement tool, not a gate.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { nativeLith } from "../lib/native-lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const argv = process.argv.slice(2);
const sep = argv.indexOf("--");
const own = sep < 0 ? argv : argv.slice(0, sep);
const programArgs = sep < 0 ? [] : argv.slice(sep + 1);
const value = (name, fallback) => {
  const i = own.indexOf(name);
  return i < 0 ? fallback : own[i + 1];
};
const workload = value("--workload", "heap");
const SOURCE = join(LITH, "tools/gc-pause", `${workload}.ts`);

/** Parses `lith: gc trace:` lines into one record per collection (a Full's two lines are merged). */
export function parseTrace(text) {
  const zct = [];
  const full = [];
  let skips = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("lith-gc: idle-exit skip")) skips++;
    const at = line.indexOf("lith: gc trace: kind=");
    if (at < 0) continue;
    const fields = {};
    for (const part of line.slice(at + "lith: gc trace: ".length).trim().split(/\s+/)) {
      const eq = part.indexOf("=");
      if (eq > 0) fields[part.slice(0, eq)] = part.slice(eq + 1);
    }
    const num = (k) => Number(fields[k] ?? NaN);
    if (fields.kind === "zct") zct.push({ ns: num("total_ns"), objects: num("objects"), garbage: num("garbage"), words: num("words") });
    else if (fields.kind === "full") {
      full.push({
        ns: num("total_ns"), objects: num("objects"), garbage: num("garbage"),
        phases: ["enumerate_ns", "subtract_ns", "mark_ns", "drop_ns", "free_ns", "finish_ns"].map(num),
        pressure: num("bytes_before"), liveAfter: num("bytes_after"), next: num("next_full"),
      });
    } else if (fields.kind === "full-shape" && full.length > 0) {
      const f = full[full.length - 1];
      Object.assign(f, {
        trigger: fields.trigger, threshold: num("threshold"), cyclic: num("cyclic"), external: num("external"),
        allocated: num("allocated"), liveBefore: num("live_before"), zct: num("zct"), growth: num("growth"),
        edges: num("edges"), stackRoots: num("stack_roots"), leaves: num("leaves"), leafBytes: num("leaf_bytes"),
        edgeless: num("edgeless"), large: num("large"), largeBytes: num("large_bytes"), deadBytes: num("dead_bytes"),
      });
    }
  }
  return { zct, full, skips };
}

const pct = (xs, q) => (xs.length === 0 ? 0 : xs[Math.min(xs.length - 1, Math.floor(q * xs.length))]);
const ms = (ns) => (ns / 1e6).toFixed(1);
const mb = (b) => (b / 1048576).toFixed(1);

export function summarize({ zct, full, skips }) {
  const out = [];
  const zns = zct.map((z) => z.ns).sort((a, b) => a - b);
  out.push(`zct: n=${zct.length} total_ms=${ms(zns.reduce((a, b) => a + b, 0))} p50_ms=${ms(pct(zns, 0.5))} max_ms=${ms(zns.at(-1) ?? 0)}`);
  const fns = full.map((f) => f.ns).sort((a, b) => a - b);
  out.push(`full: n=${full.length} total_ms=${ms(fns.reduce((a, b) => a + b, 0))} p50_ms=${ms(pct(fns, 0.5))} p90_ms=${ms(pct(fns, 0.9))} max_ms=${ms(fns.at(-1) ?? 0)} idle_exit_skips=${skips}`);
  const triggers = {};
  for (const f of full) triggers[f.trigger ?? "?"] = (triggers[f.trigger ?? "?"] ?? 0) + 1;
  out.push(`full triggers: ${Object.entries(triggers).map(([k, v]) => `${k}=${v}`).join(" ")}`);
  // The largest Fulls by pause, with what they walked and what they found.
  const top = [...full].sort((a, b) => b.ns - a.ns).slice(0, 5);
  for (const f of top) {
    const per = f.objects > 0 ? (f.ns / f.objects).toFixed(0) : "-";
    out.push(
      `  full ${ms(f.ns)} ms [${f.trigger}] nodes=${f.objects} edges=${f.edges} leaves=${f.leaves} (${mb(f.leafBytes)} MB) ` +
        `edgeless=${f.edgeless} dead=${f.garbage} (${mb(f.deadBytes)} MB) live_before=${mb(f.liveBefore)} MB ` +
        `pressure=${mb(f.pressure)} MB (cyclic ${mb(f.cyclic)} + external ${mb(f.external)}) threshold=${mb(f.threshold)} MB ` +
        `next=${mb(f.next)} MB growth=x${f.growth} ns/node=${per} phases_ms=${f.phases.map(ms).join("/")}`,
    );
  }
  return out.join("\n");
}

function run(cmd, args, env) {
  const t0 = performance.now();
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 1 << 30, env: { ...process.env, ...env } });
  return { code: r.signal ? 128 : r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", ms: performance.now() - t0 };
}

const json = value("--json");
const report = {};
if (own.includes("--summarize")) {
  const parsed = parseTrace(readFileSync(value("--summarize"), "utf8"));
  console.log(summarize(parsed));
  if (json) writeFileSync(json, `${JSON.stringify(parsed)}\n`);
  process.exit(0);
}

const outDir = resolve(value("--out", mkdtempSync(join(tmpdir(), "gc-pause-"))));
mkdirSync(outDir, { recursive: true });
const modes = value("--modes", "dev,release").split(",").filter(Boolean);
let failed = false;
// The program reads its parameters from one marked line (heap.ts); write the variant both hosts run.
const marked = /^const PARAMS = \{(.*)\};? \/\/ gc-pause:params$/m;
const original = readFileSync(SOURCE, "utf8");
const params = Object.fromEntries(marked.exec(original)[1].split(",").map((p) => p.split(":").map((s) => s.trim())).map(([k, v]) => [k, Number(v)]));
for (const a of programArgs) {
  const [k, v] = a.split("=");
  if (!(k in params) || !Number.isFinite(Number(v))) {
    console.error(`unknown ${workload}.ts argument ${a} (${Object.keys(params).join("= ")}=)`);
    process.exit(2);
  }
  params[k] = Number(v);
}
const source = join(outDir, `${workload}.ts`);
writeFileSync(source, original.replace(marked, `const PARAMS = ${JSON.stringify(params)};`));
writeFileSync(join(outDir, "tsconfig.json"), `${JSON.stringify({ extends: join(LITH, "tsconfig.subset.json"), compilerOptions: { noEmit: true, moduleDetection: "force" }, files: [join(LITH, "packages/std/types.d.ts")], include: ["*.ts"] })}\n`);
const nodeRun = run(process.execPath, ["--no-warnings", source]);
console.log(`== node (${Math.round(nodeRun.ms)} ms wall)\n${nodeRun.stdout.trim()}`);
if (nodeRun.code !== 0) failed = true;
report.node = { ms: nodeRun.ms, stdout: nodeRun.stdout };
for (const mode of modes) {
  const exe = join(outDir, `${workload}-${mode}`);
  const b = run(nativeLith(), ["build", source, "-o", exe, ...(mode === "release" ? ["--release"] : [])]);
  if (b.code !== 0) {
    console.log(`== ${mode}: build failed (${b.code})\n${(b.stdout + b.stderr).trim().split("\n").slice(-10).join("\n")}`);
    failed = true;
    continue;
  }
  const plain = run(exe, [], { LITH_GC_TRACE: "" });
  const traced = run(exe, [], { LITH_GC_TRACE: "1" });
  const parsed = parseTrace(traced.stderr);
  writeFileSync(join(outDir, `${workload}-${mode}.trace`), traced.stderr);
  console.log(`== ${mode} untraced (${Math.round(plain.ms)} ms wall, exit ${plain.code})\n${plain.stdout.trim()}`);
  console.log(`== ${mode} LITH_GC_TRACE=1 (${Math.round(traced.ms)} ms wall, exit ${traced.code}) trace=${join(outDir, `${workload}-${mode}.trace`)}\n${traced.stdout.trim()}`);
  console.log(summarize(parsed));
  if (plain.code !== 0 || traced.code !== 0) failed = true;
  // Timings differ by design; the parameters, live census and checksum must not.
  const facts = (out) => out.split("\n")[0].replace(/ build_ms=\S+/, "");
  if (facts(plain.stdout) !== facts(nodeRun.stdout) || facts(traced.stdout) !== facts(nodeRun.stdout)) {
    console.log(`== ${mode}: checksum line differs from Node`);
    failed = true;
  }
  report[mode] = { plainMs: plain.ms, tracedMs: traced.ms, plain: plain.stdout, traced: traced.stdout, gc: parsed };
}
if (json) writeFileSync(json, `${JSON.stringify(report)}\n`);
process.exit(failed ? 1 : 0);
