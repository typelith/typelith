#!/usr/bin/env node
// Seeded stress run of a Lapis app's window: does it hang, stutter, crash or grow.
//   node tools/ui-soak/soak.mjs --seed 1 --minutes 10 --idle 10 --out <dir> [--platform linux-x11|linux-wayland|macos|windows|android] -- <program> [args]
// Give the app demo data only: every button gets clicked (--avoid <regex> leaves targets out). --steps N ends by count, --replay <steps.jsonl>
// repeats a run, --disturb slow-clipboard,bus-restart,disk-full,db-locked adds failures of the desktop (disk-full needs --disk <MB>).
// --out gets report.json, steps.jsonl, series.jsonl and app.log. The exit code is not 0 after a hang, a crash or when nothing was drawn.
// <platform>.mjs holds what a platform needs.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { availableParallelism, loadavg } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

import { ERROR_LINE, frameOf, resources, spread } from "./metrics.mjs";
import { AVOID, random, step } from "./ops.mjs";

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    seed: { type: "string", default: "1" },
    minutes: { type: "string", default: "10" },
    idle: { type: "string", default: "0" },
    steps: { type: "string" },
    out: { type: "string", default: "ui-soak-out" },
    platform: { type: "string", default: "linux-x11" },
    replay: { type: "string" },
    avoid: { type: "string" },
    env: { type: "string", multiple: true, default: [] },
    "data-env": { type: "string", multiple: true, default: ["LITH_APP_DATA_DIR"] },
    "data-from": { type: "string" },
    ibus: { type: "string" },
    "no-tree": { type: "boolean", default: false },
    "no-gdb": { type: "boolean", default: false },
    "hang-ms": { type: "string", default: "2000" },
    disturb: { type: "string" },
    every: { type: "string", default: "40" },
    disk: { type: "string" },
    // macOS only (macos-drive.m)
    stacks: { type: "boolean", default: false },
    quiet: { type: "boolean", default: false },
    allocs: { type: "string" },
    "sandbox-profile": { type: "string" },
  },
});
const [program, ...args] = positionals;
if (!program) throw new Error("usage: node soak.mjs [options] -- <program> [args]");
const seed = Number(o.seed), hangMs = Number(o["hang-ms"]);
const out = resolve(o.out);
mkdirSync(out, { recursive: true });
const replay = o.replay ? readFileSync(o.replay, "utf8").trim().split("\n").map(l => JSON.parse(l)) : null;
const avoid = o.avoid ? new RegExp(AVOID.source + "|" + o.avoid, "i") : AVOID;

const frames = [], series = [], errors = [], history = [], opMs = [];
let stepNo = 0, phase = "start", started = Date.now();
const disturbances = o.disturb?.split(",") ?? [], every = Number(o.every);
if (disturbances.includes("disk-full") && !o.disk) throw new Error("disk-full needs --disk <MB>");
const stepsFile = join(out, "steps.jsonl");
writeFileSync(stepsFile, "");

/** One line of the app's output. */
function line(text) {
  const frame = frameOf(text);
  if (frame) return void frames.push({ ...frame, step: stepNo, phase });
  if (ERROR_LINE.test(text) && errors.length < 200) errors.push({ step: stepNo, text: text.slice(0, 400) });
}

const adapter = await import(o.platform.startsWith("linux-") ? "./linux.mjs" : "./" + o.platform + ".mjs");
const driver = await adapter.open({
  platform: o.platform, program: resolve(program), args, out, env: o.env, dataEnv: o["data-env"], dataFrom: o["data-from"],
  ibus: o.ibus, disk: o.disk, stacks: o.stacks, quiet: o.quiet, allocs: o.allocs, sandboxProfile: o["sandbox-profile"], tree: !o["no-tree"], gdb: !o["no-gdb"], hangMs, line,
});

