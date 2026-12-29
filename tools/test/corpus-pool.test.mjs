// tools/corpus/pool.mjs (the worker process pool shared by corpus-run and check-corpus): fake workers test result placement, process exit, task timeout and teardown.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { runPool } from "../corpus/pool.mjs";

const worker = fileURLToPath(new URL("./fixtures/pool-worker.mjs", import.meta.url));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

function pool(jobs, opts = {}) {
  const progress = [];
  const retried = opts.retried ?? [];
  const run = runPool({
    worker, execArgv: [], init: { tag: "w", ...opts.init }, jobs: opts.parallel ?? 2, count: jobs.length,
    task: (i) => jobs[i],
    timeoutMs: opts.timeoutMs ?? 10000,
    onExit: (detail) => ({ exited: detail }),
    onTimeout: () => ({ timedOut: true }),
    onProgress: (n) => progress.push(n),
    onRetry: (i) => retried.push(i),
  });
  return { run, progress, retried };
}

describe("corpus worker process pool", () => {
  it("results go to their index regardless of completion order; tasks with a direct result dispatch no process; all workers exit at the end", async () => {
    const jobs = [
      { job: { kind: "ok", value: "a", delayMs: 300 } },
      { result: { direct: true } },
      { job: { kind: "ok", value: "b" } },
      { job: { kind: "ok", value: "c", delayMs: 100 } },
      { job: { kind: "ok", value: "d" } },
    ];
    const { run, progress } = pool(jobs, { parallel: 3 });
    const rs = await run;
    assert.deepEqual(rs.map((r) => r.value ?? r), ["w:a", { direct: true }, "w:b", "w:c", "w:d"]);
    assert.deepEqual(progress, [1, 2, 3, 4, 5]);
    const pids = new Set(rs.filter((r) => r.pid).map((r) => r.pid));
    assert.ok(pids.size >= 2 && pids.size <= 3, `worker process count ${pids.size}`);
    for (const pid of pids) assert.equal(alive(pid), false, `worker process ${pid} is still alive`);
  });

  it("a worker exiting midway: onExit gives that task's result and the next task of the lane gets a new process", async () => {
    const { run } = pool([{ job: { kind: "ok", value: "a" } }, { job: { kind: "crash" } }, { job: { kind: "ok", value: "c" } }], { parallel: 1 });
    const rs = await run;
    assert.equal(rs[0].value, "w:a");
    assert.deepEqual(rs[1], { exited: "worker process exited (exit 3)" });
    assert.equal(rs[2].value, "w:c");
    assert.notEqual(rs[2].pid, rs[0].pid);
  });

  it("task timeout: the process is killed, onTimeout gives the result, later tasks run as usual", async () => {
    const { run } = pool([{ job: { kind: "ok", value: "a" } }, { job: { kind: "hang" } }, { job: { kind: "ok", value: "c" } }], { parallel: 1, timeoutMs: 1000 });
    const rs = await run;
    assert.equal(rs[0].value, "w:a");
    assert.deepEqual(rs[1], { timedOut: true });
    assert.equal(rs[2].value, "w:c");
    assert.notEqual(rs[2].pid, rs[0].pid);
    assert.equal(alive(rs[0].pid), false);
  });

  it("a worker killed by SIGBUS: the same task runs once more in a new process; success counts as a pass and reports one retry", async () => {
    using tmp = mkdtempDisposableSync(join(tmpdir(), "pool-sigbus-"));
    const dir = tmp.path;
    const { run, retried } = pool([{ job: { kind: "ok", value: "a" } }, { job: { kind: "sigbus-once", value: "b", marker: join(dir, "m") } }, { job: { kind: "ok", value: "c" } }], { parallel: 1 });
    const rs = await run;
    assert.deepEqual(rs.map((r) => r.value), ["w:a", "w:b", "w:c"]);
    assert.deepEqual(retried, [1]);
  });

  it("a second SIGBUS for the same task: handed to onExit (recorded as crash), retried only once", async () => {
    const { run, retried } = pool([{ job: { kind: "sigbus" } }, { job: { kind: "ok", value: "c" } }], { parallel: 1 });
    const rs = await run;
    assert.deepEqual(rs[0], { exited: "worker process exited (SIGBUS)" });
    assert.equal(rs[1].value, "w:c");
    assert.deepEqual(retried, [0]);
  });

  it("other signals are not retried", async () => {
    const { run, retried } = pool([{ job: { kind: "sigsegv" } }], { parallel: 1 });
    const rs = await run;
    assert.deepEqual(rs[0], { exited: "worker process exited (SIGSEGV)" });
    assert.deepEqual(retried, []);
  });

  it("initialization failure: the pool errors instead of treating it as a task result", async () => {
    const { run } = pool([{ job: { kind: "ok", value: "a" } }], { init: { fail: true } });
    await assert.rejects(run, /worker process init failed: fake init failure/);
  });
});
