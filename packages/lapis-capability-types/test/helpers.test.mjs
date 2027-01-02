import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { getEventListeners } from "node:events";
import { eachChunk, ownBytes, PlatformError } from "../src/index.ts";
import { aborted, latestFeed, queued, queuedFeed } from "../src/feed.ts";
import { assertHost } from "./support/contracts.mjs";

test("browser teardown completes after a failed spawn", async t => {
  const previous = process.env.CHROME;
  process.env.CHROME = join(tmpdir(), crypto.randomUUID(), "missing-browser");
  try {
    const { inBrowser } = await import("./support/browser.mjs?missing");
    await assert.rejects(inBrowser(t, [], ""), { code: "ENOENT" });
  } finally {
    if (previous === undefined) delete process.env.CHROME;
    else process.env.CHROME = previous;
  }
});

test("eachChunk gives the chunks in order, and cancels the source when the writer fails without waiting for it", async () => {
  const bytes = numbers => new Uint8Array(numbers);
  const written = [];
  await eachChunk(ReadableStream.from([bytes([1, 2]), bytes([]), bytes([3])]), async chunk => { written.push([...chunk]); });
  assert.deepEqual(written, [[1, 2], [3]]);

  const full = new Error("disk full");
  let cancelled;
  const source = new ReadableStream({
    pull(controller) { controller.enqueue(bytes([1])); },
    cancel(reason) { cancelled = reason; return new Promise(() => {}); },
  });
  await assert.rejects(eachChunk(source, () => { throw full; }), e => e === full);
  assert.equal(cancelled, full);
  assert.equal(source.locked, false);
});

test("EventFeed.fail() drains queued items, rejects once, then returns done", async () => {
  const feed = queuedFeed(() => {});
  feed.push("a");
  feed.push("b");
  const err = new PlatformError("HARDWARE_UNAVAILABLE", "lost");
  feed.fail(err);
  feed.push("ignored");

  const it = feed[Symbol.asyncIterator]();
  assert.deepEqual(await it.next(), { done: false, value: "a" });
  assert.deepEqual(await it.next(), { done: false, value: "b" });
  await assert.rejects(it.next(), e => e === err);
  assert.deepEqual(await it.next(), { done: true, value: undefined });
});

test("EventFeed.fail() after synchronous push() while awaiting delivers value then rejects once then done", async () => {
  const feed = queuedFeed(() => {});
  const it = feed[Symbol.asyncIterator]();
  const err = new Error("boom");
  const first = it.next();
  feed.push("first");
  feed.fail(err);

  assert.deepEqual(await first, { done: false, value: "first" });
  await assert.rejects(it.next(), e => e === err);
  assert.deepEqual(await it.next(), { done: true, value: undefined });
});

test("EventFeed.close() clears any unconsumed failure so next() returns done", async () => {
  const err = new PlatformError("HARDWARE_UNAVAILABLE", "lost");

  // Unconsumed failure with empty queue
  const f1 = queuedFeed(() => {});
  f1.fail(err);
  await f1.close();
  assert.deepEqual(await f1[Symbol.asyncIterator]().next(), { done: true, value: undefined });

  // Unconsumed failure with queued item and discardOnClose: false drains item then returns done
  const f2 = queuedFeed(() => {}, { discardOnClose: false });
  f2.push("a");
  f2.fail(err);
  await f2.close();
  const it2 = f2[Symbol.asyncIterator]();
  assert.deepEqual(await it2.next(), { done: false, value: "a" });
  assert.deepEqual(await it2.next(), { done: true, value: undefined });

  // Unconsumed failure with queued item and discardOnClose: true returns done immediately
  const f3 = queuedFeed(() => {}, { discardOnClose: true });
  f3.push("a");
  f3.fail(err);
  await f3.close();
  assert.deepEqual(await f3[Symbol.asyncIterator]().next(), { done: true, value: undefined });
});

test("queuedFeed takes an options object (no positional booleans) and always rejects concurrent reads", async () => {
  const keep = queuedFeed(() => {}, { discardOnClose: false });
  keep.push("a");
  await keep.close();
  const kIt = keep[Symbol.asyncIterator]();
  assert.deepEqual(await kIt.next(), { done: false, value: "a" });
  assert.deepEqual(await kIt.next(), { done: true, value: undefined });

  const drop = queuedFeed(() => {}, { discardOnClose: true });
  drop.push("a");
  await drop.close();
  assert.deepEqual(await drop[Symbol.asyncIterator]().next(), { done: true, value: undefined });

  // No concurrent-reader escape hatch (even if extra arguments are passed)
  const strict = /** @type {any} */ (queuedFeed)(() => {}, undefined, true);
  const sIt = strict[Symbol.asyncIterator]();
  const s1 = sIt.next();
  await assert.rejects(sIt.next(), TypeError);
  strict.end();
  assert.deepEqual(await s1, { done: true, value: undefined });
});

