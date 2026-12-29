#!/usr/bin/env node
// Differential fuzzer of MIR / type lies. Generates type-correct TS programs deterministically by seed,
// runs each with lith --dev, lith --release (the native compiler, tools/corpus/lith.mjs) and Node (the oracle); every compile includes the MIR certificate check (built into the compiler, failure is a compile failure).
// The generator is in tools/fuzz/: each program is made of 4–9 snippets; for the snippet families see the headers of snip-*.mjs (combined interactions: closures × loops, exceptions × finally ×
// break / continue / return, generators and async, inheritance chains, array representation switches, strings, Map / Set mutation during iteration, integer boundaries, destructuring evaluation order,
// optional chaining, type lies). A lie is expected under R1 to throw a catchable TypeError where it happens; the oracle text writes an explicit throw on the same line
// (the part after ` //@node: ` in the line).
//
//   node tools/fuzz/fuzz-mir.mjs [--seeds N | A..B] [--jobs J] [--out <dir>] [--save-dir <dir>] [--no-reduce] [--cli <lith>]
//                           [--only <family,family>] [--print <seed>] [--modes dev,release]
//
// Finding kinds: mismatch (output differs from Node), cert (certificate / ICE / internal error), reject (lith rejects a type-correct program without a subset diagnostic),
// crash (compiler or program killed by a signal / timeout), uncaught (unexpected program exit). Not findings: gen-bug (the oracle fails or TS type errors),
// subset (lith gives a TSS subset diagnostic: counted and saved to <out>/subset for review; the generator should avoid it). Each finding is minimized by ddmin, first by snippet then by line,
// saved as <save-dir>/fuzz-<kind>-<seed>.ts with Node's .expected; only the first 2 with one signature (kind + snippet family + mode) are reduced per run.
// Exit codes: 0 no findings; 1 findings; 2 not run (missing tools).
import { admit } from "../lib/joblock.mjs";
import { exec as run } from "../lib/exec.mjs";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateParts, assemble, generate } from "./gen.mjs";
import { oracleLane } from "./oracle-lane.mjs";
import { locateLith, lithBuild } from "../corpus/lith.mjs";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
import { options } from "../lib/cli.mjs";
const args = options(import.meta.main ? process.argv.slice(2) : [], ["cli", "modes", "only", "print", "seeds", "jobs", "out", "save-dir"], ["node", "no-reduce"]);
const MODES = (args.modes ?? "dev,release").split(",").map((m) => `--${m}`);
export { generate };
const render = (src, node) => src.split("\n").map((l) => { const i = l.indexOf(" //@node: "); return i < 0 ? l : node ? l.slice(i + 10) : l.slice(0, i); }).join("\n");

// ---- Worker support files: programs of the workerexit family refer to ./w.ts; one for lith and one for Node (`lith:worker` against `node:worker_threads`), Node's in the node/ subdirectory. ----
const WORKER_SRC = [
  `import { parentPort, workerData, threadId } from "lith:worker"; //@node: import { parentPort, workerData, threadId } from "node:worker_threads";`,
  `const port = parentPort!;`,
  `const data = workerData as { mode: string; tag: string };`,
  `let total = 0;`,
  `if (data.mode === "quick") {`,
  `  port.postMessage(["quick", data.tag, threadId > 0]);`,
  `} else {`,
  `  port.postMessage(["ready", data.tag]);`,
  `  port.on("message", (m: unknown) => {`,
  `    const msg = m as unknown[];`,
  `    const op = msg[0] as string;`,
  `    if (op === "echo") port.postMessage(["echo", msg[1]]);`,
  `    else if (op === "sum") { let s = 0; for (const x of msg[1] as number[]) s += x; total += s; port.postMessage(["sum", s, total]); }`,
  `    else if (op === "obj") { const o = msg[1] as { a: number; b: string }; port.postMessage(["obj", { a: o.a + 1, b: o.b + "!" }]); }`,
  `    else if (op === "tid") port.postMessage(["tid", threadId > 0]);`,
  `    else if (op === "close") { port.postMessage(["bye", total]); port.close(); }`,
  `  });`,
  `}`,
  ``,
].join("\n");

