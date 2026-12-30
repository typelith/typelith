// A quiet joblock request (the instruction ratchet's measuring window) waits at the head of the machine FIFO until the box
// has drained, and every later request waits behind it. So bench --ratchet enters the queue only once it will measure: a
// ratchet that ends NOT-RUN (here: no perf) never queues. Before, it queued first and found perf missing afterwards; once
// such a request sat at the head behind another slot's heavy job and stalled every queued test job for as long.
// Each test uses a private machine queue (own HOME, no LITH_* lease variables), as tools/test/joblock.test.mjs does.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { capacity } from "../lib/joblock.mjs";

const BENCH = fileURLToPath(new URL("../bench.mjs", import.meta.url));
const JOBLOCK = new URL("../lib/joblock.mjs", import.meta.url).href;
const skip = !capacity || process.platform !== "linux" ? "joblock is a no-op here (Linux only)" : false;

// bench takes perf from PATH. By default the first one there is a perf that measures nothing, which is what a box
// without perf looks like; a test that wants a working stand-in puts its own directory in front.
function privateEnv(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("LITH_")));
  const absent = join(home, "no-perf");
  mkdirSync(absent, { recursive: true });
  writeFileSync(join(absent, "perf"), "#!/bin/sh\nexit 127\n", { mode: 0o755 });
  return { ...env, HOME: home, PATH: `${absent}:${env.PATH}` };
}

const withPerfIn = (dir, env) => ({ ...env, PATH: `${dir}:${env.PATH}` });

function ratchetWithoutPerf(home, timeout) {
  return spawnSync(process.execPath, [BENCH, "--ratchet", "--prebuilt", home], { encoding: "utf8", env: privateEnv(home), timeout });
}

test("bench --ratchet without perf is NOT-RUN before any admission", (t) => {
  const home = mkdtempSync(join(tmpdir(), "bench-ratchet-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = ratchetWithoutPerf(home, 60000);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /NOT-RUN/);
  // joblock keeps its queue, locks and lease state under $HOME/.cache/lith; admission would create it.
  assert.equal(existsSync(join(home, ".cache/lith")), false, "the NOT-RUN ratchet touched the admission state");
});

test("a NOT-RUN ratchet never waits behind a lease that does not end", { skip, timeout: 60000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "bench-ratchet-queue-"));
  const holder = spawn(process.execPath, ["--input-type=module", "-e",
    `import { admit } from ${JSON.stringify(JOBLOCK)}; admit({ threads: 1 }); console.log("held"); process.stdin.resume();`],
  { env: privateEnv(home), stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => {
    holder.kill("SIGKILL");
    rmSync(home, { recursive: true, force: true });
  });
  let out = "";
  holder.stdout.on("data", (d) => { out += d; });
  while (!out.includes("held")) {
    assert.equal(holder.exitCode, null, "the holder could not take its lease");
    await delay(25);
  }
  // A quiet request needs an empty box: queued, it would wait for the holder forever (the spawn's timeout ends it).
  const r = ratchetWithoutPerf(home, 20000);
  assert.equal(r.signal, null, `bench --ratchet queued behind the holder:\n${r.stderr}`);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /NOT-RUN/);
  assert.doesNotMatch(r.stderr, /\[joblock\]/);
});

// gates.mjs runs the ratchet step without a lease of its own (bench takes the quiet window itself), so `gates --step compiler/instructions`
// on a box without perf is NOT-RUN at once instead of first waiting at the head of the FIFO for the box to drain.
const GATES = fileURLToPath(new URL("../gates.mjs", import.meta.url));

function gatesRatchetWithoutPerf(home, timeout) {
  return spawnSync(process.execPath, [GATES, "--step", "compiler/instructions"], { encoding: "utf8", env: privateEnv(home), timeout });
}

