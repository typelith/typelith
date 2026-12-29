// formal/budget.mjs: the decision logic of the cold lake build budget (CPU time, not wall-clock time) and its mapping to the gate result.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { EXIT, childCpuSecondsOf, gateResultOf, judge } from "../../../formal/budget.mjs";

const BUDGET = fileURLToPath(new URL("../../../formal/budget.mjs", import.meta.url));

test("judge: within the CPU budget is PASS whatever the load or the wall time", () => {
  assert.equal(judge({ cpuSeconds: 195, budgetCpu: 400, load1: 5, cores: 96 }).verdict, "PASS");
  assert.equal(judge({ cpuSeconds: 399.9, budgetCpu: 400, load1: 280, cores: 12 }).verdict, "PASS", "loaded and within budget is within budget");
  assert.equal(judge({ cpuSeconds: 400, budgetCpu: 400, load1: 1, cores: 12 }).verdict, "PASS", "the budget itself is inclusive");
});

test("judge: over budget is FAIL on a quiet box and NOT-RUN (never PASS) on a loaded one", () => {
  assert.equal(judge({ cpuSeconds: 500, budgetCpu: 400, load1: 3, cores: 12 }).verdict, "FAIL");
  const loaded = judge({ cpuSeconds: 500, budgetCpu: 400, load1: 150, cores: 12 });
  assert.equal(loaded.verdict, "NOT-RUN");
  assert.match(loaded.why, /loaded/);
  assert.equal(judge({ cpuSeconds: 500, budgetCpu: 400, load1: 13, cores: 12 }).verdict, "NOT-RUN", "load above the core count is loaded");
  assert.equal(judge({ cpuSeconds: 500, budgetCpu: 400, load1: 12, cores: 12 }).verdict, "FAIL", "load equal to the core count is not");
  assert.equal(judge({ cpuSeconds: 500, budgetCpu: 400, load1: 20, cores: 12, loadMax: 2 }).verdict, "FAIL", "--load-max scales the threshold");
});

test("judge: no CPU accounting is NOT-RUN, and a non-positive budget is an error", () => {
  assert.equal(judge({ cpuSeconds: undefined, budgetCpu: 400, load1: 0, cores: 4 }).verdict, "NOT-RUN");
  assert.throws(() => judge({ cpuSeconds: 1, budgetCpu: 0, load1: 0, cores: 4 }), /positive/);
});

test("childCpuSecondsOf reads cutime + cstime and survives a comm with spaces and parentheses", () => {
  const fields = Array.from({ length: 52 }, (_, i) => String(i + 1));
  fields[15] = "300"; // cutime (field 16)
  fields[16] = "150"; // cstime (field 17)
  const text = `1234 (node (a b)) S ${fields.slice(3).join(" ")}`;
  assert.equal(childCpuSecondsOf(text), 4.5);
  assert.equal(childCpuSecondsOf(undefined), undefined);
  assert.equal(childCpuSecondsOf("garbage"), undefined);
});

test("gateResultOf: only exit 0 is ok; exit 2 is NOT RUN and red; anything else is FAIL", () => {
  assert.deepEqual(gateResultOf(0), { ok: true, why: "exit code 0" });
  const notRun = gateResultOf(2);
  assert.equal(notRun.ok, false);
  assert.equal(notRun.notRun, true);
  assert.equal(gateResultOf(1).notRun, undefined);
  assert.equal(gateResultOf(1).ok, false);
  assert.equal(gateResultOf(null).ok, false);
});

test("budget.mjs CLI: a succeeding command prints one verdict line and exits with its code; a failing command is not a verdict", () => {
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-budget-"));
  const dir = tmp.path;
  const log = join(dir, "build.log");
  const ok = spawnSync(process.execPath, [BUDGET, "--budget-cpu", "100000", "--log", log, "--", process.execPath, "-e", "console.log('built')"], { encoding: "utf8" });
  if (process.platform === "linux") {
    assert.equal(ok.status, EXIT.PASS, ok.stdout + ok.stderr);
    assert.equal(JSON.parse(ok.stdout).verdict, "PASS");
  } else {
    assert.equal(ok.status, EXIT["NOT-RUN"], "no CPU accounting off Linux: NOT-RUN, not PASS");
    assert.equal(JSON.parse(ok.stdout).verdict, "NOT-RUN");
  }
  assert.match(readFileSync(log, "utf8"), /built/);

  // Over budget: busy-loop for a moment against a 0.001 s budget. On a loaded test box that is NOT-RUN, on a quiet one FAIL; never PASS.
  const burn = "const t=Date.now();while(Date.now()-t<300);";
  const over = spawnSync(process.execPath, [BUDGET, "--budget-cpu", "0.001", "--log", log, "--", process.execPath, "-e", burn], { encoding: "utf8" });
  assert.ok(over.status === EXIT.FAIL || over.status === EXIT["NOT-RUN"], `over budget must not pass: ${over.status} ${over.stdout}`);

  const failing = spawnSync(process.execPath, [BUDGET, "--budget-cpu", "100000", "--log", log, "--", process.execPath, "-e", "process.exit(10)"], { encoding: "utf8" });
  assert.equal(failing.status, 1, "a build failing with a code that collides with a verdict code is mapped to 1");
  const failing7 = spawnSync(process.execPath, [BUDGET, "--budget-cpu", "100000", "--log", log, "--", process.execPath, "-e", "process.exit(7)"], { encoding: "utf8" });
  assert.equal(failing7.status, 7);
  const usage = spawnSync(process.execPath, [BUDGET, "--", "true"], { encoding: "utf8" });
  assert.equal(usage.status, 2);
});

test("rustProduction strips inline #[cfg(test)] / #[test] items without truncating later production functions", async () => {
  const { rustProduction, rustBody } = await import("../../../formal/gc-consumers.mjs");
  const sample = `
    pub fn before() -> u32 { 1 }
    #[cfg(test)]
    fn test_helper() -> u32 { 99 }
    #[test]
    #[should_panic]
    fn unit_case() { assert_eq!(test_helper(), 0); }
    #[cfg(test)]
    mod inline_tests;
    pub fn after() -> u32 { before() + 2 }
  `;
  const prod = rustProduction(sample);
  assert.equal(rustBody(prod, "test_helper"), "");
  assert.equal(rustBody(prod, "unit_case"), "");
  assert.match(rustBody(prod, "after"), /before\(\)\s*\+\s*2/);
});

test("formal/consumers.mjs rejects non-call function value references and re-exports", async () => {
  const { writeFileSync } = await import("node:fs");
  const ts = await import("../../../tools/lib/typescript.mjs");
  const { productionEdges } = await import("../../../formal/consumers.mjs");
  using tmp = mkdtempDisposableSync(join(tmpdir(), "lith-consumers-"));
  const dir = tmp.path;
  writeFileSync(join(dir, "gen.ts"), "export function kernel(x: number): number { return x + 1; }\n");
  writeFileSync(join(dir, "use.ts"), [
    'import { kernel } from "./gen.ts";',
    "export function run(v: number): number { const f = kernel; return kernel(v) + f(1); }",
    'export { kernel } from "./gen.ts";',
  ].join("\n"));
  const issues = productionEdges(ts, dir, ["gen.ts", "use.ts"], { "gen.ts": { "use.ts": "kernel" } });
  assert.ok(issues.some((m) => m.includes("Unreviewed function value reference: use.ts -> gen.ts#kernel")), issues.join("\n"));
  assert.ok(issues.some((m) => m.includes("Unregistered production re-export: use.ts -> gen.ts#kernel")), issues.join("\n"));
});
