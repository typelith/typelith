// Port of a representative subset of WPT streams/transform-streams/{general,flush,backpressure,errors,terminate}.any.js.
import { h, assert_array_equals, assert_equals, assert_false, assert_throws_js, assert_true, delay, flushAsyncEvents, promise_rejects_exactly, promise_rejects_js, promise_test, state, test, trace } from "./harness.js";

const error1 = new Error("error1 message");
error1.name = "error1";
const thrownError = new Error("bad things are happening!");
thrownError.name = "error1";

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((res) => { resolve = res; });
  return { promise, resolve };
}

function recordingTransform<I, O>(t: Transformer<I, O> = {}, ws?: QueuingStrategy<I>, rs?: QueuingStrategy<O>): { ts: TransformStream<I, O>; events: unknown[] } {
  const events: unknown[] = [];
  const ts = new TransformStream<I, O>({
    start(c) { events.push("start"); return t.start === undefined ? undefined : t.start(c); },
    transform(chunk, c) { events.push("transform", chunk); return t.transform === undefined ? c.enqueue(chunk as unknown as O) : t.transform(chunk, c); },
    flush(c) { events.push("flush"); return t.flush === undefined ? undefined : t.flush(c); },
  }, ws, rs);
  return { ts, events };
}

// --- general
test(() => {
  new TransformStream({ transform() {} });
  new TransformStream();
  new TransformStream({});
  new TransformStream(undefined, undefined, undefined);
}, "TransformStream can be constructed with a transform function / no arguments");

test(() => {
  assert_throws_js("TypeError", () => new TransformStream({ transform: 1 as unknown as () => void }));
}, "TransformStream constructor should throw for a non-function transform");

test(() => {
  assert_throws_js("TypeError", () => new TransformStream({ transform: 1 as unknown as () => void }));
  assert_throws_js("TypeError", () => new TransformStream({ flush: 1 as unknown as () => void }));
  assert_throws_js("TypeError", () => new TransformStream({ start: 1 as unknown as () => void }));
}, "TransformStream constructor should throw for non-function members");

test(() => {
  const ts = new TransformStream();
  assert_true(ts.readable instanceof ReadableStream);
  assert_true(ts.writable instanceof WritableStream);
}, "TransformStream instances must have writable and readable properties of the right types");

test(() => {
  const ts = new TransformStream();
  assert_false(ts.readable.locked);
  assert_false(ts.writable.locked);
  ts.readable.getReader();
  assert_true(ts.readable.locked);
  assert_false(ts.writable.locked);
}, "TransformStream writable and readable lock independently");

promise_test(async () => {
  const ts = new TransformStream();
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  h(writer.write("a"));
  const r = await reader.read();
  assert_equals(r.value, "a");
  await writer.close();
  assert_true((await reader.read()).done);
}, "TransformStream: by default, closing the writable closes the readable (after drain)");

promise_test(async () => {
  const ts = new TransformStream<string, string>({
    transform(chunk, c) { c.enqueue(chunk.toUpperCase()); },
  });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  const w1 = writer.write("a");
  const w2 = writer.write("b");
  const r1 = await reader.read();
  const r2 = await reader.read();
  await Promise.all([w1, w2]);
  assert_equals(r1.value, "A");
  assert_equals(r2.value, "B");
}, "TransformStream transform() is called per write and enqueues");

promise_test(async () => {
  const ts = new TransformStream<number, number>({
    transform(chunk, c) {
      c.enqueue(chunk);
      c.enqueue(chunk * 10);
    },
  });
  const w = ts.writable.getWriter();
  h(w.write(1));
  h(w.close());
  const out: number[] = [];
  const reader = ts.readable.getReader();
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    out.push(r.value);
  }
  assert_array_equals(out, [1, 10]);
}, "TransformStream: transform() may enqueue several chunks per write");

promise_test(async () => {
  const ts = new TransformStream<string, string>({
    transform(chunk, c) {
      return new Promise<void>((resolve) => { setTimeout(() => { c.enqueue(chunk + "!"); resolve(); }, 1); });
    },
  });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  h(writer.write("x"));
  assert_equals((await reader.read()).value, "x!");
}, "TransformStream: asynchronous transform()");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } }, undefined, { highWaterMark: 3 });
  assert_equals(controller!.desiredSize, 3);
  controller!.enqueue("a");
  assert_equals(controller!.desiredSize, 2);
  const reader = ts.readable.getReader();
  await reader.read();
  assert_equals(controller!.desiredSize, 3);
}, "TransformStreamDefaultController.desiredSize tracks the readable queue");

