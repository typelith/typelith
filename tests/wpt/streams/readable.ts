// Port of WPT streams/readable-streams/{general,default-reader,cancel,bad-strategies}.any.js (typed, static-subset form).
import { thenFn, h, assert_array_equals, assert_equals, assert_false, assert_throws_exactly, assert_throws_js, assert_true, assert_unreached, delay, flushAsyncEvents, promise_rejects_exactly, promise_rejects_js, promise_test, state, test } from "./harness.js";

const error1 = new Error("error1");
error1.name = "error1";

function chunkOf(r: ReadableStreamReadResult<unknown>): string {
  return (r.done ? "done" : "value") + ":" + String(r.value);
}

test(() => {
  new ReadableStream();
  new ReadableStream({});
  new ReadableStream(undefined);
}, "ReadableStream can be constructed with no errors");

test(() => {
  assert_throws_js("TypeError", () => new ReadableStream(null as unknown as undefined), "constructor should throw when the source is null");
}, "ReadableStream can't be constructed with garbage");

test(() => {
  assert_throws_js("TypeError", () => new ReadableStream({ type: "" as "bytes" }), "empty string type");
  assert_throws_js("TypeError", () => new ReadableStream({ type: "asdf" as "bytes" }), "asdf type");
  assert_throws_js("TypeError", () => new ReadableStream({ type: null as unknown as "bytes" }), "null type");
}, "ReadableStream can't be constructed with an invalid type");

test(() => {
  assert_throws_js("TypeError", () => { new ReadableStream({ start: "potato" as unknown as () => void }); }, "start");
}, "ReadableStream constructor should throw for non-function start arguments");

test(() => {
  assert_throws_js("TypeError", () => new ReadableStream({ cancel: "2" as unknown as () => void }), "cancel");
}, "ReadableStream constructor will not tolerate initial garbage as cancel argument");

test(() => {
  assert_throws_js("TypeError", () => new ReadableStream({ pull: {} as unknown as () => void }), "pull");
}, "ReadableStream constructor will not tolerate initial garbage as pull argument");

test(() => {
  let startCalled = false;
  const source = {
    start(): void {
      assert_equals(this, source, "source is this during start");
      startCalled = true;
    },
  };
  new ReadableStream(source);
  assert_true(startCalled);
}, "ReadableStream start should be called with the proper thisArg");

test(() => {
  new ReadableStream().getReader(undefined);
  new ReadableStream().getReader({});
  assert_throws_js("TypeError", () => new ReadableStream().getReader({ mode: "potato" as "byob" }));
}, "default ReadableStream getReader() should only accept mode:undefined");

promise_test(async () => {
  const rs = new ReadableStream<string>({
    start(c) {
      return delay(5).then(() => {
        c.enqueue("a");
        c.close();
      });
    },
  });
  const reader = rs.getReader();
  const r = await reader.read();
  assert_equals(chunkOf(r), "value:a");
  await reader.closed;
}, "ReadableStream start should be able to return a promise");

promise_test(async () => {
  const theError = new Error("rejected!");
  const rs = new ReadableStream({
    start() {
      return delay(1).then(() => {
        throw theError;
      });
    },
  });
  await promise_rejects_exactly(theError, rs.getReader().closed, "closed should reject with the same error");
}, "ReadableStream start should be able to return a promise and reject it");

promise_test(async () => {
  const log: string[] = [];
  const thenable: PromiseLike<void> = { then: thenFn("original then", log) };
  let pullCalled: () => void = () => {};
  const pulled = new Promise<void>((resolve) => { pullCalled = resolve; });
  new ReadableStream({
    start() {
      return thenable;
    },
    pull() {
      pullCalled();
      return new Promise<void>(() => {});
    },
  });
  thenable.then = thenFn("replacement then", log);
  await pulled;
  assert_array_equals(log, ["original then"], "then should be read when the start promise is resolved");
}, "ReadableStream start returning a thenable should use the then method present when start returns");

