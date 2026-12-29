// Pins which tools/gates.mjs steps may request a quiet joblock lease (draining the whole build host
// and blocking every other admission). Only the daily warm-check, which judges a clock of
// milliseconds. formal-lean judges its cold lake build on CPU time (formal/budget.mjs) and node-tests uses CPU time / disjoint
// pinned CPUs, so neither drains the box. Only instruction-ratchet self-admits in tools/bench.mjs --ratchet
// after prerequisite checks.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { QUIET_GATE_STEPS, SELF_ADMITTED_GATE_STEPS, stepAdmission } from "../gates/admission.mjs";
import { capacity, shownCommand } from "../lib/joblock.mjs";

const GATES = fileURLToPath(new URL("../gates.mjs", import.meta.url));
const JOBLOCK = new URL("../lib/joblock.mjs", import.meta.url).href;

const allowedCpus = (() => {
  try {
    const list = /^Cpus_allowed_list:\s*(.+)$/m.exec(readFileSync("/proc/self/status", "utf8"))[1];
    return list.split(",").reduce((n, r) => {
      const [lo, hi = lo] = r.split("-").map(Number);
      return n + hi - lo + 1;
    }, 0);
  } catch {
    return 0;
  }
})();

const skip = !capacity || process.platform !== "linux"
  ? "joblock is a no-op here (Linux only)"
  : false;
const skipConcurrent = skip
  || (allowedCpus < 2 ? `only ${allowedCpus} CPU allowed (need >= 2 to hold a lease and admit concurrently)` : false);

function privateEnv(home, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("LITH_")));
  return { ...env, HOME: home, ...extra };
}

