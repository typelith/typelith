#!/usr/bin/env node
// Runs the suites of tools/gates/catalogue.mjs, one after the other.
//
//   node tools/gates.mjs [--tier check|mr|daily|release]   check, without it: what compiles nothing, in seconds
//     --changed <base>    of mr only what the change since <base> concerns (tools/gates/scope.mjs)
//     --step <suite>      one suite, by its id; --shard <i>/<n>: the i-th of n equal parts of it
//     --files <test>…     single Node test files, each as its suite runs it
//     --explain [--json]  what would run and why, and runs nothing
//   node tools/gates.mjs --list | --discover               the catalogue | which suite has which test
//
// Exit code 1: something is red. 2: nothing is red, but something could not run, which is no pass; also a wrong option.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { admitGateStep } from "./gates/admission.mjs";
import { canSplit, inTier, missingOn, SUITES, suiteById, table } from "./gates/catalogue.mjs";
import { changedFiles } from "./gates/change.mjs";
import { childCpuSeconds, formatCost } from "./gates/cost.mjs";
import { laterThan, REPO_ROOT as root, select } from "./gates/scope.mjs";
import { parseShard } from "./gates/shard.mjs";
import { end } from "./lib/end.mjs";
import { capacity } from "./lib/joblock.mjs";

function parseOptions(argv) {
  const options = { tier: undefined };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (["--list", "--discover", "--explain", "--json"].includes(flag)) options[flag.slice(2)] = true;
    else if (["--tier", "--changed", "--step", "--shard"].includes(flag)) {
      const value = argv[++i];
      if (!value || value.startsWith("-")) return `${flag} needs a value`;
      options[flag.slice(2)] = value;
    } else if (flag === "--files") {
      options.files = argv.slice(i + 1);
      i = argv.length;
    } else return `unknown option ${flag}`;
  }
  const { tier, changed, step, shard, files, json, explain } = options;
  if (tier !== undefined && !["check", "mr", "daily", "release"].includes(tier)) return `no tier ${tier}`;
  if (changed && ["daily", "release"].includes(tier)) return `--tier ${tier} runs everything`;
  if (json && !explain) return "--json goes with --explain";
  if (files && (!files.length || changed || shard)) return "--files takes test files, and neither --changed nor --shard";
  const suite = step && suiteById(step);
  if (step && !suite) return `no suite ${step}: see --list`;
  options.tier ??= suite?.when ?? (files ? undefined : "check"); // that of the files, once their suites are known
  if (suite && !inTier(suite, options.tier)) return `--tier ${options.tier} does not have ${step}`;
  if (shard) {
    options.shard = parseShard(shard);
    if (!options.shard || !suite || !canSplit(suite)) return `--shard <i>/<n> goes with --step and a suite that can be split`;
  }
  return options;
}

const options = parseOptions(process.argv.slice(2));
if (typeof options === "string") {
  console.error(`gates: ${options}\n${readFileSync(import.meta.filename, "utf8").split("\n").slice(3, 11).map(line => line.slice(3)).join("\n")}`);
  await end(2);
}
let { tier } = options;
const { changed: changedBase, step, shard, explain, json } = options;
if (options.list) {
  console.log(table());
  await end(0);
}
// Only what these need is loaded: a change of the bodies of suites is none of how suites are started
const tests = () => import("./gates/test-files.mjs");
if (options.discover) {
  (await tests()).discover(root);
  await end(0);
}

let selection;
if (changedBase) {
  try {
    const { mergeBase, files } = changedFiles(root, changedBase);
    // what built.mjs found between the runtime of a base and of this checkout holds for that base only
    const verdict = process.env.LITH_BUILD_VERDICT ? JSON.parse(readFileSync(process.env.LITH_BUILD_VERDICT, "utf8")) : undefined;
    selection = select(files, { root, base: mergeBase, built: verdict?.base === mergeBase ? verdict : undefined });
    console.log(`--changed ${changedBase}: ${files.length} files since ${mergeBase.slice(0, 12)}${selection.all ? `; everything runs: ${selection.all}` : ""}`);
  } catch (error) {
    console.error(`gates --changed: cannot find what is changed: ${error.message}`);
    await end(2);
  }
}