const sample = () => {
  const s = driver.sample();
  if (s) series.push({ t: (Date.now() - started) / 1000, phase, ...s });
};
let failure = null;
const sampler = setInterval(sample, 1000);
const rng = random(seed);
try {
  await driver.ready();
  await sleep(3000);
  driver.settled();
  started = Date.now();
  series.length = 0;
  phase = "drive";
  const end = started + Number(o.minutes) * 60_000, limit = replay ? replay.length : Number(o.steps ?? Infinity);
  let targets = [];
  while (!driver.exited && !driver.stuck && stepNo < limit && (replay || Date.now() < end)) {
    let op = replay?.[stepNo];
    if (!op) {
      // The tree is read every third step: the steps in between also hit what has just gone away.
      if (stepNo % 3 === 0) targets = await driver.targets();
      op = step(rng, { ...driver.size(), targets }, { avoid, can: driver.can });
    }
    // Disturbances take turns, one every so many steps; a replayed list already has them.
    if (!replay && disturbances.length && stepNo % every === every - 1) {
      op = { kind: disturbances[Math.floor(stepNo / every) % disturbances.length], ms: 3000 };
    }
    stepNo++;
    history.push({ step: stepNo, at: +((Date.now() - started) / 1000).toFixed(1), ...op });
    if (history.length > 30) history.shift();
    appendFileSync(stepsFile, JSON.stringify(op) + "\n");
    const from = performance.now();
    await driver.perform(op);
    opMs.push(performance.now() - from);
    await sleep(60);
    if (stepNo % 100 === 0) console.log(`step ${stepNo} · ${frames.length} frames · ${series.at(-1)?.rssKB >> 10} MB`);
  }
  if (Number(o.idle) > 0 && !driver.exited && !driver.stuck) {
    // At rest: nothing is sent. The first seconds let what the last step started finish.
    await driver.rest();
    await sleep(5000);
    phase = "idle";
    await sleep(Number(o.idle) * 60_000);
  }
  sample();
} catch (e) {
  failure = String(e?.stack ?? e);
} finally {
  clearInterval(sampler);
}
const exited = driver.exited;
const stall = driver.stalls();
await driver.stop();

const of = p => frames.filter(f => f.phase === p);
const idle = series.filter(s => s.phase === "idle");
const report = {
  seed, platform: o.platform, program, args, steps: stepNo, tree: driver.treeSeen,
  // Timings on a loaded machine say little about the app.
  machine: { cores: availableParallelism(), load: loadavg().map(v => +v.toFixed(1)) },
  frames: { start: spread(of("start").map(f => f.ms)), drive: spread(of("drive").map(f => f.ms)) },
  slowestFrames: of("drive").sort((a, b) => b.ms - a.ms).slice(0, 5),
  uiThread: { busy: spread(stall.busy), longestUnresponsiveMs: Math.round(stall.longestMs), hangs: stall.hangs },
  memory: resources(series.filter(s => s.phase === "drive")),
  idle: idle.length ? { ...resources(idle), frames: of("idle").length } : undefined,
  exit: exited, errors: errors.slice(0, 20), errorCount: errors.length, failure,
};
const bad = [];
if (exited) bad.push("the app ended: " + JSON.stringify({ code: exited.code, signal: exited.signal }));
if (stall.hangs.length) bad.push(stall.hangs.length + " hang(s) over " + hangMs + " ms");
if (!of("drive").length && !exited) bad.push("nothing was drawn");
if (failure) bad.push("the run failed");
report.verdict = bad.length ? bad.join("; ") : "no hang, no crash";
writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
writeFileSync(join(out, "series.jsonl"), series.map(s => JSON.stringify(s)).join("\n"));
console.log(JSON.stringify({ ...report, uiThread: { ...report.uiThread, hangs: stall.hangs.length }, exit: exited && { code: exited.code, signal: exited.signal } }));
if (bad.length || errors.length) {
  console.log(`\nseed ${seed}; replay: --replay ${stepsFile}\nlast ${history.length} steps:`);
  for (const h of history) console.log("  " + JSON.stringify(h));
  for (const h of stall.hangs.slice(0, 3)) console.log(`\nhang at step ${h.step}, ${h.ms} ms\n${h.stack}`);
  if (exited?.stack) console.log("\n" + exited.stack);
}
console.log("\n" + report.verdict);
process.exitCode = bad.length ? 1 : 0;