promise_test(async () => {
  const objects: unknown[] = [{ potato: "Give me more!" }, "test", 1];
  const rs = new ReadableStream<unknown>({
    start(c) {
      for (const o of objects) c.enqueue(o);
      c.close();
    },
  });
  const reader = rs.getReader();
  const r = await Promise.all([reader.read(), reader.read(), reader.read(), reader.closed]);
  const rr = r as [ReadableStreamReadResult<unknown>, ReadableStreamReadResult<unknown>, ReadableStreamReadResult<unknown>, unknown];
  assert_equals(rr[0].value, objects[0]);
  assert_equals(rr[1].value, objects[1]);
  assert_equals(rr[2].value, objects[2]);
  assert_false(rr[0].done);
}, "ReadableStream should be able to enqueue different objects.");

promise_test(async () => {
  const error = new Error("pull failure");
  const rs = new ReadableStream({
    pull() {
      return Promise.reject(error);
    },
  });
  const reader = rs.getReader();
  let closed = false;
  let read = false;
  await Promise.all([
    reader.closed.then(() => assert_unreached("closed should be rejected"), (e) => {
      closed = true;
      assert_false(read);
      assert_equals(e, error, "closed should be rejected with the thrown error");
    }),
    reader.read().then(() => assert_unreached("read() should be rejected"), (e) => {
      read = true;
      assert_true(closed);
      assert_equals(e, error, "read() should be rejected with the thrown error");
    }),
  ]);
}, "ReadableStream: if pull rejects, it should error the stream");

promise_test(async () => {
  let pullCount = 0;
  new ReadableStream({
    pull() {
      pullCount++;
    },
  });
  await flushAsyncEvents();
  assert_equals(pullCount, 1, "pull should be called once start finishes");
  await delay(10);
  assert_equals(pullCount, 1, "pull should be called exactly once");
}, "ReadableStream: should only call pull once upon starting the stream");

promise_test(async () => {
  let pullCount = 0;
  const rs = new ReadableStream<number>({
    pull(c) {
      if (pullCount > 0) c.enqueue(pullCount);
      ++pullCount;
    },
  });
  await flushAsyncEvents();
  assert_equals(pullCount, 1, "pull should be called once start finishes");
  const reader = rs.getReader();
  const read = reader.read();
  assert_equals(pullCount, 2, "pull should be called when read is called");
  const result = await read;
  assert_equals(pullCount, 3, "pull should be called again in reaction to calling read");
  assert_equals(chunkOf(result), "value:1");
}, "ReadableStream: should call pull when trying to read from a started, empty stream");

promise_test(async () => {
  let pullCount = 0;
  const rs = new ReadableStream<string>({
    start(c) {
      c.enqueue("a");
    },
    pull() {
      pullCount++;
    },
  });
  const read = rs.getReader().read();
  assert_equals(pullCount, 0, "calling read() should not cause pull to be called yet");
  await flushAsyncEvents();
  assert_equals(pullCount, 1, "pull should be called once start finishes");
  const r = await read;
  assert_equals(chunkOf(r), "value:a");
  assert_equals(pullCount, 1, "pull should not have been called again");
  await delay(10);
  assert_equals(pullCount, 1, "pull should not have been called again after delay");
}, "ReadableStream: should only call pull once on a non-empty stream read from before start fulfills");

promise_test(async () => {
  let pullCount = 0;
  const startPromise = Promise.resolve();
  const rs = new ReadableStream<string>({
    start(c) {
      c.enqueue("a");
      return startPromise;
    },
    pull() {
      pullCount++;
    },
  });
  await flushAsyncEvents();
  assert_equals(pullCount, 0, "a full queue suppresses pull");
  const r = await rs.getReader().read();
  assert_equals(chunkOf(r), "value:a");
  assert_equals(pullCount, 1, "pull is called after the read drains the queue");
}, "ReadableStream: should only call pull once on a non-empty stream read from after start fulfills");

promise_test(async () => {
  let timesCalled = 0;
  const rs = new ReadableStream<number>(
    {
      start(c) {
        c.enqueue(1);
        c.enqueue(2);
        c.enqueue(3);
        c.close();
      },
      pull() {
        ++timesCalled;
      },
    },
    { highWaterMark: 1 },
  );
  const reader = rs.getReader();
  assert_equals(chunkOf(await reader.read()), "value:1");
  assert_equals(chunkOf(await reader.read()), "value:2");
  assert_equals(chunkOf(await reader.read()), "value:3");
  assert_equals((await reader.read()).done, true);
  assert_equals(timesCalled, 0, "pull is never called on a closed-in-start stream");
}, "ReadableStream: should not call pull after start if the stream is now closed");