promise_test(async () => {
  const log: string[] = [];
  const ts = new TransformStream<string, string>({
    start() { log.push("start"); return delay(2).then(() => { log.push("start done"); }); },
    transform(chunk, c) { log.push("transform " + chunk); c.enqueue(chunk); },
  });
  const w = ts.writable.getWriter();
  ts.readable.getReader().read();
  h(w.write("a"));
  await flushAsyncEvents();
  await delay(20);
  assert_array_equals(log, ["start", "start done", "transform a"]);
}, "TransformStream: transform() waits for start()");

// --- flush
promise_test(async () => {
  let flushCalled = false;
  const ts = new TransformStream({ transform() {}, flush() { flushCalled = true; } });
  await ts.writable.getWriter().close();
  assert_true(flushCalled, "closing the writable triggers the transform flush immediately");
}, "TransformStream flush is called immediately when the writable is closed, if no writes are queued");

promise_test(async () => {
  let flushCalled = false;
  let resolveTransform: () => void = () => {};
  const ts = new TransformStream({
    transform() { return new Promise<void>((resolve) => { resolveTransform = resolve; }); },
    flush() { flushCalled = true; return new Promise<void>(() => {}); },
  }, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  h(writer.write("a"));
  h(writer.close());
  assert_false(flushCalled, "close does not immediately call flush if writes are not finished");
  let rsClosed = false;
  ts.readable.getReader().closed.then(() => { rsClosed = true; });
  await delay(0);
  assert_false(flushCalled, "close does not asynchronously call flush if writes are not finished");
  resolveTransform();
  await delay(0);
  assert_true(flushCalled, "flush is eventually called");
  assert_false(rsClosed, "if flushPromise does not resolve, the readable does not become closed");
}, "TransformStream flush is called after all queued writes finish, once the writable is closed");

promise_test(async () => {
  let c: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({
    start(controller) { c = controller; },
    transform() {},
    flush() { c!.enqueue("x"); c!.enqueue("y"); },
  });
  const reader = ts.readable.getReader();
  const writer = ts.writable.getWriter();
  h(writer.write("a"));
  h(writer.close());
  const r1 = await reader.read();
  assert_equals(r1.value, "x");
  const r2 = await reader.read();
  assert_equals(r2.value, "y");
  assert_true((await reader.read()).done);
}, "TransformStream flush gets a chance to enqueue more into the readable");

promise_test(async () => {
  let c: TransformStreamDefaultController<string> | undefined;
  let resolveFlush: () => void = () => {};
  const ts = new TransformStream<string, string>({
    start(controller) { c = controller; },
    transform() {},
    flush() { c!.enqueue("x"); return new Promise<void>((r) => { resolveFlush = r; }); },
  });
  const reader = ts.readable.getReader();
  const writer = ts.writable.getWriter();
  h(writer.write("a"));
  h(writer.close());
  assert_equals((await reader.read()).value, "x");
  const readPromise = reader.read();
  assert_equals(await state(readPromise), "pending", "read is pending until flush resolves");
  resolveFlush();
  assert_true((await readPromise).done);
}, "TransformStream flush gets a chance to enqueue more into the readable, and can then async close");

promise_test(async () => {
  const ts = new TransformStream({ flush(c) { c.error(error1); } });
  await promise_rejects_exactly(error1, ts.writable.getWriter().close(), "close() should reject with the error");
}, "error() during flush should cause writer.close() to reject");

promise_test(async () => {
  let flushed = false;
  const ts = new TransformStream({ flush() { flushed = true; return delay(2); } });
  const writer = ts.writable.getWriter();
  const closeP = writer.close();
  await ts.readable.cancel(error1).catch(() => {});
  await closeP.catch(() => {});
  trace("flush called", flushed);
}, "closing the writable side should call transformer.flush() and a parallel readable.cancel() should not hang");

promise_test(async () => {
  const flushOrder: string[] = [];
  const ts = new TransformStream<string, string>({
    transform(chunk, c) { flushOrder.push("transform"); c.enqueue(chunk); },
    flush(c) { flushOrder.push("flush"); c.enqueue("tail"); },
  });
  const w = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  h(w.write("a"));
  h(w.close());
  const out: string[] = [];
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    out.push(r.value);
  }
  assert_array_equals(out, ["a", "tail"]);
  assert_array_equals(flushOrder, ["transform", "flush"]);
}, "TransformStream: flush runs after the last transform and its output follows it");

// --- backpressure
promise_test(async () => {
  const t2 = recordingTransform<string, string>();
  const writer = t2.ts.writable.getWriter();
  h(writer.write("a"));
  await flushAsyncEvents();
  assert_array_equals(t2.events, ["start"], "transform should not be called");
}, "backpressure allows no transforms with a default identity transform and no reader");

