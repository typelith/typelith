#!/usr/bin/env node
// Intl differential run (dfz): builds gen.ts with lith (release by default), runs it, runs the same file on Node (type stripping),
// diffs the two outputs line by line and reports per-API divergence counts.
//
//   node tools/intl-dfz/run.mjs [--out <dir>] [--dev] [--only <api-prefix,...>] [--no-build]
//
// Writes <out>/node.txt, <out>/lith.txt, <out>/diff.json ([{ api, n, desc, node, lith }]) and <out>/summary.txt.
// Exit: 0 no divergence, 1 divergences found, 2 a run failed (build / crash) or is not comparable (empty output, an API or an `--only`
// prefix with 0 samples, truncated / duplicate / unparsed lines, Node and lith disagreeing about the sample keys; see validate.mjs):
// never a pass.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validate } from "./validate.mjs";
import { nativeLith } from "../lib/native-lith.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const LITH = resolve(HERE, "../..");
import { options } from "../lib/cli.mjs";
const args = options(process.argv.slice(2), ["out", "only"], ["dev", "no-build"]);
const out = resolve(args.out ?? join(LITH, "out/intl-dfz"));
const only = (args.only ?? "");
const mode = args.dev ? "dev" : "release";
mkdirSync(out, { recursive: true });

// Node's own `--only` copy of gen.ts (the ONLY constant is the single knob); the same text is compiled by lith.
const gen = readFileSync(join(HERE, "gen.ts"), "utf8");
const src = gen.replace('const ONLY: string = "";', `const ONLY: string = ${JSON.stringify(only)};`);
if (only !== "" && src === gen) { console.error("gen.ts has no `const ONLY: string = \"\";` line to rewrite: --only would be ignored"); process.exit(2); }
const dir = join(out, "src");
mkdirSync(dir, { recursive: true });
for (const f of ["package.json", "tsconfig.json"]) writeFileSync(join(dir, f), readFileSync(join(HERE, f), "utf8").replace("../../", `${LITH}/`));
writeFileSync(join(dir, "gen.ts"), src);

const fail = (msg) => { console.error(msg); process.exit(2); };
const exe = join(out, `gen-${mode}`);
if (!args["no-build"]) {
  const b = spawnSync(nativeLith(), ["build", join(dir, "gen.ts"), "-o", exe, ...(mode === "release" ? ["--release"] : [])], { encoding: "utf8", maxBuffer: 1 << 28 });
  writeFileSync(join(out, "build.log"), b.stdout + b.stderr);
  if (b.status !== 0) fail(`lith build failed (exit ${b.status}), see ${out}/build.log\n${(b.stderr || "").split("\n").filter((l) => /error|fail/i.test(l)).slice(0, 10).join("\n")}`);
}
const lithRun = spawnSync(exe, [], { encoding: "utf8", maxBuffer: 1 << 29 });
writeFileSync(join(out, "lith.txt"), lithRun.stdout);
writeFileSync(join(out, "lith.err"), lithRun.stderr);
if (lithRun.status !== 0) fail(`lith program exit ${lithRun.status} (partial output kept in ${out}/lith.txt), stderr: ${lithRun.stderr.slice(0, 500)}`);
const nodeRun = spawnSync(process.execPath, ["--no-warnings", join(dir, "gen.ts")], { encoding: "utf8", maxBuffer: 1 << 29 });
writeFileSync(join(out, "node.txt"), nodeRun.stdout);
if (nodeRun.status !== 0) fail(`node exit ${nodeRun.status}: ${nodeRun.stderr.slice(0, 500)}`);

const { N, L, problems } = validate(nodeRun.stdout, lithRun.stdout, only);
const per = new Map();
const diffs = [];
if (problems.length) {
  writeFileSync(join(out, "problems.txt"), problems.join("\n") + "\n");
  fail(`intl-dfz run is not comparable (${problems.length} problems, written to ${out}/problems.txt):\n${problems.slice(0, 12).join("\n")}`);
}
for (const [k, n] of N) {
  const s = per.get(n.api) ?? { total: 0, diff: 0, missing: 0 };
  per.set(n.api, s);
  s.total++;
  const l = L.get(k);
  if (l === undefined) { s.missing++; s.diff++; diffs.push({ api: n.api, n: n.n, desc: n.desc, node: n.res, lith: null }); continue; }
  if (l.desc !== n.desc) fail(`desc mismatch at ${k}: generator is not deterministic across engines\n node: ${n.desc}\n lith: ${l.desc}`);
  if (l.res !== n.res) { s.diff++; diffs.push({ api: n.api, n: n.n, desc: n.desc, node: n.res, lith: l.res }); }
}
writeFileSync(join(out, "diff.json"), JSON.stringify(diffs, null, 1));
let total = 0, bad = 0;
const rows = [];
for (const [api, s] of [...per].sort()) { rows.push(`${api.padEnd(20)} total ${String(s.total).padStart(5)}  diverge ${String(s.diff).padStart(5)}${s.missing ? `  (missing in lith: ${s.missing})` : ""}`); total += s.total; bad += s.diff; }
const summary = `mode=${mode} only=${only || "(all)"} node=${process.version}\n${rows.join("\n")}\nTOTAL total ${total} diverge ${bad}\n`;
writeFileSync(join(out, "summary.txt"), summary);
process.stdout.write(summary);
process.exit(bad === 0 ? 0 : 1);