test("the caller's signal ends a subscription: a waiting reader, an unread event and one that never started", async () => {
  const caller = new AbortController();
  const log = [];
  const start = async (emit, signal) => {
    log.push("start");
    emit("early");
    await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
    log.push("stop");
  };
  const waiting = queued(start, caller.signal)[Symbol.asyncIterator](), unread = queued(start, caller.signal)[Symbol.asyncIterator]();
  assert.deepEqual(await waiting.next(), { done: false, value: "early" });
  const next = waiting.next();
  caller.abort();
  assert.deepEqual(await next, { done: true, value: undefined });
  assert.deepEqual(await unread.next(), { done: false, value: "early" }, "what arrived before the abort is not lost");
  assert.deepEqual(await unread.next(), { done: true, value: undefined });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(log, ["start", "start", "stop", "stop"]);
  assert.deepEqual(await queued(start, caller.signal)[Symbol.asyncIterator]().next(), { done: true, value: undefined });
  assert.equal(log.length, 4, "not started");
});

test("assertHost validates direct @lapisui/capability-types root imports and rejects stray host branches", () => {
  const root = mkdtempSync(join(tmpdir(), "assert-host-"));
  try {
    const entry = (dir, text) => {
      const path = join(root, "packages", dir, "src", "index.ts");
      mkdirSync(join(root, "packages", dir, "src"), { recursive: true });
      writeFileSync(path, text);
      return path;
    };
    const core = entry("lapis-capability-types", "export {};\n");
    const good = entry("device", 'export { PlatformError } from "@lapisui/capability-types";\n');
    const clean = [good, core];
    assert.equal(assertHost(clean, "device", null), "lapis-capability-types/src/index.ts");
    assert.throws(
      () => assertHost([...clean, join(root, "packages/device/src/host/linux.ts")], "device", null),
      /device\/src\/host\//,
    );
    // another package pulling capability-types into the graph must not satisfy the check
    const bad = entry("device", 'export type * from "./contract.ts";\n');
    assert.throws(() => assertHost([bad, core], "device", null), /imports @lapisui\/capability-types directly/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ownBytes keeps bytes that are the program's own and copies those of shared memory", () => {
  const own = Uint8Array.of(1, 2, 3, 4).subarray(1, 3), kept = ownBytes(own);
  assert.equal(kept.buffer, own.buffer);
  assert.deepEqual([...kept], [2, 3]);

  const shared = new Uint8Array(new SharedArrayBuffer(4), 1, 2);
  shared.set([2, 3]);
  const copy = ownBytes(shared);
  shared[0] = 9;
  assert.ok(copy.buffer instanceof ArrayBuffer);
  assert.deepEqual([...copy], [2, 3]);
});

test("EventFeed.fail() releases the producer once, and close() still reports that release", async () => {
  let released = 0;
  const feed = queuedFeed(async () => { released++; throw new Error("release"); });
  feed.fail(new Error("producer"));
  await assert.rejects(feed.next(), /producer/);
  assert.equal(released, 1);
  await assert.rejects(feed.close(), /release/);
  assert.equal(released, 1);
});

test("EventFeed.close() runs cleanup only once on synchronous re-entrant close()", async () => {
  let count = 0;
  let reentrant;
  const feed = queuedFeed(() => {
    count++;
    if (count === 1) reentrant = feed.close();
  });
  const outer = feed.close();
  assert.equal(outer, reentrant);
  await outer;
  assert.equal(count, 1);
});

test("queued/latest end() finishes cleanly, preserves queued items, aborts producer signal, and removes outer listener", async () => {
  const caller = new AbortController();
  let stopped = 0;
  const feed = queued(async (emit, signal, end) => {
    emit("one");
    end();
    await aborted(signal);
    stopped++;
  }, caller.signal);
  assert.deepEqual(await Array.fromAsync(feed), ["one"]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, 1);
  assert.equal(getEventListeners(caller.signal, "abort").length, 0);
});

test("latestFeed/queuedFeed signal option closes on abort, skips cleanup when pre-aborted, and detaches on close/end", async () => {
  let cleanups = 0;
  const pre = latestFeed(() => { cleanups++; }, { signal: AbortSignal.abort() });
  assert.equal(pre.closed, true);
  assert.equal((await pre.next()).done, true);
  await pre.close();
  assert.equal(cleanups, 0);

  const caller = new AbortController();
  const live = queuedFeed(() => { cleanups++; }, { signal: caller.signal });
  assert.equal(getEventListeners(caller.signal, "abort").length, 1);
  const waiting = live.next();
  caller.abort();
  assert.equal((await waiting).done, true);
  assert.equal(cleanups, 1);
  assert.equal(getEventListeners(caller.signal, "abort").length, 0);

  const caller2 = new AbortController();
  const ended = queuedFeed(() => { cleanups++; }, { signal: caller2.signal });
  ended.end();
  assert.equal(getEventListeners(caller2.signal, "abort").length, 0);
});
