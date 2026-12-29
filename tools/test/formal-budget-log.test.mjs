// formal/budget.mjs log ordering and verdict record protocol.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { budgetRecord } from "../../formal/budget.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

test("budget preserves alternating stdout and stderr writes", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lith-budget-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "log");
  const r = spawnSync(process.execPath, ["formal/budget.mjs", "--budget-cpu", "60", "--log", log,
    "--", process.execPath, "-e", 'const {writeSync:w}=require("fs"); w(1,"first\\n"); w(2,"diagnostic\\n"); w(1,"second line\\n")'],
  { cwd: root, encoding: "utf8" });
  assert.equal(r.status, process.platform === "linux" ? 0 : 11);
  assert.equal(readFileSync(log, "utf8"), "first\ndiagnostic\nsecond line\n");
});

test("budget protocol tolerates explanation changes and rejects wrong units or inconsistent verdicts", () => {
  const sample = { kind: "cold-build", unit: "cpu-seconds", cpuSeconds: 1, budgetCpu: 2, load1: 0,
    cores: 1, loadMax: 1, verdict: "PASS", why: "changed wording" };
  assert.equal(budgetRecord(JSON.stringify(sample)).verdict, "PASS");
  for (const fault of [{ unit: "ms" }, { cpuSeconds: 3 }, { verdict: "UNKNOWN" }]) {
    assert.throws(() => budgetRecord(JSON.stringify({ ...sample, ...fault })));
  }
});
