#!/usr/bin/env node
// On demand only. Run from the repository root with Node 26:
// node tools/corpus/corpus-ext.mjs --suite own --mode dev,release [--compare out/corpus-run/results.json]
// node tools/corpus/corpus-ext.mjs --case own/array-aggregate --keep
// Additional suites use tests/ext/<suite>/suite.json and the trace file layout.
// They are independent of pass-dev.txt. Unsupported inputs fail closed.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { discoverCases } from "./cases.mjs";
import { locateLith, lithEnv } from "./lith.mjs";
import { readPassList } from "./passlist.mjs";
import { compareOutputs } from "./corpus-ext-compare.mjs";
import { nodeRun } from "./reference.mjs";
import { withReferenceNodeOptions } from "./ref-node-options.mjs";
import { bundle, frames, isolationReason, shards } from "./shard-bundler.mjs";
import { admit } from "../lib/joblock.mjs";
import * as shims from "./shims.mjs";

const str = { type: "string" };
const { values: args } = parseArgs({ options: {
  "cache-dir": str, suite: str, mode: str, case: str, jobs: str, compare: str, keep: { type: "boolean" },
} });
const modes = (args.mode ?? "dev,release").split(",");
const jobs = Number(args.jobs ?? 4);
if (!Number.isSafeInteger(jobs) || jobs < 1 || modes.some(m => !["dev", "release"].includes(m))) {
  throw Error("expected positive --jobs and --mode dev,release");
}
const { threads } = admit({ threads: jobs });
const lith = locateLith();
if (lith.problem !== undefined) throw Error(lith.problem);
const root = resolve(import.meta.dirname, "../..");
const dir = join(root, "out/corpus-ext");
mkdirSync(dir, { recursive: true });
const baseline = args.compare && new Map(JSON.parse(readFileSync(args.compare)).map(r => [r.name, r.category]));
const start = performance.now();
const suite = args.suite ?? "own";
const external = join(root, "tests/ext");
const trace = join(root, "tests/trace");
const all = discoverCases(trace);
if (existsSync(external)) {
  for (const c of discoverCases(external)) {
    c.external = true;
    all.push(c);
  }
}
const selected = all.filter(c => args.case ? c.name === args.case : c.name.startsWith(suite + "/"));
if (!selected.length) throw Error("no matching cases");
if (new Set(selected.map(c => c.name)).size !== selected.length) throw Error("ambiguous case names");
// The trace pilot targets the established runtime corpus, excluding static negatives.
const runtime = new Set(readPassList(join(root, "tests/pass-dev.txt")).names);
const eligible = selected.filter(c => {
  if (args.case) return true;
  const why = !c.external && !runtime.has(c.name) ? "outside trace runtime list" : isolationReason(c, readFileSync(c.file, "utf8"));
  if (why && c.external) throw Error(c.name + ": " + why);
  if (why) console.log(c.name, "NOT-BUNDLED", why);
  return !why;
});
if (!eligible.length) throw Error("no independent cases");
const scratch = mkdtempSync(join(dir, "run-"));
const groups = shards(eligible);
console.log(`selected=${selected.length} bundled=${eligible.length} shards=${groups.length}`);
// NODE_OPTIONS that only the Node reference needs travel in LITH_REF_NODE_OPTIONS; builds and the lith binary never see them.
const env = { ...process.env, TZ: "UTC", LC_ALL: "C.UTF-8", LITH_UI_WINDOW: "0", LITH_UI_RENDERER: "reference" };
delete env.LITH_REF_NODE_OPTIONS;
function build(file, path, mode) {
  const bin = join(path, mode);
  const flags = args.keep ? ["--work-dir", bin + "-work", ...(args.case ? ["--no-cache"] : [])] : [];
  if (args["cache-dir"] && !(args.case && args.keep)) flags.push("--cache-dir", resolve(args["cache-dir"]));
  const r = spawnSync(lith.bin, ["build", file, "--" + mode, "--jobs", String(threads), "-o", bin, ...flags],
    { env: lithEnv(lith, env), stdio: "inherit", timeout: 600000 });
  if (r.status !== 0) throw r.error ?? Error(`${mode} build exited ${r.signal ?? r.status}`);
  return bin;
}

let pass = 0, fail = 0;
async function run(group, index) {
  const path = join(scratch, "shard-" + index);
  mkdirSync(path);
  const single = group[0];
  const { source, marker, modules } = args.case ? {} : bundle(group);
  let file = single.file;
  if (!args.case) {
    // Stable module paths allow Tier0 reuse. Atomically publish only complete
    // inputs, never binaries or test results. Concurrent runs link separately.
    const hash = createHash("sha256").update(source);
    for (const text of modules.values()) hash.update("\0").update(text);
    const project = join(dir, hash.digest("hex"));
    file = join(project, "main.ts");
    if (!existsSync(file)) {
      const stage = join(path, "src");
      mkdirSync(stage);
      for (const [name, text] of modules) writeFileSync(join(stage, name), text);
      writeFileSync(join(stage, "main.ts"), source);
      try { renameSync(stage, project); } catch (e) {
        if (!existsSync(file)) throw e;
      }
    }
  }
  writeFileSync(join(path, "cases.json"), JSON.stringify(group.map(c => c.name)));
  const entry = args.case ? single : { ...single, file, timeoutMs: 120000 };
  if (args.case && args.keep) {
    const { saveIR } = await import("./replay-ir.mjs");
    await saveIR(root, file, join(path, "ir"));
  }
  const ref = withReferenceNodeOptions(() => nodeRun(entry, shims, path, entry.external ? external : trace));
  if (ref.skip || ref.signal || ref.code !== 0) throw Error(ref.skip ?? `Node exited ${ref.signal ?? ref.code}`);
  const decode = bytes => args.case ? [{ stdout: bytes, status: "OK" }] : frames(bytes, marker, group.length);
  const oracle = decode(ref.stdout);
  for (const mode of modes) {
    console.log(`shard-${index} ${mode} cases=${group.length}`);
    const bin = build(file, path, mode);
    const r = spawnSync(bin, [], { cwd: root, env: { ...env, TZ: entry.directives.tz ?? "UTC" },
      maxBuffer: 256 << 20, timeout: entry.timeoutMs });
    if (r.status !== 0) throw r.error ?? Error(`exit ${r.signal ?? r.status}: ${r.stderr}`);
    const actual = decode(r.stdout);
    group.forEach((c, i) => {
      const { stdout, status } = actual[i];
      const check = compareOutputs(c, stdout, oracle[i].stdout);
      const matches = check.pass && status === "OK" && oracle[i].status === "OK";
      if (!matches || (baseline && baseline.get(c.name) !== "pass")) {
        fail++;
        console.error(c.name, "ERR", mode, status, oracle[i].status, check.detail,
          baseline?.get(c.name), "replay: node tools/corpus/corpus-ext.mjs --case", c.name, "--keep");
      } else {
        pass++;
        console.log(c.name, "OK", createHash("sha256").update(stdout).digest("hex").slice(0, 16), mode);
      }
    });
  }
}
try {
  for (const [i, group] of groups.entries()) await run(group, i);
  console.log(`PASS=${pass} FAIL=${fail} NOT-BUNDLED=${selected.length - eligible.length} seconds=${((performance.now() - start) / 1000).toFixed(3)}`);
  if (fail) process.exitCode = 1;
} finally {
  if (args.keep) console.log("kept", scratch);
  else rmSync(scratch, { force: true, recursive: true });
}