promise_test(async () => {
  let timesCalled = 0;
  const rs = new ReadableStream<number>(
    {
      start(c) {
        c.enqueue(1);
      },
      pull(c) {
        c.enqueue(++timesCalled + 1);
      },
    },
    { highWaterMark: 4 },
  );
  const reader = rs.getReader();
  await flushAsyncEvents();
  assert_equals(timesCalled, 3, "pull fills the queue up to the high water mark");
  const out: number[] = [];
  for (let i = 0; i < 4; i++) out.push((await reader.read()).value as number);
  assert_array_equals(out, [1, 2, 3, 4]);
}, "ReadableStream: pull is called repeatedly until highWaterMark is satisfied");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({
    start(c) {
      controller = c;
    },
  }, { highWaterMark: 0 });
  assert_equals(controller!.desiredSize, 0, "desiredSize starts at HWM");
  controller!.enqueue(1);
  assert_equals(controller!.desiredSize, -1);
  controller!.close();
  assert_equals(controller!.desiredSize, -1, "desiredSize still counts the queue while close is pending");
  assert_throws_js("TypeError", () => controller!.enqueue(2), "enqueue after close");
  assert_throws_js("TypeError", () => controller!.close(), "double close");
  const reader = rs.getReader();
  assert_equals(chunkOf(await reader.read()), "value:1");
  assert_equals((await reader.read()).done, true);
}, "ReadableStreamDefaultController: desiredSize and enqueue/close guards");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { controller = c; } });
  controller!.error(error1);
  assert_equals(controller!.desiredSize, null, "desiredSize is null when errored");
  assert_throws_js("TypeError", () => controller!.enqueue(1));
  assert_throws_js("TypeError", () => controller!.close());
  await promise_rejects_exactly(error1, rs.getReader().read());
}, "ReadableStream: errored controller has null desiredSize and refuses enqueue/close");

promise_test(async () => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); c.close(); } });
  const reader = rs.getReader();
  assert_true(rs.locked);
  assert_throws_js("TypeError", () => rs.getReader(), "second getReader on a locked stream");
  reader.releaseLock();
  assert_false(rs.locked);
  const r2 = rs.getReader();
  assert_equals(chunkOf(await r2.read()), "value:1");
  await promise_rejects_js("TypeError", reader.read(), "released reader read");
  await promise_rejects_js("TypeError", reader.closed, "released reader closed");
}, "ReadableStream: getReader, releaseLock and a released reader");

promise_test(async () => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); } });
  const reader = rs.getReader();
  const p = reader.read();
  const q = reader.read();
  reader.releaseLock();
  assert_equals(chunkOf(await p), "value:1");
  await promise_rejects_js("TypeError", q, "pending read rejected by releaseLock");
}, "ReadableStreamDefaultReader: releaseLock rejects pending read requests");

promise_test(async () => {
  const rs = new ReadableStream<number>({});
  const reader = rs.getReader();
  const closedPromise = reader.closed;
  reader.releaseLock();
  await promise_rejects_js("TypeError", closedPromise);
  assert_equals(await state(reader.closed), "rejected");
  reader.releaseLock();
}, "ReadableStreamDefaultReader: closed rejects with TypeError after releaseLock on an open stream");

promise_test(async () => {
  const rs = new ReadableStream<number>({ start(c) { c.close(); } });
  const reader = rs.getReader();
  await reader.closed;
  reader.releaseLock();
  await promise_rejects_js("TypeError", reader.closed);
  const r2 = rs.getReader();
  assert_equals((await r2.read()).done, true);
}, "ReadableStreamDefaultReader: closed stays rejected after releaseLock on a closed stream");

promise_test(async () => {
  const rs = new ReadableStream<number>({ start(c) { c.error(error1); } });
  const reader = rs.getReader();
  await promise_rejects_exactly(error1, reader.closed);
  reader.releaseLock();
  await promise_rejects_js("TypeError", reader.closed);
}, "ReadableStreamDefaultReader: closed is replaced with a TypeError rejection after releaseLock on an errored stream");