function holdLease(t, home) {
  const holder = spawn(process.execPath, ["--input-type=module", "-e",
    `import { admit } from ${JSON.stringify(JOBLOCK)}; admit({ threads: 1 }); console.log("held"); process.stdin.resume();`],
  { env: privateEnv(home), stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => holder.kill("SIGKILL"));
  let out = "";
  holder.stdout.on("data", (d) => { out += d; });
  return (async () => {
    while (!out.includes("held")) {
      assert.equal(holder.exitCode, null, "the holder could not take its lease");
      await delay(25);
    }
  })();
}

test("gates --step compiler/instructions without perf reports NOT-RUN (never PASS) and leaves the admission state untouched", (t) => {
  const home = mkdtempSync(join(tmpdir(), "gates-ratchet-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const r = gatesRatchetWithoutPerf(home, 60000);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /bench --ratchet NOT-RUN/);
  assert.match(r.stdout, /NOT RUN\s+compiler\/instructions/);
  assert.doesNotMatch(r.stdout, /PASS\s+compiler\/instructions/);
  assert.equal(existsSync(join(home, ".cache/lith")), false, "gates queued the NOT-RUN ratchet step");
});

test("gates --step compiler/instructions without perf never waits behind a lease that does not end", { skip, timeout: 60000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "gates-ratchet-queue-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await holdLease(t, home);
  const r = gatesRatchetWithoutPerf(home, 20000);
  assert.equal(r.signal, null, `gates queued the ratchet step behind the holder:\n${r.stderr}`);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stdout, /NOT RUN\s+compiler\/instructions/);
  assert.doesNotMatch(r.stderr, /\[joblock\]/);
});

// The other half: a ratchet that will measure still waits for the quiet window (an empty box) before it measures.
test("a ratchet that will measure queues for the quiet window", { skip, timeout: 60000 }, async (t) => {
  const home = mkdtempSync(join(tmpdir(), "bench-ratchet-measure-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  // perf stand-in: answers the `perf stat -e instructions:u -- true` probe on fd 3
  const perf = join(home, "perf");
  writeFileSync(perf, "#!/bin/sh\nprintf '1000,,instructions:u,\\n' >&3\n", { mode: 0o755 });
  const baseline = join(home, "baseline.json");
  writeFileSync(baseline, JSON.stringify({ targets: { [`${process.platform}-${process.arch}-perf`]: { "u8-hot": 1000 } } }));
  await holdLease(t, home);
  const child = spawn(process.execPath, [BENCH, "--ratchet", "--prebuilt", home, "--filter", "u8-hot", "--baseline", baseline,
    "--out", join(home, "out")], { env: withPerfIn(home, privateEnv(home)), stdio: ["ignore", "ignore", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  let err = "";
  child.stderr.on("data", (d) => { err += d; });
  while (!/\[joblock\] queued .*quiet=true/.test(err)) {
    assert.equal(child.exitCode, null, `bench --ratchet ended without queueing for the quiet window:\n${err}`);
    await delay(25);
  }
  assert.doesNotMatch(err, /NOT-RUN/);
});

// With randomized addresses the same program counts 1-2% apart, so a system that cannot fix them measures nothing.
test("a ratchet that cannot turn off address randomization is NOT-RUN and says so", (t) => {
  const home = mkdtempSync(join(tmpdir(), "bench-ratchet-aslr-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const perf = join(home, "perf");
  writeFileSync(perf, "#!/bin/sh\nprintf '1000,,instructions:u,\\n' >&3\n", { mode: 0o755 });
  writeFileSync(join(home, "setarch"), "#!/bin/sh\necho 'setarch: failed to set personality' >&2\nexit 1\n", { mode: 0o755 });
  const r = spawnSync(process.execPath, [BENCH, "--ratchet", "--prebuilt", home],
    { encoding: "utf8", env: withPerfIn(home, privateEnv(home)), timeout: 60000 });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /NOT-RUN: setarch -R .*failed to set personality/);
  assert.equal(existsSync(join(home, ".cache/lith")), false, "the NOT-RUN ratchet touched the admission state");
});