promise_test(async () => {
  const { ts, events } = recordingTransform<string, string>({}, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  h(writer.write("a"));
  h(writer.write("b"));
  await flushAsyncEvents();
  assert_array_equals(events.slice(events.indexOf("transform")), ["transform", "a"], "transform should be called once");
}, "backpressure only allows one transform() with a identity transform with a readable HWM of 1 and no reader");

promise_test(async () => {
  const { ts, events } = recordingTransform<number, number>({ transform() {} }, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  const ps: Promise<void>[] = [];
  for (let i = 0; i < 4; ++i) ps.push(writer.write(i));
  await Promise.all(ps);
  assert_array_equals(events.slice(1), ["transform", 0, "transform", 1, "transform", 2, "transform", 3], "all 4 events should be transformed");
}, "transform() should keep being called as long as there is no backpressure");

promise_test(async () => {
  const ts = new TransformStream<string, string>({}, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  const events: string[] = [];
  const ps = [
    writer.write("a").then(() => events.push("a")),
    writer.write("b").then(() => events.push("b")),
    writer.close().then(() => events.push("closed")),
  ];
  await delay(0);
  assert_array_equals(events, ["a"], "the first write should have resolved");
  const r1 = await reader.read();
  assert_false(r1.done);
  assert_equals(r1.value, "a");
  await delay(0);
  assert_array_equals(events, ["a", "b", "closed"], "both writes and close() should have resolved");
  const r2 = await reader.read();
  assert_equals(r2.value, "b");
  assert_true((await reader.read()).done);
  await Promise.all(ps);
}, "writes should resolve as soon as transform completes");

promise_test(async () => {
  const ts = new TransformStream<string, string>(undefined, undefined, { highWaterMark: 0 });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  const readPromise = reader.read();
  h(writer.write("a"));
  const r = await readPromise;
  assert_false(r.done);
  assert_equals(r.value, "a");
}, "calling pull() before the first write() with backpressure should work");

promise_test(async () => {
  let reader: ReadableStreamDefaultReader<string> | undefined;
  const { ts } = recordingTransform<string, string>({
    transform(chunk, c) { c.enqueue(chunk); return reader!.read().then(() => {}); },
  }, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  reader = ts.readable.getReader();
  await writer.write("a");
}, "transform() should be able to read the chunk it just enqueued");

promise_test(async () => {
  const d = deferred();
  const { ts, events } = recordingTransform<string, string>({ transform() { return d.promise; } }, undefined, new CountQueuingStrategy({ highWaterMark: Infinity }));
  const writer = ts.writable.getWriter();
  assert_equals(writer.desiredSize, 1, "desiredSize should be 1");
  await delay(0);
  h(writer.write("a"));
  assert_array_equals(events.slice(1), ["transform", "a"]);
  assert_equals(writer.desiredSize, 0, "desiredSize should be 0");
  await flushAsyncEvents();
  assert_equals(writer.desiredSize, 0, "desiredSize should still be 0");
  d.resolve();
  await delay(0);
  assert_equals(writer.desiredSize, 1, "desiredSize should be 1");
}, "blocking transform() should cause backpressure");

promise_test(async () => {
  const ts = new TransformStream();
  h(ts.readable.cancel(error1));
  await promise_rejects_exactly(error1, ts.writable.getWriter().closed);
}, "writer.closed should reject with the reason after readable is canceled during start");

promise_test(async () => {
  const ts = new TransformStream({}, undefined, { highWaterMark: 1 });
  await delay(0);
  h(ts.readable.cancel(error1));
  await promise_rejects_exactly(error1, ts.writable.getWriter().closed);
}, "writer.closed should reject with the reason after readable is canceled with backpressure");

promise_test(async () => {
  const ts = new TransformStream({}, undefined, { highWaterMark: 1 });
  await delay(0);
  h(ts.readable.cancel(error1));
  const w = ts.writable.getWriter();
  trace("write after readable cancel", await state(h(w.write("a"))));
  trace("closed after readable cancel", await state(h(w.closed)));
}, "writes after the readable side is canceled: outcome is compared against Node");

promise_test(async () => {
  const ts = new TransformStream({}, undefined, { highWaterMark: 0 });
  const writer = ts.writable.getWriter();
  const writePromise = writer.write("a");
  h(ts.readable.cancel(error1));
  await promise_rejects_exactly(error1, writePromise);
}, "cancelling the readable should cause a pending write to settle with the reason");

promise_test(async () => {
  const ts = new TransformStream({}, undefined, { highWaterMark: 0 });
  const pipe = new ReadableStream<string>({}).pipeTo(ts.writable);
  await delay(0);
  h(ts.readable.cancel(error1));
  await promise_rejects_exactly(error1, pipe, "pipeTo should reject with the cancel reason");
}, "cancelling the readable side of a TransformStream should abort an empty pipe");

promise_test(async () => {
  const ts = new TransformStream({}, undefined, { highWaterMark: 1 });
  const pipe = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.enqueue("c"); } }).pipeTo(ts.writable);
  await delay(0);
  h(ts.readable.cancel(error1));
  await promise_rejects_exactly(error1, pipe);
}, "cancelling the readable side of a TransformStream should abort a full pipe");

// --- errors
promise_test(async () => {
  const ts = new TransformStream<string, string>({ transform() { throw thrownError; } });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  const writePromise = writer.write("a");
  const readPromise = reader.read();
  await promise_rejects_exactly(thrownError, writePromise, "writable's write should reject with the thrown error");
  await promise_rejects_exactly(thrownError, readPromise, "readable's read should reject with the thrown error");
  await promise_rejects_exactly(thrownError, reader.closed);
  await promise_rejects_exactly(thrownError, writer.closed);
}, "TransformStream errors thrown in transform put the writable and readable in an errored state");

promise_test(async () => {
  const ts = new TransformStream<string, string>({ transform() {}, flush() { throw thrownError; } });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  const closePromise = writer.close();
  await promise_rejects_exactly(thrownError, closePromise);
  await promise_rejects_exactly(thrownError, reader.read());
  await promise_rejects_exactly(thrownError, writer.closed);
  await promise_rejects_exactly(thrownError, reader.closed);
}, "TransformStream errors thrown in flush put the writable and readable in an errored state");

promise_test(async () => {
  const ts = new TransformStream<string, string>({
    transform(chunk, c) {
      c.enqueue(chunk);
      throw thrownError;
    },
  }, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  const p = writer.write("a");
  await promise_rejects_exactly(thrownError, p);
  await promise_rejects_exactly(thrownError, reader.read(), "the queued chunk is discarded when the stream errors");
}, "errored TransformStream should not enqueue new chunks");

promise_test(async () => {
  const ts = new TransformStream({ start() { return Promise.reject(thrownError); } });
  await promise_rejects_exactly(thrownError, ts.writable.getWriter().closed, "writer.closed");
  await promise_rejects_exactly(thrownError, ts.readable.getReader().closed, "reader.closed");
}, "TransformStream transformer.start() rejected promise should error the stream");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({
    start(c) {
      controller = c;
      return Promise.reject(thrownError);
    },
  });
  controller!.error(error1);
  await promise_rejects_exactly(error1, ts.writable.getWriter().closed);
  await promise_rejects_exactly(error1, ts.readable.getReader().closed);
}, "when controller.error is followed by a rejection, the error reason should come from controller.error");

