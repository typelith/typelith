// Single-reader LaunchHub invariants: buffering, SYSTEM_POLICY on concurrent reader, close/reopen without loss or duplication.
import { test } from "node:test";
import assert from "node:assert/strict";
import { LaunchHub } from "../src/host/launch-hub.ts";

const makeHub = (extra = {}) => new LaunchHub({
  materialize: raw => ({ args: [raw], urls: [], files: [] }),
  ...extra,
});

test("buffered launches reach the first reader; closing leaves unread launches for the next reader", async () => {
  const hub = makeHub();
  hub.enqueue("first");
  hub.enqueue("second");
  hub.enqueue("third");

  const f1 = hub.open();
  const r1 = f1[Symbol.asyncIterator]();
  assert.deepEqual((await r1.next()).value.args, ["first"]);
  await f1.close();
  assert.equal((await r1.next()).done, true);

  const f2 = hub.open();
  const r2 = f2[Symbol.asyncIterator]();
  assert.deepEqual((await r2.next()).value.args, ["second"]);
  assert.deepEqual((await r2.next()).value.args, ["third"]);
  await f2.close();
});

test("a second launches() while the first is open rejects at its first read with SYSTEM_POLICY", async () => {
  const hub = makeHub();
  const f1 = hub.open();
  const f2 = hub.open(); // must not throw synchronously
  await assert.rejects(f2[Symbol.asyncIterator]().next(), { code: "SYSTEM_POLICY" });
  assert.deepEqual(await f2[Symbol.asyncIterator]().next(), { done: true, value: undefined });
  await f2.close(); // closing the rejected feed must not release f1

  const f3 = hub.open();
  await assert.rejects(f3[Symbol.asyncIterator]().next(), { code: "SYSTEM_POLICY" });

  // Pre-aborted signal returns done immediately without tripping SYSTEM_POLICY or claiming the lock.
  assert.deepEqual(await hub.open({ signal: AbortSignal.abort() })[Symbol.asyncIterator]().next(), { done: true, value: undefined });

  hub.enqueue("for-f1");
  assert.deepEqual((await f1[Symbol.asyncIterator]().next()).value.args, ["for-f1"]);
  await f1.close();

  // After f1 closes, a new reader succeeds.
  const f4 = hub.open();
  hub.enqueue("for-f4");
  assert.deepEqual((await f4[Symbol.asyncIterator]().next()).value.args, ["for-f4"]);
  await f4.close();
});

test("closing a feed while a launch is being delivered never loses it and never delivers it twice", async () => {
  // Case 1: launch arrives while next() is awaiting, then feed closes before caller awaits the promise.
  const hub1 = makeHub();
  const f1 = hub1.open();
  const p1 = f1[Symbol.asyncIterator]().next();
  hub1.enqueue("delivered-before-close");
  await f1.close();
  const res1 = await p1;
  assert.equal(res1.done, false);
  assert.deepEqual(res1.value.args, ["delivered-before-close"]);

  // Reopening must NOT receive it a second time.
  const f1b = hub1.open();
  const p1b = f1b[Symbol.asyncIterator]().next();
  hub1.enqueue("next-one");
  assert.deepEqual((await p1b).value.args, ["next-one"]);
  await f1b.close();

  // Case 2: feed closes while next() is awaiting, then launch arrives immediately afterward.
  const hub2 = makeHub();
  const f2 = hub2.open();
  const p2 = f2[Symbol.asyncIterator]().next();
  const closing = f2.close();
  hub2.enqueue("arrived-after-close");
  await closing;
  assert.deepEqual(await p2, { done: true, value: undefined });

  // Reopening MUST receive the launch that arrived after close.
  const f2b = hub2.open();
  assert.deepEqual((await f2b[Symbol.asyncIterator]().next()).value.args, ["arrived-after-close"]);
  await f2b.close();

  // Case 3: external pull backlog (macOS / Android model) with wake + close race.
  const external = ["ext-1", "ext-2"];
  let wakeFn;
  let watchers = 0;
  const hub3 = makeHub({
    pullExternal: () => external.shift() ?? null,
    watch: wake => {
      watchers++;
      wakeFn = wake;
      return { async close() { watchers--; }, [Symbol.asyncDispose]() { return this.close(); } };
    },
  });
  const f3 = hub3.open();
  assert.equal(watchers, 0, "watcher starts lazily on first read");
  const r3 = f3[Symbol.asyncIterator]();
  assert.deepEqual((await r3.next()).value.args, ["ext-1"]);
  assert.equal(watchers, 1);
  await f3.close();
  assert.equal(watchers, 0);
  // Stale wake after close must not pull ext-2.
  wakeFn();
  assert.deepEqual(external, ["ext-2"]);

  const f3b = hub3.open();
  const r3b = f3b[Symbol.asyncIterator]();
  assert.deepEqual((await r3b.next()).value.args, ["ext-2"]);
  const pending = r3b.next();
  external.push("ext-3");
  wakeFn();
  await f3b.close();
  const got3 = await pending;
  assert.equal(got3.done, false);
  assert.deepEqual(got3.value.args, ["ext-3"]);
  assert.deepEqual(external, []);
});

test("aborting signal ends pending read, detaches watcher, and frees single-reader lock", async () => {
  let watchers = 0;
  const hub = makeHub({
    watch: () => {
      watchers++;
      return { async close() { watchers--; }, [Symbol.asyncDispose]() { return this.close(); } };
    },
  });
  const ac = new AbortController();
  const f = hub.open({ signal: ac.signal });
  const pending = f[Symbol.asyncIterator]().next();
  assert.equal(watchers, 1);
  ac.abort();
  assert.deepEqual(await pending, { done: true, value: undefined });
  assert.equal(watchers, 0);

  // Lock is free now.
  const f2 = hub.open();
  hub.enqueue("after-abort");
  assert.deepEqual((await f2[Symbol.asyncIterator]().next()).value.args, ["after-abort"]);
  await f2.close();
});
