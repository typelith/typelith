// BE-6.5 / R71 (B73): every pool request and every close() settles exactly once, whatever the Worker does.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";

import { TaskPool } from "../src/driver/workers/scheduler.ts";
import { adaptDriverWorker, serveDriverWorker } from "../src/driver/workers/worker-adapter.ts";
import { createNodeWorkerHost } from "../../host-node/src/driver-pool.mjs";

const LIMIT = { timeout: 5000 };
const tick = () => new Promise(resolve => setImmediate(resolve));

/** A pool over hand-driven Workers: the test delivers replies and failures itself. */
function manual(max, overrides = () => ({})) {
  const workers = [];
  const pool = TaskPool.open({ logicalCpus: max, spawn() {
    const index = workers.length;
    const worker = {
      posted: [], terminated: 0,
      post(message) { worker.posted.push(message); },
      onMessage(handler) { worker.reply = handler; },
      onError(handler) { worker.fail = handler; },
      async terminate() { worker.terminated++; },
      ...overrides(index),
    };
    workers.push(worker);
    return worker;
  } }, { libllvm: undefined }, max);
  return { pool, workers };
}

/** Counts the terminal states of a request (a second one would be a second log entry). */
function watch(promise) {
  const seen = [];
  promise.then(value => seen.push(["ok", value]), error => seen.push(["error", error.message]));
  return seen;
}

function assertDrained(pool) {
  assert.equal(pool.queue.length, 0);
  assert.deepEqual(pool.slots.map(slot => slot.current), pool.slots.map(() => undefined));
}

describe("TaskPool settles every request (R71)", () => {
  it("a post that throws rejects its request and the others run elsewhere", LIMIT, async () => {
    const { pool, workers } = manual(2, index => index === 0 ? { post() { throw new Error("post broke"); } } : {});
    const bad = pool.run("bad", 2), good = pool.run("good", 1);
    await assert.rejects(bad, /post broke/);
    assert.deepEqual(workers[1].posted, ["good"]);
    workers[1].reply("done");
    assert.equal(await good, "done");
    await pool.close();
    assert.deepEqual(workers.map(worker => worker.terminated), [1, 1]);
    assertDrained(pool);
  });

  it("a first Worker that cannot start rejects the queue with the cause", LIMIT, async () => {
    const pool = TaskPool.open({ logicalCpus: 2, spawn() { throw new Error("no thread"); } }, { libllvm: undefined }, 2);
    const requests = [pool.run(1, 1), pool.run(2, 1)];
    for (const request of requests) await assert.rejects(request, /no thread/);
    await assert.rejects(pool.run(3, 1), /no thread/);
    await pool.close();
    assertDrained(pool);
  });

  it("a later Worker that cannot start leaves its work to the live one", LIMIT, async () => {
    const { pool, workers } = manual(3, index => { if (index > 0) throw new Error("no thread"); return {}; });
    const a = pool.run("a", 2), b = pool.run("b", 1);
    await tick();
    workers[0].reply("A");
    assert.equal(await a, "A");
    assert.deepEqual(workers[0].posted, ["a", "b"]);
    workers[0].reply("B");
    assert.equal(await b, "B");
    await pool.close();
    assertDrained(pool);
  });

  it("a dead Worker does not close a pool that may still start another", LIMIT, async () => {
    const { pool, workers } = manual(2);
    const first = pool.run("first", 1);
    await tick();
    workers[0].fail(new Error("died"));
    await assert.rejects(first, /died/);
    const second = pool.run("second", 1);
    await tick();
    workers[1].reply("ok");
    assert.equal(await second, "ok");
    await pool.close();
  });

  it("Workers that die together reject running and queued requests once", LIMIT, async () => {
    const { pool, workers } = manual(2);
    const seen = [3, 2, 1, 0].map(cost => watch(pool.run(cost, cost)));
    await tick();
    for (const worker of workers.slice()) { worker.fail(new Error("died")); worker.fail(new Error("again")); }
    await tick();
    assert.deepEqual(seen.map(log => log.length), [1, 1, 1, 1]);
    assert.ok(seen.every(([[state, message]]) => state === "error" && /died|again/.test(message)));
    await pool.close();
    assertDrained(pool);
  });

  it("a reply after the Worker failed reaches no other request", LIMIT, async () => {
    const { pool, workers } = manual(1);
    const seen = watch(pool.run("x", 1));
    await tick();
    workers[0].fail(new Error("died"));
    workers[0].reply("late");
    await tick();
    assert.equal(seen.length, 1);
    assert.match(seen[0][1], /died/);
    await pool.close();
    workers[0].reply("later still");
    await tick();
    assert.equal(seen.length, 1);
  });

  it("close lets a running request finish, rejects queued and new ones", LIMIT, async () => {
    let exit;
    const { pool, workers } = manual(1, () => ({ terminate: () => new Promise(resolve => { exit = resolve; }) }));
    const running = pool.run("running", 2), queued = pool.run("queued", 1);
    await tick();
    const closing = pool.close();
    await assert.rejects(queued, /TaskPool is closed/);
    await assert.rejects(pool.run("new", 1), /TaskPool is closed/);
    let second = false;
    const again = pool.close().then(() => { second = true; });
    await tick();
    assert.equal(second, false, "a second close waits for the first");
    workers[0].reply("finished");
    assert.equal(await running, "finished");
    exit();
    await Promise.all([closing, again]);
    assertDrained(pool);
  });

  it("close rejects a request whose Worker ended without a reply", LIMIT, async () => {
    const { pool, workers } = manual(1);
    const seen = watch(pool.run("running", 1));
    await tick();
    await pool.close();
    await tick();
    assert.equal(seen.length, 1);
    assert.match(seen[0][1], /TaskPool is closed/);
    workers[0].reply("late");
    await tick();
    assert.equal(seen.length, 1);
    assertDrained(pool);
  });

  it("one failing termination neither skips the other Workers nor disappears", LIMIT, async () => {
    const ended = [];
    const { pool } = manual(3, index => ({ terminate() {
      if (index === 0) throw new Error("sync stop");
      if (index === 1) return Promise.reject(new Error("async stop"));
      return tick().then(() => { ended.push(index); });
    } }));
    const seen = [3, 2, 1].map(cost => watch(pool.run(cost, cost)));
    await tick();
    await assert.rejects(pool.close(), /sync stop.*async stop/);
    assert.deepEqual(ended, [2]);
    await tick();
    assert.deepEqual(seen.map(log => log.length), [1, 1, 1]);
    assertDrained(pool);
  });
});

