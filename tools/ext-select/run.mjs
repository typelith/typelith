// This uses the runner's project (--case) path: each project is an ESM
// shard, not a script eligible for another layer of closure bundling.
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { shards } from "../corpus/shard-bundler.mjs";
import { admit } from "../lib/joblock.mjs";
import { subset } from "./subset.mjs";
import { negatives } from "./negative.mjs";
import { asyncEntry, needsOwnGraph } from "./modules.mjs";
import { oracle, execute } from "./oracle.mjs";
import { root, out } from "./sources.mjs";

const str = { type: "string" };
const { values: args } = parseArgs({ options: { suite: str, mode: str, jobs: str, case: str,
  blocked: str, size: str, runtime: { type: "boolean" }, keep: { type: "boolean" }, node: { type: "boolean" } } });
const suite = args.suite;
const is262 = suite === "test262";
const modes = args.node ? ["node"] : (args.mode ?? "dev,release").split(",");
if ((!is262 && suite !== "ts-conformance") || (!args.node && modes.some(m => !["dev", "release"].includes(m))))
  throw Error("--suite test262|ts-conformance [--mode dev,release] [--case upstream/path]");
const { workers } = admit({ workers: Number(args.jobs ?? 4), threads: 1 });
const read = key => JSON.parse(readFileSync(join(out, key + ".json")));
if (args.runtime && (!args.blocked || !is262)) throw Error("--runtime requires test262 --blocked <report>");
if (args.blocked && (args.case || args.node)) throw Error("--blocked is a separate diagnostic run");
const blocked = args.blocked && JSON.parse(readFileSync(args.blocked)).reports.filter(r =>
  args.runtime ? ["runner-shard", "runtime-shard"].includes(r.category) : r.category.endsWith("-shard"));
const wanted = blocked && new Set(blocked.map(r => r.mode + "/" + r.id));
const targets = blocked && new Set(blocked.filter(r => modes.includes(r.mode)).map(r => r.id));
const filter = ([id]) => (!args.case || id === args.case) && (!targets || targets.has(id));
const cases = read(is262 ? "selected" : "strict").filter(filter);
const negative = is262 && !args.node ? read("negative").filter(filter) : [];
const start = performance.now();
const probes = is262 && !args.node ? await subset(filter) : [];
if (!cases.length && !negative.length && !probes.length) throw Error("no matching case");
const reports = [];
function record(mode, id, category, detail = "", kind = "positive") {
  reports.push({ mode, id, kind, category, detail });
  if (category !== "pass") console.error(mode, kind, category, id, detail.slice(0, 180));
}
const dir = join(root, "tests/ext", suite, "generated");
mkdirSync(dir, { recursive: true });
// Cluster similar scripts so a syntax failure in a complex fixture
// cannot mask a shard of unrelated simple expressions.
function rank([, c]) {
  if (!is262) return Object.keys(c).length > 1 ? 0 : 1;
  if (c.async) return 5;
  if (/\b(class|function|yield|using|await|this)\b|=>/.test(c.body)) return 4;
  if (/\b(let|const|var|for|if)\b/.test(c.body)) return 3;
  if (/Temporal|Date|Iterator|Atomics/.test(c.body)) return 2;
  return 1;
}
const size = Number(args.size ?? 250);
if (!Number.isSafeInteger(size) || size < 1 || size > 250) throw Error("--size must be 1..250");
const batches = shards(cases.sort((a, b) => rank(a) - rank(b))).flatMap(group =>
  Array.from({ length: Math.ceil(group.length / size) }, (_, i) => group.slice(i * size, (i + 1) * size)));
