// The cargo tests are the groups that are found in the workspace, one suite each, and the gates run all of them.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { leaseOf } from "../gates/admission.mjs";
import { inTier, SUITES } from "../gates/catalogue.mjs";
import { cargoSuites, suites as bodies } from "../gates/suites/cargo.mjs";
import { cargoTests, discoverCargo, filterCargoGroup, nodePlan } from "../gates/test-files.mjs";

const LITH_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const GATES = fileURLToPath(new URL("../gates.mjs", import.meta.url));

/** The suites that `gates.mjs …args --explain` runs and leaves out. */
function explain(...args) {
  const r = spawnSync(process.execPath, [GATES, ...args, "--explain"], { cwd: LITH_ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const ids = kind => [...r.stdout.matchAll(new RegExp(`^${kind} +(\\S+)`, "gm"))].map(m => m[1]);
  return { runs: ids("RUN"), leavesOut: ids("SKIP") };
}

test("a tier runs the suites whose row says so, in the order of the catalogue", () => {
  for (const tier of ["check", "mr", "daily", "release"]) {
    const { runs, leavesOut } = explain("--tier", tier);
    assert.deepEqual(runs, SUITES.filter(suite => inTier(suite, tier) && !(suite.needs.includes("windows") && process.platform !== "win32")).map(({ id }) => id), tier);
    assert.deepEqual(leavesOut, tier === "check" || process.platform === "win32" ? [] : ["product/windows"], tier);
  }
});

test("every group of cargo tests is a suite, and every such suite a group", () => {
  assert.deepEqual(cargoSuites().sort(), Object.keys(bodies).sort());
  assert.deepEqual(SUITES.filter(({ body }) => body?.endsWith("/cargo.mjs")).map(({ id }) => id).sort(), cargoSuites().sort());
  for (const suite of SUITES.filter(({ id }) => id.startsWith("rust/"))) assert.equal(leaseOf(suite, 8).quiet, false);
});

test("discovery drains queued stdout through the final Cargo group and summary", () => {
  // Delay delivery by one event-loop turn, independent of the OS pipe capacity.
  const delay = `
    const out = process.stdout;
    const write = out.write;
    out.write = function (...args) {
      out.write = write;
      out.cork();
      setImmediate(() => out.uncork());
      return write.apply(out, args);
    };
  `;
  const disc = spawnSync(process.execPath, [
    "--import", "data:text/javascript," + encodeURIComponent(delay), GATES, "--discover",
  ], { cwd: LITH_ROOT, encoding: "utf8" });
  assert.equal(disc.status, 0, disc.stderr);
  const { cargo, members } = discoverCargo(LITH_ROOT);
  assert.deepEqual([...disc.stdout.matchAll(/^COMMAND (\S+) cargo /gm)].map(m => m[1]), Object.keys(cargo));
  assert.ok(disc.stdout.endsWith(`discovery: ${Object.values(nodePlan(LITH_ROOT)).flat().length} Node files, ${members} Cargo members\n`));
});

test("filterCargoGroup narrows packages and expected test targets consistently", () => {
  const { cargo } = discoverCargo(LITH_ROOT);
  const def = cargo["rust/default"];
  const narrowed = filterCargoGroup(def, new Set(["lith-abi"]));
  assert.ok(narrowed);
  assert.deepEqual(narrowed.packages, ["lith-abi"]);
  assert.deepEqual(narrowed.args, ["test", "--locked", "--no-fail-fast", "-p", "lith-abi"]);
  assert.ok(narrowed.tests.length > 0);
  assert.ok(narrowed.tests.every((t) => t.startsWith("lith-abi/")));

  assert.equal(filterCargoGroup(def, new Set(["unrelated-crate"])), null);

  const own = cargo["rust/napi-addons"];
  assert.equal(filterCargoGroup(own, new Set(["lith-abi"])), null);
  assert.deepEqual(filterCargoGroup(own, new Set(["lith-core"])), own);
});

test("a Cargo group needs a test target", () => {
  assert.equal(cargoTests(LITH_ROOT, "empty", { args: ["test"], packages: [], tests: [] }).ok, false);
  const result = cargoTests(LITH_ROOT, "empty", { args: ["test"], packages: ["a"], tests: [] });
  assert.equal(result.ok, false);
  assert.match(result.why, /no Cargo test target/);
});

test("a verbose Cargo of the caller does not count as more test programs", { skip: process.platform === "win32" && "a shell script stands in for cargo" }, () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "gates-cargo-verbose-"));
  writeFileSync(join(dir.path, "cargo"), `#!/bin/sh
[ "$CARGO_TERM_VERBOSE" = true ] && echo '     Running \`rustc --crate-name a\`' >&2
echo '     Running unittests src/lib.rs (target/debug/deps/a-1)' >&2
echo 'test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out'
`, { mode: 0o755 });
  const { PATH, CARGO_TERM_VERBOSE } = process.env;
  Object.assign(process.env, { PATH: dir.path + delimiter + PATH, CARGO_TERM_VERBOSE: "true" });
  try {
    const r = cargoTests(dir.path, "cargo-test-default", { args: ["test"], packages: ["a"], tests: ["a"] });
    assert.equal(r.ok, true, r.why);
  } finally {
    process.env.PATH = PATH;
    if (CARGO_TERM_VERBOSE === undefined) delete process.env.CARGO_TERM_VERBOSE; else process.env.CARGO_TERM_VERBOSE = CARGO_TERM_VERBOSE;
  }
});

test("what drives an Android device is in the suite that has an emulator, and nothing else is", () => {
  const plan = nodePlan(LITH_ROOT), driving = Object.values(plan).flat().filter(file => /from "[^"]*test-support\/e2e\.mjs"|adb = \(/.test(readFileSync(join(LITH_ROOT, file), "utf8")));
  assert.deepEqual(plan["packages/android"].toSorted(), driving.toSorted());
});

test("a named test file runs in the tier that has its suite, and another tier says so", () => {
  const daily = "packages/app/test/linux.test.mjs", run = (...args) => spawnSync(process.execPath, [GATES, ...args, "--explain", "--files", daily], { cwd: LITH_ROOT, encoding: "utf8" });
  const own = run(), light = run("--tier", "mr");
  assert.match(own.stdout, /^RUN {3}packages\/platform \(1 of \d+ files\)$/m, own.stderr);
  assert.deepEqual([light.status, light.stderr.trim()], [2, `gates --files: ${daily}: --tier mr does not have packages/platform, --tier daily does`]);
});