function explainSteps(tier) {
  const r = spawnSync(process.execPath, [GATES, "--tier", tier, "--explain"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const steps = [];
  for (const line of r.stdout.split("\n")) {
    const m = /^\s+\d+\.\s+(RUN|SKIP)\s+(\S+)/.exec(line);
    if (m) steps.push({ mode: m[1], name: m[2] });
  }
  assert.ok(steps.length > 0, `no steps parsed from --tier ${tier} --explain:\n${r.stdout}`);
  return steps;
}

function holdLease(t, home) {
  const holder = spawn(process.execPath, ["--input-type=module", "-e",
    `import { admit } from ${JSON.stringify(JOBLOCK)}; admit({ threads: 1 }); console.log("held"); process.stdin.resume();`],
  { env: privateEnv(home), stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => { if (holder.exitCode === null && !holder.signalCode) holder.kill("SIGKILL"); });
  let out = "";
  holder.stdout.on("data", (d) => { out += d; });
  return (async () => {
    while (!out.includes("held")) {
      assert.equal(holder.exitCode, null, "the holder could not take its lease");
      await delay(25);
    }
    return holder;
  })();
}

function killGroup(child) {
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
  try { child.kill("SIGKILL"); } catch {}
}

test("the history shows a command without what may be a secret", () => {
  for (const [command, shown] of [
    [["env", "GH_TOKEN=abc", "FOO='a b'", "make", "--jobs=4"], "env GH_TOKEN=… FOO=… make --jobs=4"],
    [["curl", "-H", "Authorization: Bearer abc.def", "https://me:pw@host/x"], "curl -H Authorization: … … https://…@host/x"],
    [["x", "--api-key", "abc", "--password=abc", "-u", "me:pw", "sshpass", "-p", "pw", "ssh"], "x --api-key … --password=… -u … sshpass -p … ssh"],
    [["bash", "-c", "export apiToken=abc; run"], "bash -c export apiToken=…; run"],
  ]) assert.equal(shownCommand(command), shown);
  assert.equal(shownCommand(["a".repeat(300)]).length, 200);
});

test("a granted lease leaves who held it and how it ended", { skip }, (t) => {
  const home = mkdtempSync(join(tmpdir(), "joblock-history-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const history = join(home, ".cache/lith/joblock.history");
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(JOBLOCK), "1", "1", ...args], { cwd: home, env: privateEnv(home), encoding: "utf8" });
  assert.equal(run("sh", "-c", "exit 7").status, 7);
  const [start, end] = readFileSync(history, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.deepEqual([start.event, start.cwd, start.command], ["start", home, "sh -c exit 7"]);
  assert.deepEqual([end.event, end.id, end.pid, end.code], ["end", start.id, start.pid, 7]);
  // A full history moves aside.
  writeFileSync(history, "x".repeat(4 << 20));
  assert.equal(run("true").status, 0);
  assert.equal(readFileSync(history + ".1").length, 4 << 20);
  assert.equal(readFileSync(history, "utf8").trim().split("\n").length, 2);
});

test("warm-check is the only quiet gates.mjs step and only instruction-ratchet is self-admitted", () => {
  assert.deepEqual([...QUIET_GATE_STEPS].sort(), ["warm-check"]);
  assert.deepEqual([...SELF_ADMITTED_GATE_STEPS].sort(), ["instruction-ratchet"]);
  assert.equal(QUIET_GATE_STEPS.has("node-tests"), false, "node-tests must never request a quiet lease");
  assert.equal(QUIET_GATE_STEPS.has("formal-lean"), false, "formal-lean must never request a quiet lease");

  assert.deepEqual(stepAdmission("node-tests", { budget: 4 }), { selfAdmitted: false, workers: 4, quiet: false });
  assert.deepEqual(stepAdmission("formal-lean", { budget: 4 }), { selfAdmitted: false, threads: 4, quiet: false });
  assert.deepEqual(stepAdmission("instruction-ratchet", { budget: 4 }), { selfAdmitted: true, quiet: false });
  assert.deepEqual(stepAdmission("tsc", { budget: 16, light: true }), { selfAdmitted: false, threads: 4, quiet: false });
  assert.deepEqual(stepAdmission("corpus-dev", { budget: 16, light: false }), { selfAdmitted: false, threads: 16, quiet: false });
  assert.deepEqual(stepAdmission("std-corpus", { budget: 16 }), { selfAdmitted: false, threads: 4, quiet: false });
  assert.deepEqual(stepAdmission("inspector-e2e", { budget: 2 }), { selfAdmitted: false, threads: 2, quiet: false });
});

test("every step across check/mr/daily/release is named, and warm-check alone, daily and release only, requests quiet", () => {
  for (const tier of ["check", "mr", "daily", "release"]) {
    const steps = explainSteps(tier);
    const names = steps.map((s) => s.name);
    if (tier !== "check") assert.ok(steps.some(s => s.name === "inspector-e2e" && s.mode === "RUN"));
    if (tier === "daily" || tier === "release") {
      for (const name of ["lapis-traces", "embedded32", "linux-real"]) {
        assert.ok(steps.some(s => s.name === name && s.mode === "RUN"), tier + " missing " + name);
      }
    }
    if (tier === "release") assert.ok(steps.some(s => s.name === "release-oci" && s.mode === "RUN"));
    for (const name of names) {
      assert.notEqual(name, "undefined", `unnamed step in --tier ${tier}`);
      assert.doesNotMatch(name, /^step-\d+$/, `anonymous step ${name} in --tier ${tier}`);
    }
    const quietSteps = names.filter((n) => stepAdmission(n, { budget: 8 }).quiet);
    const selfAdmitted = names.filter((n) => stepAdmission(n, { budget: 8 }).selfAdmitted);
    assert.deepEqual(quietSteps, tier === "daily" || tier === "release" ? ["warm-check"] : [], `unexpected quiet steps in --tier ${tier}: ${quietSteps}`);
    if (tier === "check") {
      assert.deepEqual(selfAdmitted, []);
    } else {
      assert.deepEqual(selfAdmitted, ["instruction-ratchet"], `unexpected self-admitted steps in --tier ${tier}: ${selfAdmitted}`);
      assert.ok(names.includes("formal-lean"), `formal-lean missing from --tier ${tier}`);
      assert.ok(names.indexOf("guard-admission") > names.indexOf("liblith"), tier);
      assert.equal(stepAdmission("formal-lean", { budget: 8 }).quiet, false);
      assert.ok(names.includes("node-tests"), `node-tests missing from --tier ${tier}`);
      assert.equal(stepAdmission("node-tests", { budget: 8 }).quiet, false);
    }
  }
});

test("gates --tier daily --step node-tests admits non-quiet while another lease is active", { skip: skipConcurrent, timeout: 60000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "gates-nt-admit-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const holder = await holdLease(t, home);
  const reqWorkers = Math.min(2, allowedCpus - 1);
  const child = spawn(process.execPath, [GATES, "--tier", "daily", "--step", "node-tests"], {
    env: privateEnv(home, { LITH_MAX_JOBS: String(reqWorkers) }),
    stdio: ["ignore", "ignore", "pipe"],
    detached: true,
  });
  t.after(() => killGroup(child));
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  const admittedRe = new RegExp(`\\[joblock\\] admitted .*request=${reqWorkers} .*quiet=false`);
  while (!admittedRe.test(err)) {
    assert.equal(child.exitCode, null, `gates node-tests exited before non-quiet admission:\n${err}`);
    assert.doesNotMatch(err, /quiet=true/, `node-tests requested quiet admission:\n${err}`);
    await delay(25);
  }
  assert.equal(holder.exitCode, null, "holder should still be running when node-tests was admitted");
  assert.doesNotMatch(err, /quiet=true/);
  killGroup(child);
});

test("gates --tier daily --step formal-lean admits non-quiet while another lease is active", { skip: skipConcurrent, timeout: 60000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "gates-formal-admit-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const holder = await holdLease(t, home);
  const reqThreads = Math.min(2, allowedCpus - 1);
  const child = spawn(process.execPath, [GATES, "--tier", "daily", "--step", "formal-lean"], {
    env: privateEnv(home, { LITH_MAX_JOBS: String(reqThreads) }),
    stdio: ["ignore", "ignore", "pipe"],
    detached: true,
  });
  t.after(() => killGroup(child));
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  const admittedRe = new RegExp(`\\[joblock\\] admitted .*request=${reqThreads} .*quiet=false`);
  while (!admittedRe.test(err)) {
    assert.equal(child.exitCode, null, `gates formal-lean exited before non-quiet admission:\n${err}`);
    assert.doesNotMatch(err, /quiet=true/, `formal-lean requested quiet admission:\n${err}`);
    await delay(25);
  }
  assert.equal(holder.exitCode, null, "holder should still be running when formal-lean was admitted");
  assert.doesNotMatch(err, /quiet=true/);
  killGroup(child);
});

test("a lease that cannot be given back turns its step red and keeps the summary", { skip }, (t) => {
  const home = mkdtempSync(join(tmpdir(), "gates-release-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // Pinning works, restoring the mask does not: a host out of processes.
  writeFileSync(join(home, "taskset"), `#!/bin/sh\nif [ -e "${home}/pinned" ]; then echo "fork: retry" >&2; exit 1; fi\n: > "${home}/pinned"\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [GATES, "--step", "file-size"], { encoding: "utf8", env: privateEnv(home, { PATH: `${home}:${process.env.PATH}` }) });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /gate summary[\s\S]*^FAIL  file-size .*returning the lease failed/m);
});

test("daily and release reject the development host exemption before discovery", () => {
  for (const tier of ["daily", "release"]) {
    const r = spawnSync(process.execPath, [GATES, "--tier", tier, "--host-only", "--explain"], { encoding: "utf8" });
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /cannot be used with --host-only/);
  }
});
