#!/usr/bin/env node
// Deterministic GC collection-count & graph-size ratchet gate (zero wall-clock assertions).
// Runs tools/gc-pause/heap.ts under Node, Lith dev, and Lith --release with LITH_GC_TRACE=1 on a compact
// deterministic allocation schedule, asserting:
//   1. Exact live-census & checksum parity against Node (checked by tools/gc-pause/run.mjs).
//   2. Full GC count upper-bound (1 <= full <= 6) so threshold / exponential-growth regressions cannot trigger Full GC storms.
//   3. ZCT flush count upper-bound (1 <= zct <= 400) and walked graph node ceiling (max(objects) <= 300_000).
import { options } from "../lib/cli.mjs";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LITH = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const RUNNER = join(LITH, "tools/gc-pause/run.mjs");
const modes = options(process.argv.slice(2), ["modes"]).modes ?? "dev,release";

using work = mkdtempDisposableSync(join(tmpdir(), "lith-gc-gate-"));
const dir = work.path;
check: {
  const jsonPath = join(dir, "report.json");
  const r = spawnSync(
    process.execPath,
    [
      "--no-warnings",
      RUNNER,
      "--out",
      dir,
      "--modes",
      modes,
      "--json",
      jsonPath,
      "--",
      "docs=40000",
      "frames=16",
      "shot=65536",
      "pairs=200",
    ],
    { cwd: LITH, stdio: "inherit" },
  );
  if (r.status !== 0) {
    process.exitCode = r.status ?? 1; // not process.exit: `work` is removed on the way out
    break check;
  }
  const report = JSON.parse(readFileSync(jsonPath, "utf8"));
  for (const mode of modes.split(",").filter(Boolean)) {
    const entry = report[mode];
    assert.ok(entry && entry.gc, `missing GC report for mode=${mode}`);
    const { zct, full } = entry.gc;
    assert.ok(
      full.length >= 1 && full.length <= 6,
      `[${mode}] Full GC count out of deterministic budget [1..6]: got ${full.length}`,
    );
    assert.ok(
      zct.length >= 1 && zct.length <= 400,
      `[${mode}] ZCT flush count out of deterministic budget [1..400]: got ${zct.length}`,
    );
    const maxNodes = Math.max(...full.map((f) => f.objects));
    assert.ok(
      Number.isFinite(maxNodes) && maxNodes > 0 && maxNodes <= 300_000,
      `[${mode}] Full GC walked nodes out of deterministic budget (0..300000]: got ${maxNodes}`,
    );
    for (const f of full) {
      assert.ok(f.next > f.pressure, `[${mode}] Full GC next_full (${f.next}) must exceed bytes_before (${f.pressure})`);
    }
    console.log(
      `PASS  gc-count-gate (${mode}): full=${full.length} zct=${zct.length} max_nodes=${maxNodes}`,
    );
  }
}
