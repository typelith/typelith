// Independent top-level requests to a private machine queue (own HOME, no LITH_* lease variables), so it neither disturbs nor is
// disturbed by the real ~/.cache/lith queue. Under a gates.mjs lease only the lease's CPUs are allowed: the requests are sized to those
// CPUs (`width`), and a request for all of them drains the queue just as one for the whole machine does.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { capacity, nextRequest, pickCpus } from "../lib/joblock.mjs";

const allowed = (() => {
  try {
    const list = /^Cpus_allowed_list:\s*(.+)$/m.exec(readFileSync("/proc/self/status", "utf8"))[1];
    return list.split(",").flatMap(r => { const [lo, hi = lo] = r.split("-").map(Number); return Array.from({ length: hi - lo + 1 }, (_, i) => lo + i); });
  } catch { return []; }
})();
// The tests split it into halves and quarters.
const width = 4 * Math.floor(Math.min(allowed.length, capacity ?? 0) / 4);
const skip = !capacity ? "joblock is a no-op here (Linux only)"
  : width === 0 ? `only ${allowed.length} CPUs allowed (need 4)` : false;
if (!skip) execFileSync("taskset", ["-apc", allowed.slice(0, width).join(","), String(process.pid)], { stdio: "ignore" });
const home = mkdtempSync(join(tmpdir(), "joblock-fifo-"));
process.env.HOME = home;
for (const k of Object.keys(process.env)) if (k.startsWith("LITH_")) delete process.env[k];

const moduleURL = new URL("../lib/joblock.mjs", import.meta.url).href;
const limits = ["LITH_MAX_JOBS", "GOMAXPROCS", "CARGO_BUILD_JOBS", "LEAN_NUM_THREADS"];
const program = `
  import { admit } from "${moduleURL}";
  import { availableParallelism } from "node:os";
  const [workers, threads, quiet] = process.argv.slice(1).map(Number);
  admit({ workers, threads, quiet: !!quiet });
  const env = Object.fromEntries(${JSON.stringify(limits)}.map(k => [k, process.env[k]]));
  console.log(JSON.stringify({ width: availableParallelism(), env }));
  process.stdin.resume();
`;

function requests(t) {
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return function start(workers, threads, quiet = false, seconds = 600) {
    const child = spawn(process.execPath, ["--input-type=module", "-e", program, String(workers), String(threads), String(+quiet)],
      { env: { ...process.env, LITH_JOBLOCK_BACKFILL_SECONDS: String(seconds) } });
    const done = once(child, "exit");
    t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL"); });
    let status = "", output = "";
    child.stderr.on("data", data => { status += data; process.stderr.write(data); });
    child.stdout.on("data", data => { output += data; });
    async function until(predicate) {
      while (!predicate()) {
        t.signal.throwIfAborted();
        assert.equal(child.exitCode, null, status);
        assert.equal(child.signalCode, null, status);
        await delay(25);
      }
    }
    return {
      pid: child.pid,
      async ready() {
        await until(() => output.includes("\n"));
        const { width: got, env } = JSON.parse(output);
        assert.equal(got, workers * threads);
        for (const k of limits) assert.equal(env[k], String(threads));
        return got;
      },
      async waiting() {
        await until(() => status.includes("queued"));
        assert.doesNotMatch(status, /admitted/);
        assert.equal(output, "");
      },
      async stop(kill = false) {
        if (kill) child.kill("SIGKILL");
        else child.stdin.end();
        assert.deepEqual(await done, kill ? [null, "SIGKILL"] : [0, null]);
      },
    };
  };
}