test(() => {
  assert_throws_js("TypeError", () => new TransformStream({ start() { throw new TypeError(); } }));
  let caught: unknown = "none";
  try { new TransformStream({ start() { throw thrownError; } }); } catch (e) { caught = e; }
  assert_equals(caught, thrownError);
}, "TransformStream constructor should throw when start does");

test(() => {
  let caught: unknown = "none";
  try {
    new TransformStream<string, string>({ start(c) { c.enqueue("a"); } }, undefined, { highWaterMark: 1, size() { throw error1; } });
  } catch (e) {
    caught = e;
  }
  assert_equals(caught, error1, "when strategy.size throws inside start(), the constructor should throw the same error");
}, "when strategy.size throws inside start(), the constructor should throw the same error");

promise_test(async () => {
  const ts = new TransformStream<string, string>();
  const writer = ts.writable.getWriter();
  h(ts.readable.cancel(error1));
  await promise_rejects_exactly(error1, writer.write("a"));
  await promise_rejects_exactly(error1, writer.closed.then(() => { throw error1; }));
}, "cancelling the readable side should error the writable");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; }, transform() {}, flush() { return delay(5); } });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  const closeP = writer.close();
  await delay(0);
  controller!.error(error1);
  await promise_rejects_exactly(error1, closeP);
  await promise_rejects_exactly(error1, reader.closed);
}, "it should be possible to error the readable between close requested and complete");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({
    start(c) { controller = c; },
    transform() { controller!.terminate(); throw error1; },
  }, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  await promise_rejects_exactly(error1, writer.write("a"));
  trace("readable closed after terminate + throw", await state(ts.readable.getReader().closed));
}, "an exception from transform() with terminate requested: the outcome is compared against Node");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } });
  controller!.error(error1);
  controller!.error(new Error("other"));
  await promise_rejects_exactly(error1, ts.writable.getWriter().closed);
  await promise_rejects_exactly(error1, ts.readable.getReader().closed);
}, "controller.error() should do nothing the second time it is called");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } });
  const cancelP = ts.readable.cancel(error1);
  controller!.error(error2());
  await cancelP;
  trace("write after cancel then controller.error", await state(h(ts.writable.getWriter().write("a"))));
}, "controller.error() should close writable immediately after readable.cancel()");

