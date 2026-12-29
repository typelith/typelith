// Worker process pool shared by the corpus tools (corpus-run.mjs, check-corpus.mjs): forks `jobs` worker processes, each doing one task at a time;
// tasks are dispatched in index order and results filed by index. Worker protocol (IPC, serialization: "advanced"):
//   parent → worker: { init }, answered { ready: true } or { initError }; { id, job }, answered { id, result }; { exit: true }, the worker exits itself.
// A worker exiting midway or a task timing out: the caller supplies the task's result (onExit / onTimeout), the process is discarded and the lane starts a new one for the next task.
// Exception: a task whose worker is killed by SIGBUS is rerun once in a new process (SIGBUS only; other signals and exit codes are not retried),
// each retry reported through onRetry(i); only the second SIGBUS of a task goes to onExit.

import { fork } from "node:child_process";

const SIGBUS_RETRY = Symbol("sigbus-retry");

export function createLane(o) {
  let child = null, sequence = 0;
  const spawnWorker = () => {
    const child = fork(o.worker, [], { execArgv: o.execArgv, stdio: ["ignore", "inherit", "inherit", "ipc"], serialization: "advanced" });
    return new Promise((res, rej) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), 120000);
      const onExit = (code, sig) => {
        clearTimeout(timer);
        rej(new Error(`worker process exited during init (${sig ?? code})`));
      };
      child.once("exit", onExit);
      child.once("message", (m) => {
        clearTimeout(timer);
        child.off("exit", onExit);
        if (m.ready) return res(child);
        // do not keep a process whose init failed (its IPC channel would keep the caller from exiting)
        child.kill("SIGKILL");
        rej(new Error(`worker process init failed: ${m.initError}`));
      });
      child.send({ init: o.init });
    });
  };

  const runJob = (child, job, timeout, retried) => new Promise((res) => {
    const id = sequence++;
    let done = false;
    const finish = (r, dead) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.off("message", onMsg);
      child.off("exit", onExit);
      if (dead) discard();
      res(r);
    };
    const onMsg = (m) => { if (m.id === id) finish(m.result, false); };
    const onExit = (code, sig) => finish(sig === "SIGBUS" && !retried ? SIGBUS_RETRY : o.onExit(`worker process exited (${sig ?? `exit ${code}`})`, sig), true);
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(o.onTimeout(), true);
    }, timeout);
    child.on("message", onMsg);
    child.on("exit", onExit);
    child.send({ id, job }, (err) => { if (err && !done) child.kill("SIGKILL"); });
  });

  function discard() { child = null; }
  const alive = () => child?.connected && child.exitCode === null && child.signalCode === null;
  return {
    async run(job, timeout = o.timeoutMs, retried = false) {
      if (!alive()) child = await spawnWorker();
      return runJob(child, job, timeout, retried || !o.retryBus);
    },
    async close() {
      if (!alive()) return;
      const gone = new Promise((r) => child.once("exit", r));
      child.send({ exit: true }, (err) => { if (err) child.kill("SIGKILL"); });
      await gone;
      discard();
    },
  };
}

/**
 * @param {object} o
 * @param {string} o.worker      worker entry file
 * @param {string[]} o.execArgv  node arguments (--import ts-loader etc.)
 * @param {unknown} o.init       init message
 * @param {number} o.jobs        number of parallel worker processes
 * @param {number} o.count       number of tasks
 * @param {(i: number) => { job: unknown } | { result: unknown }} o.task  task i: the job given to a worker, or a result directly without running
 * @param {number} o.timeoutMs   limit per task
 * @param {(detail: string) => unknown} o.onExit     result of the in-flight task when a worker exits
 * @param {() => unknown} o.onTimeout                result of a timed out task (the process already SIGKILLed)
 * @param {(finished: number) => void} [o.onProgress]
 * @param {(i: number) => void} [o.onRetry]           task i was rerun once due to SIGBUS
 * @returns {Promise<unknown[]>} results by index
 */
export async function runPool(o) {
  const results = new Array(o.count);
  let next = 0;
  let finished = 0;
  const lane = async () => {
    const worker = createLane({ ...o, retryBus: true });
    try {
      for (;;) {
        const i = next++;
        if (i >= o.count) break;
        const t = o.task(i);
        if ("result" in t) results[i] = t.result;
        else {
          let r = await worker.run(t.job);
          if (r === SIGBUS_RETRY) {
            o.onRetry?.(i);
            r = await worker.run(t.job, o.timeoutMs, true);
          }
          results[i] = r;
        }
        o.onProgress?.(++finished);
      }
    } finally {
      await worker.close();
    }
  };
  await Promise.all(Array.from({ length: Math.min(o.jobs, Math.max(1, o.count)) }, lane));
  return results;
}
