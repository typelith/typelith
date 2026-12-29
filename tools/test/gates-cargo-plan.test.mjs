// Verifies that tools/gates.mjs wires the discovered cargo feature-group plan and canary groups
// into the 4-tier scheduler with zero unnamed steps, zero hand-written cargo test duplicates,
// and non-quiet admission through tools/gates/admission.mjs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stepAdmission } from "../gates/admission.mjs";
import { SUITES } from "../gates/catalogue.mjs";
import { canaries, canaryFile, cargoTests, discoverCargo, filterCargoGroup, nodePlan } from "../gates/test-files.mjs";

const LITH_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const GATES = fileURLToPath(new URL("../gates.mjs", import.meta.url));

function explain(args) {
  const r = spawnSync(process.execPath, [GATES, ...args, "--explain"], { cwd: LITH_ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, `gates ${args.join(" ")} --explain failed:\n${r.stderr}`);
  const steps = [];
  for (const line of r.stdout.split("\n")) {
    // a step that runs names the suites of the catalogue it stands for, one that is left out says why
    const m = /^\s+\d+\.\s+(?:(RUN)\s+(\S+)\s+\[([^\]]*)\]|(SKIP)\s+(\S+)(?:\s+\((.*)\))?)$/.exec(line);
    if (m) steps.push(m[1] ? { mode: m[1], name: m[2], ids: m[3].split(" ").filter(Boolean), why: "" } : { mode: m[4], name: m[5], why: m[6] ?? "" });
    else assert.doesNotMatch(line, /^\s+\d+\.\s+(RUN|SKIP)\b/, "a line of the plan in another form");
  }
  assert.ok(steps.length > 0, `no steps parsed from gates ${args.join(" ")} --explain:\n${r.stdout}`);
  return steps;
}

test("every step across all tiers, legacy --full flags, and lanes is uniquely named (never step-N)", () => {
  const plan = nodePlan(LITH_ROOT);
  assert.deepEqual(plan["inspector-e2e"], [
    "packages/compiler/test/inspector-record-e2e.test.mjs",
    "tools/test/inspector-debugger.test.mjs",
    "tools/test/inspector-network.test.mjs",
    "tools/test/inspector-session.test.mjs",
  ]);
  const invocations = [
    ["--tier", "check"],
    ["--tier", "mr"],
    ["--full"],
    ["--tier", "daily"],
    ["--full", "--bootstrap"],
    ["--tier", "release"],
    ["--tier", "windows-e2e"],
    ["--tier", "mr", "--lane", "core"],
    ["--tier", "mr", "--lane", "lapis"],
    ["--tier", "daily", "--lane", "core"],
    ["--tier", "daily", "--lane", "lapis"],
  ];
  for (const args of invocations) {
    const steps = explain(args);
    const seen = new Set();
    for (const { name, mode, ids } of steps) {
      if (mode === "RUN" && name !== "node-tests") assert.deepEqual(ids, SUITES.filter(suite => suite.step === name).map(suite => suite.id), `suites of ${name}`);
      if (mode === "RUN") assert.ok(ids.length > 0, `${name} stands for no suite in ${args.join(" ")}`);
      assert.ok(name && name !== "undefined", `empty/undefined step in ${args.join(" ")}`);
      assert.doesNotMatch(name, /^step-\d+$/, `anonymous step ${name} in ${args.join(" ")}`);
      assert.equal(seen.has(name), false, `duplicate step ${name} in ${args.join(" ")}`);
      seen.add(name);
    }
  }
});

