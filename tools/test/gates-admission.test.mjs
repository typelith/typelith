// Which tools/gates.mjs steps ask for how many cores. None asks for a machine without other work (joblock's quiet lease), which would
// drain the whole build host and hold back every other request: times are judged against others of the same run (warm-check), as CPU
// time (lean/proofs) or on cores of their own. Only the instruction ratchet asks for its lease itself, in tools/bench.mjs --ratchet,
// after it has seen that it can run.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { leaseOf } from "../gates/admission.mjs";
import { SUITES, suiteById } from "../gates/catalogue.mjs";
import { queued, shownCommand } from "../lib/joblock.mjs";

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

const skip = !queued
  ? "Linux only: joblock"
  : false;
const skipConcurrent = skip
  || (allowedCpus < 2 ? `only ${allowedCpus} CPU allowed (need >= 2 to hold a lease and admit concurrently)` : false);

function privateEnv(home, extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("LITH_")));
  return { ...env, HOME: home, ...extra };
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

test("without the queue a request still sets how wide each worker may be", () => {
  const said = spawnSync(process.execPath, ["--input-type=module", "-e", `Object.defineProperty(process, "platform", { value: "darwin" });
    const { admit, capacity, nativeBuildThreads } = await import(${JSON.stringify(JOBLOCK)}), widths = () => [process.env.LITH_MAX_JOBS, process.env.CARGO_BUILD_JOBS, process.env.LITH_LEASE];
    const free = nativeBuildThreads(), { workers, threads, release } = admit({ workers: 3, threads: 2 }), held = widths();
    release();
    console.log(JSON.stringify({ capacity, free, workers, threads, held, after: widths() }));`], { env: privateEnv(tmpdir(), { CARGO_BUILD_JOBS: undefined }), encoding: "utf8" });
  const cores = cpus().length, none = [null, null, null];
  assert.deepEqual(JSON.parse(said.stdout || said.stderr), { capacity: cores, free: Math.min(8, cores), workers: 3, threads: 2, held: ["2", "2", null], after: none });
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

test("one suite asks for its cores itself, and none for a machine without other work", () => {
  assert.deepEqual(SUITES.filter(suite => suite.lease !== undefined).map(({ id, lease }) => [id, lease]), [["compiler/instructions", "own"]]);
  const lease = (id, budget) => leaseOf(suiteById(id), budget);
  assert.deepEqual(lease("compiler/e2e", 4), { workers: 4 });
  assert.deepEqual(lease("lean/proofs", 4), { threads: 4 });
  assert.equal(lease("compiler/instructions", 4), undefined);
  assert.deepEqual(lease("check/tsc", 16), { threads: 4 });
  assert.deepEqual(lease("compiler/corpus-dev", 16), { threads: 16 });
  assert.deepEqual(lease("std/corpus", 16), { threads: 4 });
  assert.deepEqual(lease("compiler/inspector", 2), { threads: 2 });
  assert.deepEqual(lease("runtime/warm-check", 8), { threads: 4 });
});

test("gates --tier daily --step compiler/fe admits non-quiet while another lease is active", { skip: skipConcurrent, timeout: 60000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "gates-nt-admit-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const holder = await holdLease(t, home);
  const reqWorkers = Math.min(2, allowedCpus - 1);
  const child = spawn(process.execPath, [GATES, "--tier", "daily", "--step", "compiler/fe"], {
    env: privateEnv(home, { LITH_MAX_JOBS: String(reqWorkers) }),
    stdio: ["ignore", "ignore", "pipe"],
    detached: true,
  });
  t.after(() => killGroup(child));
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  const admittedRe = new RegExp(`\\[joblock\\] admitted .*request=${reqWorkers} .*quiet=false`);
  while (!admittedRe.test(err)) {
    assert.equal(child.exitCode, null, `gates the tests exited before non-quiet admission:\n${err}`);
    assert.doesNotMatch(err, /quiet=true/, `the tests requested quiet admission:\n${err}`);
    await delay(25);
  }
  assert.equal(holder.exitCode, null, "holder should still be running when the tests were admitted");
  assert.doesNotMatch(err, /quiet=true/);
  killGroup(child);
});

test("gates --tier daily --step lean/proofs admits non-quiet while another lease is active", { skip: skipConcurrent, timeout: 60000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "gates-formal-admit-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const holder = await holdLease(t, home);
  const reqThreads = Math.min(2, allowedCpus - 1);
  const child = spawn(process.execPath, [GATES, "--tier", "daily", "--step", "lean/proofs"], {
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
  assert.equal(holder.exitCode, null, "holder should still be running when lean/proofs was admitted");
  assert.doesNotMatch(err, /quiet=true/);
  killGroup(child);
});

test("a lease that cannot be given back turns its step red and keeps the summary", { skip }, (t) => {
  const home = mkdtempSync(join(tmpdir(), "gates-release-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // Pinning works, restoring the mask does not: a host out of processes.
  writeFileSync(join(home, "taskset"), `#!/bin/sh\nif [ -e "${home}/pinned" ]; then echo "fork: retry" >&2; exit 1; fi\n: > "${home}/pinned"\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [GATES, "--step", "check/file-size"], { encoding: "utf8", env: privateEnv(home, { PATH: `${home}:${process.env.PATH}` }) });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /gate summary[\s\S]*^FAIL  check\/file-size .*returning the lease failed/m);
});