promise_test(async () => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.close(); } });
  const reader = rs.getReader();
  const log: string[] = [];
  const a = reader.read().then((r) => { log.push("read1 " + chunkOf(r)); });
  const b = reader.read().then((r) => { log.push("read2 " + chunkOf(r)); });
  const c = reader.closed.then(() => { log.push("closed"); });
  await Promise.all([a, b, c]);
  assert_array_equals(log, ["read1 value:1", "read2 done:undefined", "closed"], "ordering of read and closed settlements");
}, "ReadableStreamDefaultReader: closed settles after the final read");

promise_test(async () => {
  const log: string[] = [];
  const rs = new ReadableStream<number>({
    start(c) { c.enqueue(1); },
    cancel(reason) { log.push("cancel " + String(reason)); },
  });
  const reader = rs.getReader();
  const cancelled = reader.cancel("why").then(() => { log.push("cancel fulfilled"); });
  const closed = reader.closed.then(() => { log.push("closed fulfilled"); });
  await Promise.all([cancelled, closed]);
  assert_array_equals(log, ["cancel why", "closed fulfilled", "cancel fulfilled"]);
  assert_equals((await reader.read()).done, true);
}, "ReadableStreamDefaultReader: cancel() ordering relative to closed");

// --- cancel.any.js
test(() => {
  let recordedReason: unknown;
  const rs = new ReadableStream({
    cancel(reason) {
      recordedReason = reason;
    },
  });
  const passedReason = new Error("Sorry, it just wasn't meant to be.");
  h(rs.cancel(passedReason));
  assert_equals(recordedReason, passedReason);
}, "ReadableStream cancellation: cancel(reason) should pass through the given reason to the underlying source");

promise_test(async () => {
  const rs = new ReadableStream<string>({
    start(c) {
      c.enqueue("a");
      c.close();
    },
    cancel() {
      assert_unreached("underlying source cancel() should not have been called");
    },
  });
  const reader = rs.getReader();
  await promise_rejects_js("TypeError", rs.cancel());
  const result = await reader.read();
  assert_equals(chunkOf(result), "value:a");
  await reader.closed;
}, "ReadableStream cancellation: cancel() on a locked stream should fail and not call the underlying source cancel");

promise_test(async () => {
  let cancelReceived = false;
  const cancelReason = new Error("I am tired of this stream, I prefer to cancel it");
  const rs = new ReadableStream({
    cancel(reason) {
      cancelReceived = true;
      assert_equals(reason, cancelReason);
    },
  });
  await rs.cancel(cancelReason);
  assert_true(cancelReceived);
}, "ReadableStream cancellation: should fulfill promise when cancel callback went fine");

promise_test(async () => {
  const thrownError = new Error("test");
  let cancelCalled = false;
  const rs = new ReadableStream({
    cancel() {
      cancelCalled = true;
      throw thrownError;
    },
  });
  await promise_rejects_exactly(thrownError, rs.cancel("test"));
  assert_true(cancelCalled);
}, "ReadableStream cancellation: should reject promise when cancel callback raises an exception");

promise_test(async () => {
  const cancelReason = new Error("test");
  const rs = new ReadableStream({
    cancel() {
      return new Promise<void>((resolve) => { setTimeout(resolve, 1); });
    },
  });
  const t0 = state(rs.cancel(cancelReason));
  assert_equals(await t0, "fulfilled");
}, "ReadableStream cancellation: if the underlying source's cancel method returns a promise, the promise returned by cancel() should fulfill when that one does");

promise_test(async () => {
  let rejectFn: (e: unknown) => void = () => {};
  const rs = new ReadableStream({
    cancel() {
      return new Promise<void>((_, reject) => { rejectFn = reject; });
    },
  });
  const p = rs.cancel();
  rejectFn(error1);
  await promise_rejects_exactly(error1, p);
}, "ReadableStream cancellation: if the underlying source's cancel method returns a promise, the promise returned by cancel() should reject when that one does");