for (const quiet of [true, false]) {
  test(`backfill drains for a ${quiet ? "quiet" : "full-width"} head`, { timeout: 20000, skip }, async t => {
    const start = requests(t);
    const running = start(1, 1);
    await running.ready();
    const head = start(1, quiet ? 1 : width, quiet, 2);
    await head.waiting();
    const early = start(1, 1);
    await early.ready();
    const status = () => {
      const r = spawnSync(process.execPath, [fileURLToPath(moduleURL), "--status"], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      console.log(r.stdout.trim());
      return JSON.parse(r.stdout);
    };
    const rows = status();
    assert.deepEqual(rows.map(r => r.pid), [running.pid, head.pid, early.pid]);
    assert.equal(rows[0].cpus.length, 1);
    assert.equal(rows[1].quiet, quiet);
    assert.equal(rows[1].cores, quiet ? 1 : width);
    assert.ok(rows[1].cmd && rows[1].waitedSeconds >= 0);
    assert.equal(rows[1].cpus, null);
    await delay(2100);
    const late = start(1, 1);
    await late.waiting();
    await running.stop();
    await delay(500);
    await late.waiting();
    await head.waiting();
    const drained = performance.now();
    await early.stop();
    await head.ready();
    assert.ok(performance.now() - drained < 5000, "head stalled after the final running lease drained");
    await late.waiting();
    assert.deepEqual(status().map(r => r.pid), [head.pid, late.pid]);
    await head.stop();
    await late.ready();
    await late.stop();
    assert.deepEqual(status(), []);
  });
}

test("machine FIFO, CPU masks, stale owner, PMU and overflow", { timeout: 120000, skip }, async t => {
  const start = requests(t);
  const a = start(2, width / 4);
  const first = await a.ready();
  const b = start(2, width / 4);
  assert.equal(first + await b.ready(), width);
  const rows = JSON.parse(readFileSync(join(homedir(), ".cache/lith/joblock.json")));
  const mask = new Set(rows.flatMap(r => r.cpus ?? []));
  assert.equal(mask.size, width);
  console.log("peak effective cores", mask.size);
  const full = start(4, width / 4, false, 0); // immediate drain
  await full.waiting();
  await a.stop();
  const small = start(1, 1);
  await small.waiting(); // must not bypass the full-width request
  await b.stop(true);
  await full.ready();
  await small.waiting();
  await full.stop();
  await small.ready();
  const pmu = start(1, 1, true);
  await pmu.waiting();
  await small.stop();
  await pmu.ready();
  const external = () => spawnSync("flock", ["-n", join(homedir(), ".cache/lith/pmu.lock"), "true"]).status;
  assert.equal(external(), 1);
  const normal = start(1, 1);
  await normal.waiting();
  await pmu.stop();
  await normal.ready();
  await normal.stop();
  assert.equal(external(), 0);
  // The integration launcher already holds the exclusive lock across gates.
  const legacy = spawnSync("flock", [join(homedir(), ".cache/lith/pmu.lock"), process.execPath,
    "--input-type=module", "-e", `import { admit } from "${moduleURL}"; admit({quiet:true});`],
    { timeout: 5000, encoding: "utf8" });
  assert.equal(legacy.status, 0, legacy.stderr);
  const impossible = start(1, width + 1, false, 0);
  await impossible.waiting();
  await delay(500);
  await impossible.waiting();
  const feasible = start(1, 1);
  await feasible.ready();
  await feasible.stop();
  await impossible.stop(true);
  const last = start(1, 1);
  await last.ready();
  await last.stop();
});

test("nextRequest: wide non-quiet head after drainAt backfills slack CPUs without delaying or starving head", () => {
  const cap = 72;
  const all = Array.from({ length: cap }, (_, i) => i);
  const cpus = (start, len) => Array.from({ length: len }, (_, i) => start + i);
  const waiter = (id, cores, { quiet = false, mask = all, drainAt = 500 } = {}) => ({ id, cores, quiet, mask, drainAt });
  const at = 1000;

  // Running [28], head needs 48 (limit = 24, maxSubsetSum = 0 -> slack = 24).
  const head = waiter("head", 48);
  const w1 = waiter("w1", 8);
  const w2 = waiter("w2", 16);
  const w3 = waiter("w3", 1);
  const r28 = { id: "r28", cpus: cpus(0, 28) };
  assert.equal(nextRequest([head, w1, w2, w3], [r28], { cap, at })?.id, "w1");
  const rW1 = { id: "w1", cpus: cpus(28, 8) };
  assert.equal(nextRequest([head, w2, w3], [r28, rW1], { cap, at })?.id, "w2");
  const rW2 = { id: "w2", cpus: cpus(36, 16) };
  // Slack is now 0 (subsets {8, 16} sum to 24 == limit): w3 must wait so head cannot starve.
  assert.equal(nextRequest([head, w3], [r28, rW1, rW2], { cap, at }), undefined);
  // The instant r28 finishes, head fits immediately even while both backfilled waiters still run.
  assert.equal(nextRequest([head, w3], [rW1, rW2], { cap, at })?.id, "head");

  // Running [24, 4]: finishing the 4-core job immediately unlocks head (24 <= 24), so slack is 0.
  const r24 = { id: "r24", cpus: cpus(0, 24) };
  const r4 = { id: "r4", cpus: cpus(24, 4) };
  assert.equal(nextRequest([head, waiter("w4", 4)], [r24, r4], { cap, at }), undefined);

  // Running [20, 16] with limit = 24: maxSubsetSum = 20 -> slack = 4.
  const r20 = { id: "r20", cpus: cpus(0, 20) };
  const r16 = { id: "r16", cpus: cpus(20, 16) };
  assert.equal(nextRequest([head, waiter("w8", 8), waiter("w4", 4)], [r20, r16], { cap, at })?.id, "w4");
  const rW4 = { id: "w4", cpus: cpus(36, 4) };
  assert.equal(nextRequest([head, waiter("w4b", 4)], [r20, r16, rW4], { cap, at }), undefined);
  // Finishing either r20 or r16 immediately unlocks head.
  assert.equal(nextRequest([head], [r16, rW4], { cap, at })?.id, "head");
  assert.equal(nextRequest([head], [r20, rW4], { cap, at })?.id, "head");

  // Quiet head and full-width head still drain to empty after drainAt (zero slack).
  assert.equal(nextRequest([waiter("qh", 1, { quiet: true }), waiter("w", 1)], [r4], { cap, at }), undefined);
  assert.equal(nextRequest([waiter("fh", cap), waiter("w", 1)], [r4], { cap, at }), undefined);

  // A quiet waiter behind a non-quiet head never backfills; a fitting non-quiet waiter behind it does.
  assert.equal(nextRequest([head, waiter("qw", 4, { quiet: true }), waiter("nw", 4)], [r28], { cap, at })?.id, "nw");
});

test("nextRequest & pickCpus: restricted-mask head after drainAt backfills outside its mask without mask starvation", () => {
  const cap = 72;
  const all = Array.from({ length: cap }, (_, i) => i);
  const headMask = Array.from({ length: 16 }, (_, i) => i);
  const at = 1000;
  const head = { id: "head", cores: 16, quiet: false, mask: headMask, drainAt: 500 };
  const rInMask = { id: "r", cpus: [0, 1, 2, 3] };
  const wInMask = { id: "in", cores: 4, quiet: false, mask: headMask, drainAt: 900 };
  const wOutside = { id: "out", cores: 4, quiet: false, mask: all, drainAt: 900 };

  // wInMask would consume head.mask CPUs (maskSlack = 0) and is skipped; wOutside runs outside head.mask.
  assert.equal(nextRequest([head, wInMask, wOutside], [rInMask], { cap, at })?.id, "out");
  const assigned = pickCpus(all, 4, new Set(rInMask.cpus), new Set(headMask));
  assert.deepEqual(assigned, [16, 17, 18, 19]);
  // When rInMask finishes while wOutside still runs on [16..19], head starts immediately.
  assert.equal(nextRequest([head, wInMask], [{ id: "out", cpus: assigned }], { cap, at })?.id, "head");
});

test("wide non-quiet head after drainAt backfills slack without starving", { timeout: 20000, skip }, async t => {
  const start = requests(t);
  const running = start(1, width / 2);
  await running.ready();
  const head = start(1, (width * 3) / 4, false, 1);
  await head.waiting();
  await delay(1200);
  // After drainAt: width / 4 fits in globalSlack = (width - 3/4*width) - 0, so it backfills.
  const backfill = start(1, width / 4);
  await backfill.ready();
  // Slack is now 0: another waiter must queue so head cannot be starved.
  const extra = start(1, 1);
  await extra.waiting();
  // Once running exits, head starts immediately even while backfill still holds width / 4 cores.
  const drained = performance.now();
  await running.stop();
  await head.ready();
  assert.ok(performance.now() - drained < 5000, "wide head stalled after running lease exited");
  await extra.waiting();
  await head.stop();
  await extra.ready();
  await backfill.stop();
  await extra.stop();
});

test("a 0-byte or cut queue state (a crash before the write was durable) restarts the queue instead of throwing", { timeout: 60000, skip }, t => {
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const state = join(home, ".cache/lith/joblock.json");
  mkdirSync(join(home, ".cache/lith"), { recursive: true });
  for (const bad of ["", '[{"id":"x","pid":1']) {
    writeFileSync(state, bad);
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import { admit } from "${moduleURL}"; admit({ workers: 1, threads: 1, quiet: true });`],
      { timeout: 20000, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /joblock\.json is unreadable/);
    assert.ok(Array.isArray(JSON.parse(readFileSync(state, "utf8"))), "rewritten whole");
  }
});
