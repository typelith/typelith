// Run from the repository root. Keep async cases and modules isolated, as required by
// shard-bundler. Only the temporary copy lives in the ext discovery tree.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { wptCases } from "../../../tools/corpus/reference.mjs";
import * as shims from "../../../tools/corpus/shims.mjs";
import { parseDirectives } from "../../../tools/corpus/cases.mjs";
import { peer } from "../sse-ws/server.mjs";
import { checkTotals, vectorsOf } from "../../../tools/corpus/corpus-ext-totals.mjs";
import { admit } from "../../../tools/lib/joblock.mjs";

const str = { type: "string" };
const { values: args } = parseArgs({ options: { suite: str, case: str, mode: str, check: { type: "boolean" } } });
const suites = ["temporal", "file-fetch", "webcrypto", "sse-ws"];
const modes = args.check ? ["node"] : (args.mode ?? "dev,release").split(",");
const major = Number(process.versions.node.split(".")[0]);
if (major < 26 || modes.some(m => !["dev", "release", "node"].includes(m)))
  throw Error("use Node >= 26 and --mode dev,release");
const cases = suites.filter(s => !args.suite || s === args.suite || (args.suite === "wycheproof" && s === "webcrypto")).flatMap(s =>
  readdirSync("tests/wpt/" + s).filter(f => f.endsWith(".ts")).map(f => s + "/" + f.slice(0, -3))
).filter(id => args.suite !== "wycheproof" || id.startsWith("webcrypto/wyche-"))
 .filter(id => !args.case || id === args.case);
if (!cases.length) throw Error("no WPT cases selected");
// A silently dropped program or vector must fail before anything runs.
const drift = checkTotals();
for (const problem of drift) console.error("totals:", problem);
if (drift.length) throw Error(`${drift.length} pinned total(s) differ from tests/corpus-ext/expected-totals.json`);
// Node-reference counts and lith counts are separate columns; a program is one unit, its vectors are pinned by .expected.
const tally = {};
const vectors = id => { try { return vectorsOf("tests/wpt/" + id + ".expected"); } catch { return 0; } };

const wpt = wptCases(shims);
if (wpt.findings.length) throw Error(wpt.findings.join("\n"));
// Every probe is staged before the first run and removed after the last one: a runner scans the whole ext tree.
const staged = [];
const peers = [];
// a killed run (Ctrl-C, the gate's limit) must not leave probes that the next ext run takes for programs
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
  process.kill(process.pid, signal);
});
async function stage(id) {
  const dir = mkdtempSync("tests/ext/wpt-");
  staged.push(dir);
  const server = id.startsWith("sse-ws/") ? await peer() : null;
  if (server) peers.push(server);
  const input = "tests/wpt/" + id;
  const source = readFileSync(input + ".ts", "utf8");
  const registered = wpt.cases.find(c => c.name === id);
  if (!registered && parseDirectives(source).deviation != null) throw Error(id + ": unregistered @deviation");
  const deviation = registered?.row?.deviation === true;
  writeFileSync(join(dir, "suite.json"), JSON.stringify({ reference: "node", manifest: deviation ? "expected.jsonl" : null }));
  if (deviation) writeFileSync(join(dir, "expected.jsonl"), JSON.stringify({ name: "probe", deviation: true }));
  writeFileSync(join(dir, "probe.ts"), server ? source.replace(":PORT", ":" + server.port) : source);
  writeFileSync(join(dir, "probe.expected"), readFileSync(input + ".expected"));
  if (deviation) writeFileSync(join(dir, "probe.dev.expected"), readFileSync(registered.expectedFile));
  return modes.map(mode => ({ id, dir, mode }));
}

async function run({ id, dir, mode }) {
  // These flags configure only the Node reference child (tools/corpus/ref-node-options.mjs); the lith build,
  // the lith binary and this runner never run with them.
  const env = { ...process.env };
  const reference = [];
  if (id === "sse-ws/events") reference.push("--experimental-eventsource");
  if (id.startsWith("webcrypto/wyche-") || id === "webcrypto/agreement") reference.push("--import=" + new URL("../webcrypto/reference.mjs", import.meta.url));
  if (reference.length) env.LITH_REF_NODE_OPTIONS = ((env.LITH_REF_NODE_OPTIONS ?? "") + " " + reference.join(" ")).trim();
  const command = mode === "node" ? ["tests/wpt/temporal/check.mjs", dir]
    : ["tools/corpus/corpus-ext.mjs", "--case", basename(dir) + "/probe", "--mode", mode, "--jobs", String(threads)];
  const child = spawn(process.execPath, command, { stdio: ["ignore", "pipe", "pipe"], env });
  const log = [];
  for (const stream of [child.stdout, child.stderr]) stream.on("data", data => log.push(data));
  const [rc, signal] = await once(child, "close");
  process.stdout.write(`START ${id} ${mode}\n${Buffer.concat(log)}RESULT ${id} ${mode} ${rc ?? signal}\n`);
  const row = tally[id.split("/")[0] + (id.startsWith("webcrypto/wyche-") ? " (wycheproof)" : "")] ??= {};
  const cell = row[mode] ??= { programs: 0, passed: 0, vectors: 0, failedVectors: 0 };
  cell.programs++;
  if (rc === 0) { cell.passed++; cell.vectors += vectors(id); } else cell.failedVectors += vectors(id);
  if (rc !== 0) process.exitCode = 1;
}

// A build keeps about two cores busy.
const budget = Number(process.env.LITH_MAX_JOBS ?? 4);
const { workers, threads } = admit({ workers: Math.max(1, Math.floor(budget / 2)), threads: Math.min(2, budget) });
try {
  const queue = [];
  for (const id of cases) queue.push(...await stage(id));
  await Promise.all(Array.from({ length: workers }, async () => {
    for (let job; (job = queue.shift()) !== undefined;) await run(job);
  }));
} finally {
  for (const server of peers) server.close();
  for (const dir of staged) rmSync(dir, { recursive: true, force: true });
}
// Separate columns: "node" is the reference process on the shared shims, "dev" / "release" are the compiled lith binaries.
for (const [suite, row] of Object.entries(tally)) for (const [column, c] of Object.entries(row))
  console.log(`SUMMARY ${suite.padEnd(24)} ${column.padEnd(8)} programs ${c.passed}/${c.programs}  vectors passed ${c.vectors}  vectors in failing programs ${c.failedVectors}`);
