// Consolidated offline inspector & resident-gateway E2E suite.
//   node tools/inspector/inspector-e2e.mjs [--jobs <files at once>]
// Runs every independent case even on failure so CI reports all regressions in one pass.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { rustTriple } from "../../packages/compiler/src/driver/project/prefix.ts";
import { nativeLith } from "../lib/native-lith.mjs";
import { runNodeFiles } from "../gates/node-files.mjs";
import { nodePlan } from "../gates/test-files.mjs";
import { options } from "../lib/cli.mjs";

/** Runs the suite, `jobs` files at once; the result is that of runNodeFiles. */
export function inspectorSuite(jobs) {
  const root = resolve(import.meta.dirname, "../..");
  // The gate assembles inspect-archive in a separate process. Share its prefix across all cases.
  const home = process.env.LITH_HOME ?? resolve(root, "out/toolchain", rustTriple(process.platform, process.arch));
  const env = { LITH_HOME: home, LITH_INSPECT_E2E: "1" };
  // With an empty cache the first program of every file compiles the same std (68-75 s against 25 s after this), and the
  // files that start together do it side by side, inside the time limits of their first cases. One small program compiles it once.
  const warm = mkdtempSync(join(tmpdir(), "lith-inspector-warm-"));
  try {
    writeFileSync(join(warm, "package.json"), '{"name":"warm","type":"module"}');
    writeFileSync(join(warm, "main.ts"), 'import { isMainThread } from "lith:worker";\nconsole.log("warm", isMainThread);\n');
    const start = performance.now();
    const first = spawnSync(nativeLith(), ["dev", "--inspect=0", join(warm, "main.ts")],
      { cwd: root, env: { ...process.env, ...env }, encoding: "utf8", timeout: 10 * 60_000 });
    if (first.error) throw first.error;
    if (first.status !== 0 || !first.stdout.includes("warm true")) throw new Error(`the program that fills the cache failed (${first.status ?? first.signal}):\n${first.stdout}${first.stderr}`);
    console.log(`std compiled for the inspector in ${Math.round((performance.now() - start) / 1000)} s`);
  } finally {
    rmSync(warm, { recursive: true, force: true });
  }
  return runNodeFiles(root, [...nodePlan(root)["compiler/inspector"], "tools/stress/commands-e2e.mjs"],
    { workers: jobs, env });
}
if (import.meta.main) {
  const r = inspectorSuite(Number(options(process.argv.slice(2), ["jobs"]).jobs ?? 1));
  if (r.error) throw r.error;
  process.exitCode = r.status === 0 ? 0 : 1;
}
