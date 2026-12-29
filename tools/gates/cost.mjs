// The cost of each step of gates.mjs: wall time and child process CPU time.

import { readFileSync } from "node:fs";

/**
 * CPU seconds accumulated by reaped child processes (including descendants they reaped): on Linux cutime + cstime of /proc/self/stat (in clock ticks,
 * USER_HZ is fixed at 100 on Linux). Other platforms have no such number and get undefined (the summary omits CPU rather than substituting another number).
 */
export function childCpuSeconds() {
  return childCpuSecondsOf(readProcStat());
}

/** cutime + cstime (seconds) of one /proc/<pid>/stat line; undefined without text or when the fields cannot be read. */
export function childCpuSecondsOf(statText) {
  if (statText === undefined) return undefined;
  // field 2, comm, is parenthesized and may contain spaces: count from the last ")"; cutime / cstime are fields 16 and 17 (1-based), the 14th and 15th after it
  const rest = statText.slice(statText.lastIndexOf(")") + 2).split(" ");
  const cutime = Number(rest[13]);
  const cstime = Number(rest[14]);
  if (!Number.isFinite(cutime) || !Number.isFinite(cstime)) return undefined;
  return (cutime + cstime) / 100;
}

function readProcStat() {
  if (process.platform !== "linux") return undefined;
  try {
    return readFileSync("/proc/self/stat", "utf8");
  } catch {
    return undefined;
  }
}

/** The cost in a summary line: `12.3 s` or `12.3 s (CPU 40.1 s)`. */
export function formatCost(r) {
  const wall = `${r.wallSeconds.toFixed(1)} s`;
  const cpu = r.cpuSeconds === undefined ? "" : ` (CPU ${r.cpuSeconds.toFixed(1)} s)`;
  const admission = r.admissionSeconds === undefined ? "" : ` + admission ${r.admissionSeconds.toFixed(1)} s`;
  return wall + cpu + admission;
}