/** Whole-program output comparison: `actual` must equal `expected` as a whole or `plain` as a whole (never mixed line-by-line). */
export function outputMismatch(actual, expected, plain = null) {
  if (actual === expected || (plain !== null && actual === plain)) return null;
  const a = actual.split("\n"), e = expected.split("\n");
  const diff = a.findIndex((l, j) => l !== e[j]);
  const i = diff >= 0 ? diff : Math.min(a.length, e.length);
  return { line: i + 1, actual: a[i], expected: e[i] };
}
// ---- execution ----
async function exec(cmd, argv, { timeout, cwd }) {
  const r = await run(cmd, argv, { timeoutMs: timeout, cwd });
  return { ...r, code: r.status };
}
/** All judgments of one program: returns { kind, detail } or null (agreement). */
async function judge(lith, lane, src, dir, modes = MODES) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "p.ts"), render(src, false));
  const hasWorker = src.includes(`"./w.ts"`);
  const standalone = hasWorker;
  if (standalone) mkdirSync(join(dir, "node"), { recursive: true });
  if (hasWorker) {
    writeFileSync(join(dir, "w.ts"), render(WORKER_SRC, false));
    writeFileSync(join(dir, "node", "w.ts"), render(WORKER_SRC, true));
  }
  const oracle = (name, source) => {
    const file = join(dir, "node", name);
    if (!standalone) return lane.oracle(source, file);
    writeFileSync(file, source);
    return exec(process.execPath, [file], { timeout: 20000, cwd: dir });
  };
  const node = await oracle("oracle.ts", render(src, true));
  if (node.code !== 0) return { kind: "gen-bug", detail: `oracle failed: ${node.stderr.slice(0, 300)}` };
  // soundness.md §0: at a lie either a TypeError is thrown (the rewritten oracle) or the output equals V8's (the oracle run as is); the whole program output is one or the other.
  let plain = null;
  if (src.includes(" //@node: ")) {
    // the "as is" version: lie lines use the lith side, but structural replacements (lith: imports and decorators, which Node cannot run) still take the Node side.
    const p = await oracle("plain.ts", src.split("\n").map((l) => { const i = l.indexOf(" //@node: "); return i >= 0 && /^\s*(import |@\w+ )/.test(l) ? l.slice(i + 10) : i >= 0 ? l.slice(0, i) : l; }).join("\n"));
    if (p.code === 0) plain = p.stdout;
  }
  for (const mode of modes) {
    const exe = join(dir, `p${mode}`);
    const compile = async (timeout) => {
      const r = await lithBuild(lith, [join(dir, "p.ts"), "-o", exe, mode, "--jobs", "1"], { timeoutMs: timeout, cwd: dir });
      return { ...r, code: r.status };
    };
    let b = await compile(300000);
    if (b.signal === "SIGKILL") b = await compile(1200000); // killed by timeout: a release compile may exceed 5 minutes on an overloaded machine; retry once before counting a crash
    const text = b.stdout + b.stderr;
    if (b.code === 2 || /tier0 VERIFY mismatch|no libLLVM 23|liblith\.a not found|NOT RUN/.test(text)) throw new Error(`NOT RUN: lith usage / toolchain error: ${text.slice(0, 400)}`);
    if (b.signal || b.code === null) return { kind: "crash", detail: `${mode} compile ${b.signal}`, mode, oracle: node.stdout };
    if (b.code !== 0) {
      const cert = /certificate|cert\b|MirIce|\bICE\b|internal error|assert/i.test(text);
      const kind = cert ? "cert" : /\bTSS\d{4}\b/.test(text) ? "subset" : /\bTS\d{4}\b/.test(text) ? "gen-bug" : "reject";
      return { kind, detail: `${mode} ${text.split("\n").filter(Boolean).slice(0, 3).join(" / ").slice(0, 300)}`, mode, oracle: node.stdout };
    }
    const run = await exec(exe, [], { timeout: 20000, cwd: dir });
    if (run.signal) return { kind: "crash", detail: `${mode} run ${run.signal}`, mode, oracle: node.stdout };
    if (run.code !== 0) return { kind: "uncaught", detail: `${mode} exit ${run.code}: ${run.stderr.split("\n")[0]}`, mode, oracle: node.stdout };
    const mm = outputMismatch(run.stdout, node.stdout, plain);
    if (mm) {
      return { kind: "mismatch", detail: `${mode} line ${mm.line}: lith ${JSON.stringify(mm.actual)} vs node ${JSON.stringify(mm.expected)}`, mode, oracle: node.stdout };
    }
  }
  return null;
}
/** First by snippet: keep only the failing snippet (for mismatch, by the fN prefix of the failing line), otherwise try snippets one by one; then ddmin by lines (halving block size).
 *  Predicate = same kind, same mode. At most maxProbes probes. */
async function reduce(lith, lane, parts, first, dir, maxProbes) {
  let probes = 0;
  const same = async (src) => { probes++; const v = await judge(lith, lane, src, dir, [first.mode]).catch(() => null); return v && v.kind === first.kind && v.mode === first.mode; };
  let cur = parts;
  const tagged = first.kind === "mismatch" && /^(f\d+)[: ]/.exec(first.line ?? "");
  const order = tagged ? [parts.find((p) => p.name === tagged[1]), ...parts].filter(Boolean) : parts;
  for (const p of order) {
    if (probes >= maxProbes) break;
    if (await same(assemble([p]))) { cur = [p]; break; }
  }
  let lines = assemble(cur).split("\n"), chunk = Math.max(1, lines.length >> 1);
  while (chunk >= 1 && probes < maxProbes) {
    let changed = false;
    for (let i = 0; i < lines.length && probes < maxProbes; ) {
      const cand = [...lines.slice(0, i), ...lines.slice(i + chunk)];
      if (await same(cand.join("\n"))) { lines = cand; changed = true; } else i += chunk;
    }
    if (!changed) chunk >>= 1;
  }
  return lines.join("\n");
}

