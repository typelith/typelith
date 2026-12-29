#!/usr/bin/env node
// The cold-build budget of formal/check.sh, judged on CPU time, not wall-clock time.
//
// Wall-clock time of a cold `lake build` depends on the load of the machine and says nothing about the proofs. The CPU time of the build's process tree (user + sys of
// every process the build waited for) is what the build costs; contention inflates it only a little. The budget
// is never raised to make a slow machine pass.
//
//   node budget.mjs --budget-cpu <seconds> [--log <file>] [--load-max <loadavg per core>] -- <command...>
//
// Runs the command (its stdout and stderr go to --log, default inherited), then prints one verdict line and exits:
//   0   the command succeeded and its CPU time is within budget          (PASS)
//   10  the command succeeded and its CPU time is over budget on a box that was not loaded  (FAIL)
//   11  the command succeeded but the budget could not be judged: no CPU accounting on this platform, or over budget while the box was
//       loaded (inflated CPU time is not evidence of a regression)        (NOT-RUN: never reported as PASS)
//   else the command's own failure (10 and 11 are mapped to 1)
// A PASS is trusted under load: contention only inflates the CPU time, so a loaded box that is still within budget is within budget.

import { spawnSync } from "node:child_process";
import { loadavg, availableParallelism } from "node:os";
import { closeSync, openSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** cutime + cstime (seconds) from the text of /proc/self/stat; undefined when it cannot be read (not Linux). Linux USER_HZ is 100. */
export function childCpuSecondsOf(statText) {
  if (statText === undefined) return undefined;
  const rest = statText.slice(statText.lastIndexOf(")") + 2).split(" ");
  const cutime = Number(rest[13]);
  const cstime = Number(rest[14]);
  if (!Number.isFinite(cutime) || !Number.isFinite(cstime)) return undefined;
  return (cutime + cstime) / 100;
}

/**
 * The verdict of the budget check, a pure function of what was measured.
 *   cpuSeconds     CPU seconds of the build's process tree, or undefined when the platform has no accounting
 *   budgetCpu      the CPU budget in seconds
 *   load1, cores   the 1-minute load average at the end of the build and the core count (a box with load1 > loadMax * cores is loaded)
 */
export function judge({ cpuSeconds, budgetCpu, load1, cores, loadMax = 1 }) {
  if (!(budgetCpu > 0)) throw new Error(`budget must be positive, got ${budgetCpu}`);
  if (cpuSeconds === undefined) return { verdict: "NOT-RUN", why: "no CPU time accounting on this platform (needs /proc/self/stat)" };
  if (cpuSeconds <= budgetCpu) return { verdict: "PASS", why: `${cpuSeconds.toFixed(1)} s CPU within ${budgetCpu} s` };
  const loaded = load1 > loadMax * cores;
  if (loaded) {
    return { verdict: "NOT-RUN", why: `${cpuSeconds.toFixed(1)} s CPU is over the ${budgetCpu} s budget but the box is loaded (load ${load1.toFixed(0)} on ${cores} cores): inconclusive, re-run on a quiet box` };
  }
  return { verdict: "FAIL", why: `${cpuSeconds.toFixed(1)} s CPU is over the ${budgetCpu} s budget on a box that is not loaded (load ${load1.toFixed(0)} on ${cores} cores)` };
}

export const EXIT = { PASS: 0, FAIL: 10, "NOT-RUN": 11 };

/** check.sh's own exit code → the gate result: 0 green; 2 every check passed but the budget could not be judged (NOT-RUN, the gate stays red); else FAIL. */
export function gateResultOf(status) {
  if (status === 0) return { ok: true, why: "exit code 0" };
  if (status === 2) return { ok: false, notRun: true, why: "the cold-build CPU budget could not be judged (the box is loaded, so exceeding it is not evidence): re-run on a quiet box; all other checks passed" };
  return { ok: false, why: `exit code ${status}` };
}

function parseArgs(argv) {
  const o = { budgetCpu: undefined, log: undefined, loadMax: 1, command: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { o.command = argv.slice(i + 1); break; }
    const val = () => { const v = argv[++i]; if (v === undefined) throw new Error(`${a} needs a value`); return v; };
    if (a === "--budget-cpu") o.budgetCpu = Number(val());
    else if (a === "--log") o.log = val();
    else if (a === "--load-max") o.loadMax = Number(val());
    else throw new Error(`unknown argument ${a}`);
  }
  if (!Number.isFinite(o.budgetCpu) || !(o.budgetCpu > 0)) throw new Error("--budget-cpu <seconds> is required and must be positive");
  if (o.command.length === 0) throw new Error("no command after --");
  return o;
}

function main() {
  const o = parseArgs(process.argv.slice(2));
  const readStat = () => {
    try { return process.platform === "linux" ? readFileSync("/proc/self/stat", "utf8") : undefined; } catch { return undefined; }
  };
  const cpu0 = childCpuSecondsOf(readStat());
  const t0 = performance.now();
  const fd = o.log === undefined ? undefined : openSync(o.log, "w");
  let r;
  try {
    r = spawnSync(o.command[0], o.command.slice(1), { stdio: fd === undefined ? "inherit" : ["ignore", fd, fd] });
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const wall = (performance.now() - t0) / 1000;
  const cpu1 = childCpuSecondsOf(readStat());
  if (r.error || r.status !== 0) {
    console.log(`${o.command.join(" ")}: failed (${r.error ? r.error.message : `exit ${r.status}`}) after ${wall.toFixed(1)} s`);
    process.exit(r.status === null || r.status === 0 || r.status === EXIT.FAIL || r.status === EXIT["NOT-RUN"] ? 1 : r.status);
  }
  const cpuSeconds = cpu0 === undefined || cpu1 === undefined ? undefined : cpu1 - cpu0;
  const sample = { cpuSeconds, budgetCpu: o.budgetCpu, load1: loadavg()[0], cores: availableParallelism(), loadMax: o.loadMax };
  const { verdict, why } = judge(sample);
  console.log(JSON.stringify({ kind: "cold-build", unit: "cpu-seconds", ...sample, verdict, why, wallSeconds: wall }));
  process.exitCode = EXIT[verdict];
}

export function budgetRecord(stdout) {
  const records = [];
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    const row = JSON.parse(line);
    if (row.kind === "cold-build") records.push(row);
  }
  const [r] = records;
  if (records.length !== 1 || r.unit !== "cpu-seconds" ||
      ![r.budgetCpu, r.load1, r.cores, r.loadMax].every(Number.isFinite) ||
      r.cores < 1 || r.load1 < 0 || r.loadMax < 0 ||
      (r.cpuSeconds !== undefined && (!Number.isFinite(r.cpuSeconds) || r.cpuSeconds < 0)) ||
      judge(r).verdict !== r.verdict) throw Error("invalid CPU budget verdict");
  return r;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { main(); } catch (e) { console.error(`budget.mjs: ${e.message}`); process.exit(2); }
}