const groups = !is262 || args.node ? batches : batches.flatMap(group => {
  const shared = [], isolated = [];
  for (const pair of group) {
    if (needsOwnGraph(pair[1])) isolated.push([pair]);
    else shared.push(pair);
  }
  return shared.length ? [shared, ...isolated] : isolated;
});
// Independent files are counted once; runs are files x modes. Negatives and probes are judged once by the front end
// (shared by dev and release) and recorded under each mode, so the two numbers must never be confused.
const files = new Set([...cases.map(([id]) => id), ...negative.map(([id]) => id), ...probes.map(r => r.id)]);
console.log(suite, "positive", cases.length, "negative", negative.length, "probes", probes.length, "unique files", files.size,
  "modes", modes.join("+"), "runs", files.size * modes.length, "shards", groups.length);
for (const r of [...probes, ...(negative.length ? await negatives(negative, workers) : [])])
  for (const mode of modes) record(mode, r.id, r.category, r.code, "negative");

async function run(group, number) {
  const slug = args.case ? "single" : (args.runtime ? "runtime-" : blocked ? "retry-" : "shard-") +
    (args.size ? size + "-" : "") + number;
  const project = join(dir, slug);
  const modules = join(project, ".inputs");
  rmSync(project, { recursive: true, force: true });
  mkdirSync(modules, { recursive: true });
  const refs = await oracle(modules, group);
  // A native exception aborts an ESM graph. During focused diagnosis only,
  // report each throwing synchronous case and rethrow the failures together.
  // Survivors still have to pass a fresh runner comparison.
  if (args.runtime) writeFileSync(join(modules, "errors.ts"), "export const errors: string[] = [];\n");
  const parts = new Map();
  const entries = new Map();
  const ids = new Map();
  for (const [i, { imports, stdout, error }] of refs) {
    const id = group[i][0];
    if (error || args.node) {
      for (const mode of modes) if (!wanted || wanted.has(mode + "/" + id)) record(mode, id, error ? "reference" : "pass", error);
      continue;
    }
    ids.set(i, id);
    const c = group[i][1];
    if (args.runtime && !c.async) {
      const file = join(modules, String(i), "case.ts");
      const text = readFileSync(file, "utf8");
      if (!text.endsWith(c.body)) throw Error("missing test body");
      writeFileSync(file, text.slice(0, -c.body.length) + '\nimport { errors as $failures } from "../errors.js";\ntry {\n' +
        c.body + '\n} catch (e) { $failures.push("D78FAIL-' + i + ' " + (e instanceof Error ? e.message : typeof e)); }\n');
    }
    const marker = "CASE " + id;
    const frame = "\nconsole.log(" + JSON.stringify(marker) + ");\n";
    if (c.async && is262) {
      entries.set(i, asyncEntry(i, `./.inputs/${i}/case.js`) + frame);
    } else {
      writeFileSync(join(modules, "entry-" + i + ".ts"), imports + frame);
      entries.set(i, `import "./.inputs/entry-${i}.js";`);
    }
    parts.set(i, stdout + marker + "\n");
  }
  if (!ids.size) return;
  for (const mode of modes) {
    const todo = new Map([...ids].filter(([, id]) => !wanted || wanted.has(mode + "/" + id)));
    if (todo.size) await attempt(mode, todo, "0");
  }
  async function attempt(mode, ids, step) {
    const order = [...ids.keys()];
    let source = order.map(i => entries.get(i)).join("\n");
    if (args.runtime) source += '\nimport { errors } from "./.inputs/errors.js";\nif (errors.length) throw new Error(errors.join("\\n"));\n';
    writeFileSync(join(project, "main.ts"), source);
    writeFileSync(join(project, "main.expected"), order.map(i => parts.get(i)).join(""));
    writeFileSync(join(project, "cases-" + mode + "-" + step + ".json"), JSON.stringify([...ids]));
    const argv = ["tools/corpus/corpus-ext.mjs", "--case", suite + "/generated/" + slug, "--mode", mode, "--jobs", "1"];
    if (args.keep) argv.push("--keep");
    const t = performance.now();
    try {
      const r = await execute(process.execPath, argv, { cwd: root, maxBuffer: 64 << 20, timeout: 720000 });
      if (!r.stdout.includes("PASS=1 FAIL=0")) throw Error("incomplete runner summary: " + r.stdout);
      for (const id of ids.values()) record(mode, id, "pass");
      if (args.keep) console.log(r.stdout);
    } catch (e) {
      const log = [e.message, e.stdout, e.stderr].join("\n");
      writeFileSync(join(project, mode + "-" + step + ".log"), log);
      console.error(mode, slug, log.slice(0, 450));
      const failed = new Map();
      if (args.runtime && /Error: exit 1: Uncaught Error: D78FAIL-/.test(e.stderr)) {
        for (const [, index, message] of e.stderr.matchAll(/D78FAIL-(\d+) ([^\n]*)/g)) {
          if (ids.has(+index)) failed.set(+index, message);
        }
      }
      for (const line of log.split("\n")) {
        const index = /\.inputs\/(\d+)\//.exec(line)?.[1];
        if (index !== undefined && ids.has(+index) && /error TS/.test(line)) failed.set(+index, line);
      }
      const category = /Node exited|transpile error/.test(log) ? "node-shard" :
        /Error: exit (1|SIG)/.test(log) ? "runtime-shard" : /\bICE\b/.test(log) ? "ice-shard" :
        /build exited/.test(log) ? "compile-shard" : / ERR /.test(log) ? "mismatch-shard" : "runner-shard";
      for (const [i, line] of failed) {
        record(mode, ids.get(i), /error TS/.test(line) ? "compile" : "runtime", line);
        ids.delete(i);
      }
      // A diagnosed input never runs twice. Retry only the neighbours
      // still blocked by that diagnostic, or bisect an unlocalized failure.
      if (ids.size && failed.size) await attempt(mode, ids, step + "r");
      else if (ids.size > 1 && step.length < 6 && category !== "runner-shard") {
        const half = Math.floor(ids.size / 2);
        await attempt(mode, new Map([...ids].slice(0, half)), step + "a");
        await attempt(mode, new Map([...ids].slice(half)), step + "b");
      } else {
        for (const id of ids.values()) record(mode, id, ids.size === 1 ? category.replace("-shard", "") : category, slug + "-" + step);
      }
    }
    console.log(mode, slug, "ms", Math.round(performance.now() - t));
  }
}
const queue = groups.entries();
await Promise.all(Array.from({ length: workers }, async () => {
  for (const [i, group] of queue) await run(group, i);
}));
if (reports.length !== (blocked ? blocked.filter(r => modes.includes(r.mode)).length : modes.length * (cases.length + negative.length + probes.length))) throw Error("lost cases");
const counts = {};
for (const r of reports) {
  const dir = r.id.split("/").slice(0, is262 ? 2 : 1).join("/");
  const key = [r.mode, r.kind, dir].join(" ");
  const bucket = counts[key] ??= { pass: 0, fail: 0, skip: 0 };
  bucket[r.category === "pass" ? "pass" : r.category.endsWith("-shard") ? "skip" : "fail"]++;
}
const report = { seconds: (performance.now() - start) / 1000, files: { unique: files.size, positive: cases.length, negative: negative.length, probes: probes.length },
  runs: Object.fromEntries(modes.map(m => [m, reports.filter(r => r.mode === m).length])), counts, reports };
writeFileSync(join(out, suite + (args.case ? "-single" : args.runtime ? "-runtime" : blocked ? "-retry" : "") + (args.size ? "-" + size : "") + "-" + modes.join("-") + ".json"), JSON.stringify(report));
for (const key of Object.keys(counts).sort()) console.log(key, counts[key]);
console.log("seconds", report.seconds, "categories", Object.fromEntries(
  Object.entries(Object.groupBy(reports, r => r.category)).map(([k, rows]) => [k, rows.length])));
if (reports.some(r => r.category !== "pass")) process.exitCode = 1;