/** Whether a round counts as red. The generator only writes programs inside the subset (2000 seeds without one rejection); more than 1% rejected means the frontend rejects wrongly or the generator is broken and the differential is void. */
export function red(counts, findings) {
  return !counts.ok || findings.length > 0 || (counts["gen-bug"] ?? 0) > 0 || (counts.subset ?? 0) * 100 > counts.programs;
}

// ---- main program ----
async function main() {
  const only = args.only;
  if (args.print) { process.stdout.write(render(generate(Number(args.print), only), args.node)); return 0; }
  const range = (args.seeds ?? "200");
  const [lo, hi] = range.includes("..") ? range.split("..").map(Number) : [1, Number(range)];
  const { workers: jobs } = admit({ workers: Number(args.jobs ?? "4"), threads: 1 });
  const out = resolve(args.out ?? join(LITH, "out/fuzz-mir"));
  const saveDir = resolve(args["save-dir"] ?? join(out, "findings")); // a person moves a finding into tests/trace
  const lith = args.cli === undefined ? locateLith() : { bin: resolve(args.cli), home: dirname(dirname(resolve(args.cli))) };
  if (lith.problem !== undefined || !existsSync(lith.bin)) { console.error(`NOT RUN: ${lith.problem ?? "missing " + lith.bin}`); return 2; }
  mkdirSync(out, { recursive: true });
  if (MODES.some(m => !["--dev", "--release"].includes(m))) return 2;
  const counts = { programs: 0, ok: 0 }, findings = [], sigs = new Map(), features = new Map();
  let next = lo;
  async function worker(w, lane) {
    while (next <= hi) {
      const seed = next++;
      const dir = join(out, `w${w}`);
      const parts = generateParts(seed, only);
      for (const p of parts) features.set(p.kind, (features.get(p.kind) ?? 0) + 1);
      const src = assemble(parts);
      const v = await judge(lith, lane, src, dir);
      const kind = v ? v.kind : "ok";
      counts.programs++;
      counts[kind] = (counts[kind] ?? 0) + 1;
      if (counts.programs % 100 === 0) console.log(`progress ${counts.programs}/${hi - lo + 1} ${JSON.stringify(counts)}`);
      if (!v) continue;
      if (v.kind === "gen-bug" || v.kind === "subset") {
        mkdirSync(join(out, v.kind), { recursive: true });
        writeFileSync(join(out, v.kind, `${seed}.ts`), `// ${v.detail.replace(/\n/g, " ")}\n${render(src, false)}`);
        console.log(`${v.kind.toUpperCase()} seed ${seed}: ${v.detail}`);
        continue;
      }
      if (v.kind === "mismatch") v.line = v.detail.match(/lith "(.*?)" vs/)?.[1];
      const fam = v.kind === "mismatch" ? (parts.find((p) => p.name === /^(f\d+)/.exec(v.line ?? "")?.[1])?.kind ?? "?") : "?";
      const sig = `${v.kind}:${fam}:${v.mode}`;
      const nth = (sigs.get(sig) ?? 0) + 1; sigs.set(sig, nth);
      console.log(`FINDING seed ${seed} ${sig}: ${v.detail}`);
      const min = args["no-reduce"] || nth > 2 ? src : await reduce(lith, lane, parts, v, dir, 60);
      const name = `fuzz-${v.kind}-${seed}`;
      mkdirSync(saveDir, { recursive: true });
      writeFileSync(join(saveDir, `${name}.ts`), `// fuzz-mir.mjs seed ${seed} (${sig}): ${v.detail.replace(/\n/g, " ")}\n${render(min, false)}`);
      mkdirSync(join(dir, "node"), { recursive: true });
      const oracle = join(dir, "node", "min-oracle.ts");
      writeFileSync(oracle, render(min, true));
      const o = await exec(process.execPath, [oracle], { timeout: 20000, cwd: dir });
      writeFileSync(join(saveDir, `${name}.expected`), o.stdout);
      findings.push({ seed, kind: v.kind, sig, detail: v.detail, file: `${name}.ts` });
    }
  }
  try {
    const results = await Promise.allSettled(Array.from({ length: jobs }, async (_, w) => {
      const lane = oracleLane();
      try { await worker(w, lane); } catch (e) { next = hi + 1; throw e; } finally { await lane.close(); }
    }));
    for (const r of results) if (r.status === "rejected") throw r.reason;
  } catch (e) {
    console.error(e.message);
    return 2;
  }
  for (let w = 0; w < jobs; w++) rmSync(join(out, `w${w}`), { recursive: true, force: true });
  const bySig = Object.fromEntries(sigs);
  const featureHist = Object.fromEntries([...features.entries()].sort((a, b) => a[0].localeCompare(b[0])));
  writeFileSync(join(out, `summary-${lo}-${hi}.json`), JSON.stringify({ range: `${lo}..${hi}`, counts, bySig, features: featureHist, findings }, null, 2));
  console.log(`fuzz-mir ${lo}..${hi}: ${JSON.stringify(counts)} ${JSON.stringify(bySig)}`);
  console.log(`fuzz-mir features (${Object.keys(featureHist).length} families): ${JSON.stringify(featureHist)}`);
  if (!counts.ok) console.error("no seed completed the differential comparison");
  return red(counts, findings) ? 1 : 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main();