// ---- What runs ----

const plan = (await tests()).nodePlan(root);
/** The test files of a suite that this run takes. */
const filesOf = suite => (plan[suite.id] ?? []).filter(file => named ? named.has(file) : !selection || selection.files.has(file));
let named;
try { named = options.files && (await tests()).selectedTests(root, options.files, plan); } catch (error) {
  console.error(`gates --files: ${error.message}`);
  await end(2);
}
if (named) {
  const theirs = SUITES.filter(suite => filesOf(suite).length > 0);
  tier ??= ["mr", "daily", "release"].find(tier => theirs.every(suite => inTier(suite, tier)));
  for (const suite of theirs) if (!inTier(suite, tier)) {
    console.error(`gates --files: ${filesOf(suite).join(", ")}: --tier ${tier} does not have ${suite.id}, --tier ${suite.when} does`);
    await end(2);
  }
}
const platform = `${{ darwin: "macos", win32: "windows" }[process.platform] ?? process.platform}-${process.arch}`;

/** Why this run leaves a suite out, or undefined. */
function leftOut(suite) {
  if (!inTier(suite, tier)) return `--tier ${suite.when}`;
  if (suite.needs.includes("windows") && process.platform !== "win32") return "runs only on Windows";
  if (named) return filesOf(suite).length ? undefined : "--files";
  if (suite.when !== "check" && selection && !selection.suites.has(suite.id)) return "reads nothing that changed";
}
const wanted = SUITES.filter(suite => (step ? suite.id === step : inTier(suite, tier)) && (!named || !leftOut(suite)));

const later = selection && !step ? laterThan(tier, selection).map(suite => ({ id: suite.id, tier: suite.when, why: selection.why.get(suite.id) ?? filesOf(suite).map(file => selection.why.get(file)).find(Boolean) })) : [];

if (explain && json) {
  const steps = wanted.map(suite => {
    const why = leftOut(suite), files = suite.tests && !suite.body ? filesOf(suite) : undefined;
    return { id: suite.id, run: why === undefined, why: why ?? selection?.why.get(suite.id) ?? files?.map(file => selection?.why.get(file)).find(Boolean), ...(files && { files, all: plan[suite.id] }) };
  });
  console.log(JSON.stringify({ tier, all: selection?.all, steps, later }));
  await end(0);
}
if (explain) {
  for (const suite of wanted) {
    const why = leftOut(suite), files = suite.tests ? filesOf(suite) : [], first = selection?.why.get(suite.id) ?? files.map(file => selection?.why.get(file)).find(Boolean);
    console.log(why === undefined ? `RUN   ${suite.id}${suite.tests ? ` (${files.length} of ${plan[suite.id].length} files)` : ""}${first ? `: ${first}` : ""}` : `SKIP  ${suite.id} (${why})`);
  }
  for (const { id, tier, why } of later) console.log(`LATER ${id} (only --tier ${tier}): ${why}`);
  await end(0);
}

// ---- The run ----

const budget = Number(process.env.LITH_MAX_JOBS || (tier === "check" ? 4 : Math.min(16, capacity ?? 4)));