/** A real worker_threads Worker that serves the driver protocol's message shapes with the given body. */
function realPool(body, max = 1) {
  const source = `const { parentPort } = require("node:worker_threads");
    parentPort.on("message", task => { ${body} });`;
  return TaskPool.open({ logicalCpus: max, spawn: () => adaptDriverWorker(new Worker(source, { eval: true })) },
    { libllvm: undefined }, max);
}
const task = text => ({ kind: "llvm", text });

describe("adaptDriverWorker classifies the end of a Worker (R71)", () => {
  it("exit code 0 with a request in flight is unexpected", LIMIT, async () => {
    const pool = realPool(`process.exit(0);`);
    const running = pool.run(task("a"), 2), queued = pool.run(task("b"), 1);
    await assert.rejects(running, /exited with 0/);
    await assert.rejects(queued, /exited with 0/);
    await pool.close();
    assertDrained(pool);
  });

  it("a nonzero exit is unexpected too", LIMIT, async () => {
    const pool = realPool(`process.exit(3);`);
    await assert.rejects(pool.run(task("a"), 1), /exited with 3/);
    await pool.close();
  });

  it("an uncaught error is reported once, not again by its exit", LIMIT, async () => {
    const errors = [];
    const worker = adaptDriverWorker(new Worker(`throw new Error("startup broke");`, { eval: true }));
    worker.onMessage(() => {});
    worker.onError(error => errors.push(error.message));
    await worker.terminate().catch(() => {});
    assert.deepEqual(errors, ["startup broke"]);
  });

  it("an error raised while closing rejects close", LIMIT, async () => {
    const pool = realPool(`if (task.kind === "close") throw new Error("dispose broke"); parentPort.postMessage(task.text);`);
    assert.equal(await pool.run(task("a"), 1), "a");
    await assert.rejects(pool.close(), /dispose broke/);
  });

  it("a requested close answers the request in flight, then ends quietly", LIMIT, async () => {
    const pool = realPool(`if (task.kind === "close") parentPort.close(); else parentPort.postMessage(task.text);`);
    const running = pool.run(task("a"), 1);
    await tick();
    await pool.close();
    assert.equal(await running, "a");
  });

  it("a Worker that cannot take the close message is stopped", LIMIT, async () => {
    const thread = new Worker(`setInterval(() => {}, 1000);`, { eval: true });
    thread.postMessage = () => { throw new Error("channel broke"); };
    const worker = adaptDriverWorker(thread);
    worker.onError(() => {});
    await worker.terminate();
    assert.equal(thread.threadId, -1);
  });
});

it("a reply the Node host cannot decode rejects its request", { timeout: 60_000 }, async () => {
  let thread;
  process.once("worker", worker => { thread = worker; });
  const pool = TaskPool.open(createNodeWorkerHost(), { libllvm: undefined }, 1);
  const running = watch(pool.run(task("a"), 2)), queued = watch(pool.run(task("b"), 1));
  await tick();
  thread.emit("messageerror", new Error("undecodable reply"));
  await tick();
  assert.match(running[0]?.[1] ?? "still pending", /undecodable reply/);
  assert.match(queued[0]?.[1] ?? "still pending", /undecodable reply/);
  await pool.close();
  assert.deepEqual([running.length, queued.length], [1, 1]);
  assert.equal(thread.threadId, -1);
  assertDrained(pool);
});

it("a request the Node Worker cannot decode is rejected", { timeout: 60_000 }, async () => {
  // A cloneable whose class the receiver cannot find: posting succeeds, decoding fails.
  const request = new Blob([]);
  const clone = Object.getOwnPropertySymbols(Blob.prototype).find(s => s.description === "messaging_clone_symbol");
  request[clone] = () => ({ data: {}, deserializeInfo: "internal/no_such_module:None" });
  const pool = TaskPool.open(createNodeWorkerHost(), { libllvm: undefined }, 1);
  const pending = new Promise(resolve => setTimeout(resolve, 20_000, "still pending").unref());
  const outcome = pool.run({ kind: "llvm", request }, 1).then(() => "answered", error => error.message);
  try { assert.match(await Promise.race([outcome, pending]), /no_such_module/); } finally { await pool.close(); }
  assertDrained(pool);
});

it("serveDriverWorker closes its port even when dispose fails", () => {
  let deliver, closed = 0;
  serveDriverWorker({ on(_event, listener) { deliver = listener; }, postMessage() {}, close() { closed++; } },
    { handle() {}, dispose() { throw new Error("dispose broke"); } });
  assert.throws(() => deliver({ kind: "close" }), /dispose broke/);
  assert.equal(closed, 1);
});