test("daily/release/mr cargo plan steps equal the discovered cargo plan and match --full --discover", () => {
  const { cargo } = discoverCargo(LITH_ROOT);
  const discoveredNames = Object.keys(cargo);
  assert.ok(discoveredNames.length >= 9, `expected >= 9 discovered cargo groups, got ${discoveredNames.length}`);

  // Cross-check against CLI `--full --discover` COMMAND lines.
  const disc = spawnSync(process.execPath, [GATES, "--full", "--discover"], { cwd: LITH_ROOT, encoding: "utf8" });
  assert.equal(disc.status, 0, disc.stderr);
  const cliCommands = disc.stdout
    .split("\n")
    .map((line) => /^COMMAND\s+(\S+)\s+cargo\s+(.+)$/.exec(line))
    .filter(Boolean)
    .map((m) => ({ name: m[1], cmd: m[2] }));
  assert.deepEqual(cliCommands.map((c) => c.name), discoveredNames);
  assert.equal(new Set(cliCommands.map((c) => c.cmd)).size, cliCommands.length, "duplicate cargo commands in --discover");

  // Daily and release run every discovered cargo group.
  for (const args of [["--tier", "daily"], ["--full", "--bootstrap"], ["--tier", "release"]]) {
    const cargoSteps = explain(args).filter((s) => s.name.startsWith("cargo-test"));
    assert.deepEqual(cargoSteps.map((s) => s.name), discoveredNames, `cargo steps mismatch for ${args.join(" ")}`);
    assert.deepEqual(
      cargoSteps.filter((s) => s.mode !== "RUN"),
      [],
      `all cargo steps must RUN in ${args.join(" ")}`,
    );
  }

  // MR / legacy --full runs every mr-tier cargo group and explicitly tier-skips daily-tier groups.
  const expectedMrRun = discoveredNames.filter((n) => cargo[n].tier === "mr");
  const expectedMrSkip = discoveredNames.filter((n) => cargo[n].tier === "daily");
  assert.ok(expectedMrRun.includes("cargo-test-default"));
  assert.ok(expectedMrRun.includes("cargo-test-members"));
  assert.ok(expectedMrRun.includes("cargo-test-api-tests"));
  assert.ok(expectedMrRun.includes("cargo-test-rt"));
  assert.ok(expectedMrSkip.includes("cargo-test-inspect"));
  assert.ok(expectedMrSkip.includes("cargo-test-runtime-all"));
  assert.ok(expectedMrSkip.includes("cargo-test-all"));

  for (const args of [["--tier", "mr"], ["--full"]]) {
    const cargoSteps = explain(args).filter((s) => s.name.startsWith("cargo-test"));
    assert.deepEqual(cargoSteps.map((s) => s.name), discoveredNames);
    assert.deepEqual(cargoSteps.filter((s) => s.mode === "RUN").map((s) => s.name), expectedMrRun);
    assert.deepEqual(cargoSteps.filter((s) => s.mode === "SKIP").map((s) => s.name), expectedMrSkip);
  }

  // All discovered cargo steps admit non-quiet through tools/gates/admission.mjs.
  for (const name of discoveredNames) {
    const plan = stepAdmission(name, { budget: 8, light: false });
    assert.equal(plan.selfAdmitted, false, `${name} must not be self-admitted`);
    assert.equal(plan.quiet, false, `${name} must admit non-quiet`);
  }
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
    "--import", "data:text/javascript," + encodeURIComponent(delay), GATES, "--full", "--discover",
  ], { cwd: LITH_ROOT, encoding: "utf8" });
  assert.equal(disc.status, 0, disc.stderr);
  const { cargo, members } = discoverCargo(LITH_ROOT);
  assert.deepEqual([...disc.stdout.matchAll(/^COMMAND (\S+) cargo /gm)].map(m => m[1]), Object.keys(cargo));
  assert.ok(disc.stdout.endsWith(`discovery: ${Object.values(nodePlan(LITH_ROOT)).flat().length} Node files, ${members} Cargo members\n`));
});

test("cargo runs only through the discovered plan, cargo-clippy and liblith", () => {
  const src = readFileSync(GATES, "utf8");
  // Only cargo-clippy and liblith (cargo build) call cargo directly in gates.mjs.
  const directCargoRuns = [...src.matchAll(/run\(\s*['"]([^'"]+)['"]\s*,\s*['"]cargo['"]/g)].map((m) => m[1]);
  assert.deepEqual(directCargoRuns.sort(), ["cargo-clippy", "liblith"]);
});

test("canary steps come from test-files.mjs and are not duplicated in node-tests", () => {
  const canaryNames = Object.keys(canaries);
  assert.ok(canaryNames.length >= 3);

  const plan = nodePlan(LITH_ROOT);
  for (const name of canaryNames) {
    assert.deepEqual(plan[name], [canaryFile(name)]);
    assert.equal(plan["node-tests"].includes(canaryFile(name)), false, `${name} duplicated in node-tests`);
    for (const group of ["node-watch", "node-serial"]) assert.equal(plan[group].includes(canaryFile(name)), false, `${name} duplicated in ${group}`);
    assert.equal(stepAdmission(name, { budget: 8, light: false }).quiet, false);
  }

  for (const args of [["--tier", "mr"], ["--tier", "daily"], ["--tier", "release"]]) {
    const runNames = new Set(explain(args).filter((s) => s.mode === "RUN").map((s) => s.name));
    for (const name of canaryNames) {
      assert.ok(runNames.has(name), `canary ${name} missing from ${args.join(" ")}`);
    }
  }
});

test("filterCargoGroup narrows packages and expected test targets consistently", () => {
  const { cargo } = discoverCargo(LITH_ROOT);
  const def = cargo["cargo-test-default"];
  const narrowed = filterCargoGroup(def, new Set(["lith-abi"]));
  assert.ok(narrowed);
  assert.deepEqual(narrowed.packages, ["lith-abi"]);
  assert.deepEqual(narrowed.args, ["test", "--locked", "--no-fail-fast", "-p", "lith-abi"]);
  assert.ok(narrowed.tests.length > 0);
  assert.ok(narrowed.tests.every((t) => t.startsWith("lith-abi/")));

  assert.equal(filterCargoGroup(def, new Set(["unrelated-crate"])), null);

  const nestedKey = Object.keys(cargo).find((k) => k.includes(":"));
  assert.ok(nestedKey, "expected nested workspace cargo group");
  const nested = cargo[nestedKey];
  const crateDirs = new Map([["crates/lith-core", "lith-core"]]);
  assert.equal(filterCargoGroup(nested, new Set(["lith-abi"]), ["crates/lith-abi/src/lib.rs"], crateDirs), null);
  assert.deepEqual(filterCargoGroup(nested, new Set(["lith-core"]), ["crates/lith-core/src/lib.rs"], crateDirs), nested);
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