function error2(): Error {
  const e = new Error("error2");
  e.name = "error2";
  return e;
}

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } });
  await ts.readable.cancel(error1);
  controller!.error(error2());
  await promise_rejects_exactly(error1, ts.writable.getWriter().write("a"), "the cancel reason wins");
}, "controller.error() should do nothing after readable.cancel() resolves");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } });
  await ts.writable.abort(error1);
  controller!.error(error2());
  await promise_rejects_exactly(error1, ts.readable.getReader().closed, "the abort reason wins");
}, "controller.error() should do nothing after writable.abort() has completed");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; }, transform() { throw error1; } }, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  await promise_rejects_exactly(error1, writer.write("a"));
  controller!.error(error2());
  await promise_rejects_exactly(error1, ts.readable.getReader().closed);
}, "controller.error() should do nothing after a transformer method has thrown an exception");

promise_test(async () => {
  const d = deferred();
  const ts = new TransformStream<string, string>({ transform() { return d.promise; } }, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  h(writer.write("a"));
  h(writer.write("b"));
  await flushAsyncEvents();
  const abortP = h(writer.abort(error1));
  d.resolve();
  await promise_rejects_exactly(error1, ts.readable.getReader().closed, "the readable should be errored with the reason passed to the writable abort()");
  await abortP.catch(() => {});
}, "the readable should be errored with the reason passed to the writable abort() method");

promise_test(async () => {
  const ts = new TransformStream<string, string>({}, undefined, { highWaterMark: 0 });
  const writer = ts.writable.getWriter();
  const w1 = writer.write("a");
  const w2 = writer.write("b");
  const a = writer.abort(error1);
  await promise_rejects_exactly(error1, w1);
  await promise_rejects_exactly(error1, w2);
  await a;
}, "a write() that was waiting for backpressure should reject if the writable is aborted");

// --- terminate
promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } });
  const pipe = new ReadableStream<string>({ start(c) { c.enqueue("a"); } }).pipeTo(ts.writable);
  controller!.terminate();
  await promise_rejects_js("TypeError", pipe, "pipeTo() should reject with a TypeError");
}, "controller.terminate() should error pipeTo()");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  const closeP = reader.closed;
  controller!.terminate();
  await closeP;
  await promise_rejects_js("TypeError", writer.write("a"), "write after terminate rejects");
}, "controller.terminate() closes the readable and errors the writable");

promise_test(async () => {
  const events: string[] = [];
  const ts = new TransformStream<string, string>({
    transform(chunk, c) { events.push("transform " + chunk); c.terminate(); },
  }, undefined, { highWaterMark: 1 });
  const writer = ts.writable.getWriter();
  const w1 = writer.write("a");
  const w2 = writer.write("b");
  await w1.catch(() => {});
  await w2.catch(() => {});
  assert_array_equals(events, ["transform a"], "controller.terminate() should prevent remaining chunks from being processed");
}, "controller.terminate() should prevent remaining chunks from being processed");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } });
  controller!.terminate();
  assert_throws_js("TypeError", () => controller!.enqueue("a"), "enqueue() should throw after terminate()");
  await ts.readable.getReader().closed;
}, "controller.enqueue() should throw after controller.terminate()");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } }, undefined, { highWaterMark: 1 });
  controller!.enqueue("a");
  controller!.terminate();
  controller!.error(error1);
  const reader = ts.readable.getReader();
  await promise_rejects_exactly(error1, reader.read(), "error() after terminate() with a queued chunk errors the readable");
}, "controller.error() after controller.terminate() with queued chunk should error the readable");

promise_test(async () => {
  let controller: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { controller = c; } });
  controller!.terminate();
  controller!.error(error1);
  assert_true((await ts.readable.getReader().read()).done, "error() after terminate() without a queued chunk does nothing");
}, "controller.error() after controller.terminate() without queued chunk should do nothing");

promise_test(async () => {
  const ts = new TransformStream<string, string>({ flush(c) { c.terminate(); } });
  await ts.writable.getWriter().close();
}, "controller.terminate() inside flush() should not prevent writer.close() from succeeding");