promise_test(async () => {
  let cancelCount = 0;
  const rs = new ReadableStream({
    start(c) { c.enqueue("a"); },
    cancel() { cancelCount++; },
  });
  const a = rs.cancel();
  const b = rs.cancel();
  await Promise.all([a, b]);
  assert_equals(cancelCount, 1, "second cancel on a closed stream does not call the source again");
  const reader = rs.getReader();
  assert_equals((await reader.read()).done, true, "cancelled stream reads as closed");
}, "ReadableStream cancellation: cancel() twice only calls the underlying source once and leaves the stream closed");

promise_test(async () => {
  const rs = new ReadableStream({ start(c) { c.error(error1); } });
  await promise_rejects_exactly(error1, rs.cancel("x"), "cancel on an errored stream rejects with the stored error");
}, "ReadableStream cancellation: cancel() on an errored stream rejects with its error");

promise_test(async () => {
  const rs = new ReadableStream({ start(c) { c.close(); } });
  assert_equals(await rs.cancel("x"), undefined, "cancel on a closed stream fulfills");
}, "ReadableStream cancellation: cancel() on a closed stream fulfills");

promise_test(async () => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); } });
  const reader = rs.getReader();
  const read = reader.read();
  const log: string[] = [];
  const cancelled = reader.cancel().then(() => log.push("cancel"));
  const r = await read;
  log.push("read " + chunkOf(r));
  await cancelled;
  assert_array_equals(log, ["read value:1", "cancel"]);
}, "ReadableStreamDefaultReader: cancel() after an already-satisfied read still resolves in order");

// --- bad-strategies.any.js
test(() => {
  const theError = new Error("a unique string");
  assert_throws_exactly(theError, () => {
    new ReadableStream({}, {
      get size(): (c: unknown) => number { throw theError; },
      highWaterMark: 5,
    });
  }, "construction should re-throw the error");
}, "Readable stream: throwing strategy.size getter");

test(() => {
  assert_throws_js("RangeError", () => new ReadableStream({}, { highWaterMark: -1 }), "negative HWM");
  assert_throws_js("RangeError", () => new ReadableStream({}, { highWaterMark: NaN }), "NaN HWM");
  assert_throws_js("RangeError", () => new ReadableStream({}, { highWaterMark: Infinity - Infinity }), "NaN HWM computed");
}, "Readable stream: invalid strategy.highWaterMark");

test(() => {
  assert_throws_js("TypeError", () => new ReadableStream({}, { size: "a" as unknown as () => number, highWaterMark: 1 }), "non-function size");
}, "Readable stream: invalid strategy.size");

test(() => {
  const theError = new Error("a unique string");
  const rs = new ReadableStream<number>({
    start(c) {
      assert_throws_exactly(theError, () => c.enqueue(1), "enqueue should re-throw the size error");
      assert_equals(c.desiredSize, null, "controller is errored");
    },
  }, {
    size() { throw theError; },
    highWaterMark: 5,
  });
  assert_true(rs.locked === false);
}, "Readable stream: strategy.size throwing errors the stream");

test(() => {
  const rs = new ReadableStream<number>({
    start(c) {
      assert_throws_js("RangeError", () => c.enqueue(1), "size returns NaN");
    },
  }, { size() { return NaN; }, highWaterMark: 5 });
  assert_false(rs.locked);
  const rs2 = new ReadableStream<number>({
    start(c) {
      assert_throws_js("RangeError", () => c.enqueue(1), "size returns Infinity");
    },
  }, { size() { return Infinity; }, highWaterMark: 5 });
  assert_false(rs2.locked);
  const rs3 = new ReadableStream<number>({
    start(c) {
      assert_throws_js("RangeError", () => c.enqueue(1), "size returns negative");
    },
  }, { size() { return -1; }, highWaterMark: 5 });
  assert_false(rs3.locked);
}, "Readable stream: invalid strategy.size return value");

promise_test(async () => {
  const rs = new ReadableStream<number>({
    start(c) {
      try { c.enqueue(1); } catch (_e) { /* expected */ }
    },
  }, { size() { return NaN; }, highWaterMark: 5 });
  await promise_rejects_js("RangeError", rs.getReader().read(), "the stream errored with the size RangeError");
}, "Readable stream: a bad size return value errors the stream with a RangeError");