/** Starts a suite as its row says. */
async function start(suite, lease) {
  const [{ prepare }, { atWidth, script }] = await Promise.all([import("./gates/suites/archives.mjs"), import("./gates/suites/shared.mjs")]);
  const { threads = 1, workers = threads } = lease;
  // one that asks for its cores itself does so once it knows that it can run, and builds what it needs after that
  const failed = suite.lease === "own" ? undefined : atWidth(budget, () => prepare(suite));
  if (failed) return failed;
  const { crates, packages } = selection && !selection.all ? selection : {};
  const context = { suite, tier, threads, workers, changedBase, crates, packages };
  if (suite.body) {
    const body = (await import(join(root, suite.body))).suites[suite.id];
    if (!body) throw Error(`${suite.body} has no ${suite.id}`);
    return body(context);
  }
  if (suite.tests) return (await import("./gates/suites/node.mjs")).runTests({ ...context, files: filesOf(suite), shard });
  /** Of the seeds 1 to n those of this shard. */
  const seeds = n => { const { index, count } = shard ?? { index: 1, count: 1 }; return `${Math.floor(n * (index - 1) / count) + 1}..${Math.floor(n * index / count)}`; };
  return script(suite.script, suite.args?.({ tier, threads, seeds, shard: shard && `${shard.index}/${shard.count}` }), suite.env);
}

async function timed(suite, index, all) {
  const requested = performance.now();
  // A suite that throws, or whose lease cannot be taken or given back, is red. The others and the summary still run
  let lease, r, started = requested, cpu;
  try {
    lease = admitGateStep(suite, budget);
    started = performance.now();
    cpu = childCpuSeconds();
    r = await start(suite, lease);
  } catch (error) {
    console.error(error);
    r = { ok: false, why: `it threw: ${error.message}` };
  }
  const cpuAfter = childCpuSeconds(), wallSeconds = (performance.now() - started) / 1000;
  try { lease?.release(); } catch (error) {
    console.error(error);
    r = { ...r, ok: false, notRun: false, why: `${r.ok ? "" : `${r.why}; `}returning the lease failed: ${error.message}` };
  }
  const result = { ...r, id: suite.id, admissionSeconds: (started - requested) / 1000, wallSeconds, cpuSeconds: cpu === undefined || cpuAfter === undefined ? undefined : cpuAfter - cpu };
  const state = result.ok ? "PASS" : result.notRun ? "NOT RUN" : "FAIL";
  // for the workflows, and for the times by which their jobs are planned (tools/ci/times.mjs)
  if (tier !== "check") console.log(`SUITE ${JSON.stringify({ id: suite.id, shard: shard ? `${shard.index}/${shard.count}` : "", state, seconds: Number(wallSeconds.toFixed(1)) })}`);
  if (tier !== "check") console.error(`[gates] ${new Date().toISOString()} ${index + 1}/${all} ${suite.id} ${formatCost(result)}`);
  return result;
}

/** Tests that did not run neither pass nor look as if they had. */
function notRunText(counts) {
  const kinds = [["platform not applicable", counts?.platform], ["missing environment", counts?.environment], ["missing browser", counts?.browser], ["benchmark run by hand", counts?.benchmark]].filter(([, count]) => count > 0);
  if (!kinds.length) return "";
  return `; NOT RUN ${kinds.reduce((sum, [, count]) => sum + count, 0)} tests (${kinds.map(kind => kind.join(" ")).join(", ")})${counts.files > 0 ? `, ${counts.files} files entirely not run` : ""}`;
}

const results = [];
for (const [index, suite] of wanted.entries()) {
  const why = leftOut(suite);
  results.push(why === undefined ? await timed(suite, index, wanted.length) : { id: suite.id, ok: true, leftOut: why });
}
console.log(`\ngate summary (tier=${tier}${step ? `, step=${step}` : ""}${named ? `, only the ${named.size} given files` : ""})`);
for (const r of results) {
  if (r.leftOut ?? (r.pathSkipped && r.why)) console.log(`NOT RUN (${r.leftOut ?? r.why})  ${r.id}`);
  else console.log(`${r.ok ? "PASS" : r.notRun ? "NOT RUN" : "FAIL"}  ${r.id}  ${formatCost(r)}${r.ok ? "" : ` (${r.why})`}${notRunText(r.notRunTests)}`);
}
if (!results.length) console.log("NOT RUN: nothing was chosen");
const failures = results.filter(r => !r.ok);
await end(failures.length ? failures.every(r => r.notRun) ? 2 : 1 : results.length ? 0 : 2);
