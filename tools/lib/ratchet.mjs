import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { median } from "./stats.mjs";

/** Reads the ratchet baseline: a missing file, target key or probe value returns error (the caller exits 2), never silently OK. */
export function loadRatchetBaseline(path, targetKey, probeIds) {
  const full = resolve(path);
  if (!existsSync(full)) return { error: `baseline file does not exist: ${full}; generate it with --update` };
  let raw;
  try { raw = JSON.parse(readFileSync(full, "utf8")); } catch (e) { return { error: `the baseline is not valid JSON: ${full} (${e.message})` }; }
  const map = raw?.targets?.[targetKey];
  if (map === undefined || map === null || typeof map !== "object") {
    return { error: `baseline ${full} is missing the current target key ${targetKey}; existing keys: ${Object.keys(raw?.targets ?? {}).join(", ") || "none"}` };
  }
  const absent = probeIds.filter((id) => !(Number.isSafeInteger(map[id]) && map[id] > 0));
  if (absent.length > 0) return { error: `baseline ${targetKey} is missing probe values: ${absent.join(", ")}` };
  return { map, raw };
}

export function tightenRatchet(previous, measured) {
  const next = { ...previous };
  for (const [id, n] of Object.entries(measured)) next[id] = Math.min(previous[id] ?? Infinity, n);
  return next;
}

export function ratchetResult(samples, baseline, thresholdPct) {
  const instructions = median(samples);
  if (baseline === undefined) return { instructions, status: "INIT" };
  const deltaPct = (instructions - baseline) * 100 / baseline;
  const status = deltaPct > thresholdPct ? `REGRESS(>+${thresholdPct}%)` : "OK";
  return { instructions, baseline, deltaPct, status };
}

/**
 * The count in `perf stat -x ,` output for `-e instructions:u`. A machine with two kinds of core prints one row a kind, the event
 * named after the core's PMU (`cpu_core/instructions/u`, `cpu_atom/instructions/u`); a program pinned to one core counts in one of
 * them and the other says `<not counted>`. Rows are never added up: the two kinds run the same program, but a program that moved
 * between them was measured by neither. undefined: no count, or more than one.
 */
export function parseInstructions(stat) {
  const counts = [];
  for (const line of stat.split("\n")) {
    const [value, , event] = line.split(",");
    if (event !== "instructions:u" && !/^[\w-]+\/instructions\/u$/.test(event ?? "")) continue;
    if (/^\d+$/.test(value) && Number(value) > 0) counts.push(Number(value));
  }
  return counts.length === 1 && Number.isSafeInteger(counts[0]) ? counts[0] : undefined;
}
