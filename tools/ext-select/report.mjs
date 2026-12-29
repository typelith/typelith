// Combine an initial run and its blocked-only diagnostics for reporting.
// Never feeds pass results back into a test run.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { out } from "./sources.mjs";

const [suite, ...paths] = process.argv.slice(2);
if (!paths.length || !["test262", "ts-conformance"].includes(suite)) throw Error("expected suite report.json [blocked.json ...]");
const rows = new Map();
const seconds = [];
for (const [n, path] of paths.entries()) {
  const report = JSON.parse(readFileSync(path));
  seconds.push(report.seconds);
  for (const row of report.reports) {
    const key = row.mode + "/" + row.id;
    const prev = rows.get(key);
    if (n ? !prev?.category.endsWith("-shard") : prev) throw Error("invalid retry or duplicate: " + key);
    rows.set(key, row);
  }
}
const counts = new Map();
const excluded = JSON.parse(readFileSync(join(out, suite === "test262" ? "excluded.json" : "strict-excluded.json")));
const excludedCounts = Object.groupBy(Object.keys(excluded), id => id.split("/").slice(0, suite === "test262" ? 2 : 1).join("/"));
const failures = {};
for (const r of rows.values()) {
  const dir = r.kind + " " + r.id.split("/").slice(0, suite === "test262" ? 2 : 1).join("/");
  const skipped = r.category.endsWith("-shard");
  const column = r.category === "pass" ? 0 : skipped ? 2 : 1;
  for (const name of [dir, r.kind + " TOTAL"]) {
    if (!counts.has(name)) counts.set(name, { dev: [0, 0, 0], release: [0, 0, 0] });
    counts.get(name)[r.mode][column]++;
  }
  if (column) {
    const category = r.category === "compile" ? /error (TSS?\d+)/.exec(r.detail)?.[1] ?? "compile" : r.category;
    (failures[category] ??= []).push([r.mode, r.id, r.detail]);
  }
}
writeFileSync(join(out, suite + "-findings.json"), JSON.stringify(failures, null, 1));
console.log("# " + suite + "");
console.log("\nNode 26.12.1 · seconds taken by the first run and later reruns of blocked cases " + seconds.map(s => s.toFixed(2)).join(" / "));
console.log("\nEach column is PASS / FAIL / SKIP. SKIP means a case that could not be judged on its own after its shard failed. Negative cases are judged once by the real Lith frontend and counted once for dev and once for release.\n");
const unique = new Set([...rows.values()].map(r => r.id));
const runs = Object.fromEntries(["dev", "release"].map(m => [m, [...rows.values()].filter(r => r.mode === m).length]));
console.log(`unique files ${unique.size} (positive ${new Set([...rows.values()].filter(r => r.kind === "positive").map(r => r.id)).size}, negative and probe ${new Set([...rows.values()].filter(r => r.kind === "negative").map(r => r.id)).size}); runs dev ${runs.dev} / release ${runs.release} (once per file per mode, total ${runs.dev + runs.release}).\n`);
console.log("|directory|dev|release|\n|---|---:|---:|");
for (const name of [...counts.keys()].sort()) {
  const c = counts.get(name);
  console.log("|" + name + "|" + c.dev.join(" / ") + "|" + c.release.join(" / ") + "|");
}
console.log("\nexcluded at selection: " + Object.keys(excluded).length + " items, not counted as execution SKIP. Directories with selected cases follow.\n");
console.log("|directory|excluded|\n|---|---:|");
const dirs = new Set([...counts.keys()].map(k => k.split(" ")[1]));
for (const name of Object.keys(excludedCounts).sort()) if (dirs.has(name))
  console.log("|" + name + "|" + excludedCounts[name].length + "|");
console.log("\nfailures of both modes by category (including blocked items)\n");
console.log("|cause|count|\n|---|---:|");
for (const [category, entries] of Object.entries(failures).sort((a, b) => b[1].length - a[1].length))
  console.log("|" + category + "|" + entries.length + "|");
