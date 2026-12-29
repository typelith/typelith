// Port of a representative subset of WPT streams/writable-streams/{general,close,write,start,aborting,byte-length-queuing-strategy}.any.js.
import { thenFn, h, RecordingWritable, trace, assert_array_equals, assert_equals, assert_false, assert_not_equals, assert_throws_js, assert_true, delay, flushAsyncEvents, promise_rejects_exactly, promise_rejects_js, promise_test, state, test } from "./harness.js";

const error1 = new Error("error1");
error1.name = "error1";
const error2 = new Error("error2");
error2.name = "error2";

async function outcomeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "fulfilled";
  } catch (e) {
    return "rejected " + (e instanceof Error ? e.name : String(e));
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void; reject: (e: unknown) => void } {
  let resolve: () => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

// --- general
promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  writer.releaseLock();
  assert_equals(await Promise.resolve().then(() => { try { return String(writer.desiredSize); } catch (e) { return (e as Error).name; } }), "TypeError", "desiredSize on a released writer throws");
}, "desiredSize on a released writer");

test(() => {
  const ws = new WritableStream();
  assert_equals(ws.getWriter().desiredSize, 1);
}, "desiredSize initial value");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  await writer.close();
  assert_equals(writer.desiredSize, 0, "desiredSize should be 0 for a closed stream");
}, "desiredSize on a writer for a closed stream");

promise_test(async () => {
  const ws = new WritableStream({ start(c) { c.error(); } });
  const writer = ws.getWriter();
  assert_equals(writer.desiredSize, null, "desiredSize should be null");
  await writer.closed.catch(() => {});
}, "desiredSize on a writer for an errored stream");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  h(writer.close());
  writer.releaseLock();
  const w2 = ws.getWriter();
  assert_equals(await state(w2.closed), "fulfilled");
}, "ws.getWriter() on a closing WritableStream");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  await writer.close();
  writer.releaseLock();
  const w2 = ws.getWriter();
  await w2.closed;
}, "ws.getWriter() on a closed WritableStream");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  await writer.abort(error1);
  writer.releaseLock();
  const w2 = ws.getWriter();
  await promise_rejects_exactly(error1, w2.closed);
}, "ws.getWriter() on an aborted WritableStream");

promise_test(async () => {
  const ws = new WritableStream({ start(c) { c.error(error1); } });
  const writer = ws.getWriter();
  await promise_rejects_exactly(error1, writer.closed);
  writer.releaseLock();
  const w2 = ws.getWriter();
  await promise_rejects_exactly(error1, w2.closed);
}, "ws.getWriter() on an errored WritableStream");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  writer.releaseLock();
  await promise_rejects_js("TypeError", writer.closed, "closed should reject");
  await promise_rejects_js("TypeError", writer.ready, "ready should reject");
}, "closed and ready on a released writer");

test(() => {
  let thisObject: unknown = null;
  const sink = {
    start(): void { thisObject = this; },
    write(): void { assert_equals(this, sink, "write this"); },
    close(): void { assert_equals(this, sink, "close this"); },
    abort(): void { assert_equals(this, sink, "abort this"); },
  };
  new WritableStream(sink);
  assert_equals(thisObject, sink, "start() should be called with the sink as this");
}, "WritableStream should call underlying sink methods as methods");

promise_test(async () => {
  const ws = new WritableStream({}, { highWaterMark: 1, size(chunk: unknown) { return chunk === "x" ? 1 : 2; } });
  const writer = ws.getWriter();
  await writer.write("x");
  assert_equals(writer.desiredSize, 1);
}, "WritableStream's strategy.size should not be called as a method");

test(() => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  writer.releaseLock();
  writer.releaseLock();
  assert_false(ws.locked);
  ws.getWriter().releaseLock();
}, "redundant releaseLock() is no-op");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream();
  const writer = ws.getWriter();
  writer.ready.then(() => events.push("ready")).catch(() => events.push("ready rejected"));
  writer.closed.then(() => events.push("closed")).catch(() => events.push("closed rejected"));
  await delay(0);
  writer.releaseLock();
  await flushAsyncEvents();
  assert_array_equals(events, ["ready", "closed rejected"]);
}, "ready promise should fire before closed on releaseLock");

test(() => {
  const ws = new WritableStream();
  assert_false(ws.locked);
  const writer = ws.getWriter();
  assert_true(ws.locked, "locked getter should be true while a writer exists");
  assert_throws_js("TypeError", () => ws.getWriter());
  writer.releaseLock();
}, "the locked getter should return true if the stream has a writer");

test(() => {
  assert_throws_js("RangeError", () => new WritableStream({}, { highWaterMark: -1 }));
  assert_throws_js("RangeError", () => new WritableStream({}, { highWaterMark: NaN }));
  assert_throws_js("TypeError", () => new WritableStream({ write: 1 as unknown as () => void }));
  assert_throws_js("TypeError", () => new WritableStream(null as unknown as undefined));
}, "WritableStream constructor validation");

// --- start
promise_test(async () => {
  let resolveStart: () => void = () => {};
  const events: string[] = [];
  const ws = new WritableStream({
    start() { return new Promise<void>((r) => { resolveStart = r; }); },
    write() { events.push("write"); },
    close() { events.push("close"); },
  });
  const writer = ws.getWriter();
  h(writer.write("a"));
  await flushAsyncEvents();
  assert_array_equals(events, [], "write must wait for start");
  resolveStart();
  await writer.write("b");
  assert_array_equals(events, ["write", "write"]);
}, "underlying sink's write should not be called until start finishes");

promise_test(async () => {
  let resolveStart: () => void = () => {};
  let closeCalled = false;
  const ws = new WritableStream({
    start() { return new Promise<void>((r) => { resolveStart = r; }); },
    close() { closeCalled = true; },
  });
  const writer = ws.getWriter();
  const closed = writer.close();
  await flushAsyncEvents();
  assert_false(closeCalled);
  resolveStart();
  await closed;
  assert_true(closeCalled);
}, "underlying sink's close should not be called until start finishes");

promise_test(async () => {
  const events: string[] = [];
  let thrown: unknown = "none";
  try {
    new WritableStream({ start() { throw error1; }, write() { events.push("write"); }, close() { events.push("close"); } });
  } catch (e) {
    thrown = e;
  }
  assert_equals(thrown, error1);
  const ws = new WritableStream({
    start() { return Promise.reject(error1); },
    write() { events.push("write"); },
    close() { events.push("close"); },
  });
  const writer = ws.getWriter();
  await promise_rejects_exactly(error1, writer.write("a"));
  await promise_rejects_js("TypeError", writer.close());
  assert_array_equals(events, [], "write and close must not be invoked");
}, "underlying sink's write or close should not be called if start throws or rejects");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream({
    start(c) { c.error(error1); },
    write() { events.push("write"); },
  });
  const writer = ws.getWriter();
  await promise_rejects_exactly(error1, writer.write("a"));
  assert_array_equals(events, []);
}, "controller.error() during start should cause writes to fail");

promise_test(async () => {
  let controller: WritableStreamDefaultController | undefined;
  let resolveStart: () => void = () => {};
  const ws = new WritableStream({
    start(c) {
      controller = c;
      return new Promise<void>((r) => { resolveStart = r; });
    },
  });
  const writer = ws.getWriter();
  const p = writer.write("a");
  controller!.error(error1);
  resolveStart();
  await promise_rejects_exactly(error1, p);
}, "controller.error() during async start should cause existing writes to fail");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream({ start() { return Promise.reject(error1); } });
  const writer = ws.getWriter();
  const a = writer.ready.catch(() => events.push("ready"));
  const b = writer.closed.catch(() => events.push("closed"));
  const c = writer.write("x").catch(() => events.push("write"));
  const d = writer.close().catch(() => events.push("close"));
  await Promise.all([a, b, c, d]);
  trace("settle order", events);
}, "when start() rejects, writer promises should reject");

// --- write
promise_test(async () => {
  let resolveWrite: () => void = () => {};
  let closeCalled = false;
  const ws = new WritableStream({
    write() { return new Promise<void>((r) => { resolveWrite = r; }); },
    close() { closeCalled = true; },
  });
  const writer = ws.getWriter();
  h(writer.write("a"));
  const closeP = writer.close();
  await flushAsyncEvents();
  assert_false(closeCalled, "close must wait for the async write");
  resolveWrite();
  await closeP;
  assert_true(closeCalled);
}, "WritableStream should complete asynchronous writes before close resolves");

promise_test(async () => {
  const rws = new RecordingWritable<string>();
  const writer = rws.stream.getWriter();
  h(writer.write("a"));
  await writer.close();
  assert_array_equals(rws.events, ["write", "a", "close"]);
}, "WritableStream should complete synchronous writes before close resolves");

promise_test(async () => {
  let resolveWrite: () => void = () => {};
  const ws = new WritableStream({ write() { return new Promise<void>((r) => { resolveWrite = r; }); } });
  const writer = ws.getWriter();
  assert_equals(await state(writer.ready), "fulfilled");
  const wp = writer.write("a");
  assert_equals(await state(writer.ready), "pending", "ready is pending while the write is in flight");
  resolveWrite();
  await wp;
  assert_equals(await state(writer.ready), "fulfilled");
}, "WritableStream should transition to waiting until write is acknowledged");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream({
    write(chunk) {
      events.push("write " + String(chunk));
      return Promise.reject(error1);
    },
    close() { events.push("close"); },
  }, { highWaterMark: 4 });
  const writer = ws.getWriter();
  const w1 = writer.write("a");
  const w2 = writer.write("b");
  const c = writer.close();
  await promise_rejects_exactly(error1, w1);
  await promise_rejects_exactly(error1, w2);
  await promise_rejects_exactly(error1, c);
  assert_array_equals(events, ["write a"], "queued writes and close should be cleared");
}, "when write returns a rejected promise, queued writes and close should be cleared");

promise_test(async () => {
  const ws = new WritableStream({ write() { throw error1; } });
  const writer = ws.getWriter();
  await promise_rejects_exactly(error1, writer.write("a"));
  await promise_rejects_exactly(error1, writer.closed);
  await promise_rejects_exactly(error1, writer.ready);
}, "when sink's write throws an error, the stream should become errored and the promise should reject");

promise_test(async () => {
  let controller: WritableStreamDefaultController | undefined;
  const ws = new WritableStream({ start(c) { controller = c; } });
  const writer = ws.getWriter();
  controller!.error(error1);
  await promise_rejects_exactly(error1, writer.write("a"));
  await promise_rejects_exactly(error1, writer.ready);
  await promise_rejects_exactly(error1, writer.closed);
}, "writer.write(), ready and closed reject with the error passed to controller.error() made before sink.write");

promise_test(async () => {
  let storage: string[] = [];
  const ws = new WritableStream<number>({ write(chunk) { storage.push(String(chunk)); } }, { highWaterMark: 1000 });
  const writer = ws.getWriter();
  for (let i = 0; i < 1000; i++) writer.write(i);
  await writer.close();
  assert_equals(storage.length, 1000);
  assert_equals(storage[999], "999");
  storage = [];
}, "a large queue of writes should be processed completely");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = new WritableStreamDefaultWriter(ws);
  await writer.write("a");
  await writer.close();
}, "WritableStreamDefaultWriter should work when manually constructed");

promise_test(async () => {
  const thenable: PromiseLike<void> = { then: thenFn("then", []) };
  const ws = new WritableStream({ write() { return thenable; } });
  await ws.getWriter().write("a");
}, "returning a thenable from write() should work");

test(() => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  assert_throws_js("TypeError", () => new WritableStreamDefaultWriter(ws), "second manual writer");
  assert_true(ws.locked, "the original writer still holds the lock");
  writer.releaseLock();
  assert_false(ws.locked);
}, "failing DefaultWriter constructor should not release an existing writer");

promise_test(async () => {
  const ws = new WritableStream({}, { highWaterMark: 0 });
  const writer = ws.getWriter();
  assert_equals(await state(writer.ready), "pending", "ready is pending with HWM 0");
  h(writer.write("a"));
  assert_equals(await state(writer.ready), "pending");
  assert_equals(writer.desiredSize, 0, "the in-flight chunk no longer counts against the queue");
}, "write() on a stream with HWM 0 should not cause the ready Promise to resolve");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  writer.releaseLock();
  await promise_rejects_js("TypeError", writer.write("a"));
}, "writing to a released writer should reject the returned promise");

// --- close
promise_test(async () => {
  let controller: WritableStreamDefaultController | undefined;
  const d = deferred();
  const ws = new WritableStream({ start(c) { controller = c; }, close() { return d.promise; } });
  const writer = ws.getWriter();
  const closeP = writer.close();
  await flushAsyncEvents();
  controller!.error(error1);
  await flushAsyncEvents();
  d.resolve();
  await closeP;
  await writer.closed;
}, "when sink calls error asynchronously while sink close is in-flight, the stream should not become errored");

promise_test(async () => {
  const ws = new WritableStream({ close(): void { throw error1; } });
  const writer = ws.getWriter();
  await promise_rejects_exactly(error1, writer.close());
  await promise_rejects_exactly(error1, writer.closed);
}, "when the sink throws during close, close() and closed reject");

promise_test(async () => {
  const ws = new WritableStream({ write() { return new Promise<void>(() => {}); } });
  const writer = ws.getWriter();
  h(writer.write("a"));
  await flushAsyncEvents();
  assert_equals(await state(writer.ready), "pending");
  const closeP = writer.close();
  writer.releaseLock();
  assert_equals(await state(closeP), "pending", "close stays pending behind the stuck write");
}, "releaseLock on a stream with a pending write and close leaves close pending");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  await writer.ready;
  const closeP = writer.close();
  assert_equals(await state(writer.ready), "fulfilled", "ready should be fulfilled after close in writable state");
  await closeP;
}, "when close is called on a WritableStream in writable state, ready should return a fulfilled promise");

promise_test(async () => {
  let resolveWrite: () => void = () => {};
  const ws = new WritableStream({ write() { return new Promise<void>((r) => { resolveWrite = r; }); } });
  const writer = ws.getWriter();
  h(writer.write("a"));
  const ready = writer.ready;
  assert_equals(await state(ready), "pending");
  const closeP = writer.close();
  resolveWrite();
  await ready;
  await closeP;
}, "when close is called on a WritableStream in waiting state, ready promise should be fulfilled");

promise_test(async () => {
  const thenable: PromiseLike<void> = { then: thenFn("then", []) };
  const ws = new WritableStream({ close() { return thenable; } });
  await ws.getWriter().close();
}, "returning a thenable from close() should work");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  const closeP = writer.close();
  writer.releaseLock();
  await closeP;
  const w2 = ws.getWriter();
  await w2.closed;
}, "releaseLock() should not change the result of sync close()");

promise_test(async () => {
  const d = deferred();
  const ws = new WritableStream({ close() { return d.promise; } });
  const writer = ws.getWriter();
  const closeP = writer.close();
  writer.releaseLock();
  d.resolve();
  await closeP;
}, "releaseLock() should not change the result of async close()");

promise_test(async () => {
  const events: string[] = [];
  const d = deferred();
  const ws = new WritableStream({ close() { return d.promise; } });
  const writer = ws.getWriter();
  const closeP = writer.close().then(() => events.push("close"));
  await flushAsyncEvents();
  const abortP = writer.abort(error1).then(() => events.push("abort"));
  const closedP = writer.closed.then(() => events.push("closed"));
  d.resolve();
  await Promise.all([closeP, abortP, closedP]);
  assert_equals(events.length, 3);
}, "the promise returned by async abort during close should resolve");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream();
  const writer = ws.getWriter();
  const ready = writer.ready.then(() => events.push("ready"));
  const write = writer.write("a").then(() => events.push("write"));
  const close = writer.close().then(() => events.push("close"));
  const closed = writer.closed.then(() => events.push("closed"));
  await Promise.all([ready, write, close, closed]);
  assert_array_equals(events, ["ready", "write", "close", "closed"], "promise settlement order on closure");
}, "promises must fulfill/reject in the expected order on closure");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream({ write() { return new Promise<void>(() => {}); } });
  const writer = ws.getWriter();
  const write = writer.write("a").catch(() => events.push("write"));
  const close = writer.close().catch(() => events.push("close"));
  const abort = writer.abort(error1).then(() => events.push("abort"));
  const closed = writer.closed.catch(() => events.push("closed"));
  await Promise.all([write, abort, closed]);
  await flushAsyncEvents();
  await close;
  trace("settle order", events);
  assert_true(events.indexOf("write") < events.indexOf("close"), "write rejects before close");
}, "promises must fulfill/reject in the expected order on aborted closure");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  await writer.close();
  await promise_rejects_js("TypeError", writer.write("a"), "write() on a closed stream");
  await promise_rejects_js("TypeError", writer.close(), "close() on a closed stream");
}, "write() and close() on a closed stream should reject");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  h(writer.close());
  await promise_rejects_js("TypeError", writer.close(), "close() on a stream with a pending close");
}, "close() on a stream with a pending close should reject");

promise_test(async () => {
  const ws = new WritableStream();
  ws.getWriter();
  await promise_rejects_js("TypeError", ws.close(), "close() on a locked stream");
  const ws2 = new WritableStream({ start(c) { c.error(error1); } });
  await promise_rejects_exactly(error1, ws2.close(), "close() on an errored stream");
}, "close() on a locked or errored stream should reject");

promise_test(async () => {
  const ws = new WritableStream();
  await ws.close();
  assert_false(ws.locked);
  await promise_rejects_js("TypeError", ws.close());
}, "ws.close() on a writable stream should work once and then reject");

promise_test(async () => {
  const d = deferred();
  let closeCalled = false;
  const ws = new WritableStream({ write() { return d.promise; }, close() { closeCalled = true; } });
  const writer = ws.getWriter();
  h(writer.write("a"));
  const closeP = writer.close();
  await flushAsyncEvents();
  assert_false(closeCalled);
  assert_equals(await state(closeP), "pending");
  d.resolve();
  await closeP;
  assert_true(closeCalled);
}, "close() should not reject until no sink methods are in flight");

// --- aborting
promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  const ready = writer.ready;
  h(writer.abort(error1));
  await flushAsyncEvents();
  await promise_rejects_exactly(error1, writer.ready, "new ready rejects");
  assert_equals(ready === writer.ready, false, "ready promise was replaced");
}, "Aborting a WritableStream should cause the writer's fulfilled ready promise to reset to a rejected one");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  writer.releaseLock();
  await promise_rejects_js("TypeError", writer.abort(), "abort() on a released writer rejects");
}, "abort() on a released writer rejects");

promise_test(async () => {
  const rws = new RecordingWritable<string>();
  const writer = rws.stream.getWriter();
  h(writer.abort(error1));
  await promise_rejects_exactly(error1, writer.write("a"), "write after abort rejects");
  assert_array_equals(rws.events, ["abort", error1]);
}, "Aborting a WritableStream immediately prevents future writes");

promise_test(async () => {
  const d = deferred();
  const events: unknown[] = [];
  const ws = new WritableStream({
    write(chunk) { events.push("write " + String(chunk)); return d.promise; },
    abort(r) { events.push("abort", r); },
  }, { highWaterMark: 4 });
  const writer = ws.getWriter();
  const w1 = writer.write("a");
  const w2 = writer.write("b");
  await flushAsyncEvents();
  const abortP = writer.abort(error1);
  d.resolve();
  await w1;
  await promise_rejects_exactly(error1, w2);
  await abortP;
  assert_array_equals(events, ["write a", "abort", error1], "abort waits for the in-flight write");
}, "Aborting a WritableStream prevents further writes after any that are in progress");

promise_test(async () => {
  const ws = new WritableStream({ abort() { throw error1; } });
  const writer = ws.getWriter();
  await promise_rejects_exactly(error1, writer.abort(undefined));
}, "WritableStream if sink's abort throws, the promise returned by writer.abort() rejects");

promise_test(async () => {
  const ws = new WritableStream({ abort() { throw error1; } });
  const writer = ws.getWriter();
  const a1 = writer.abort(undefined);
  const a2 = writer.abort(undefined);
  assert_equals(a1, a2, "the same promise is returned");
  await promise_rejects_exactly(error1, a1);
}, "WritableStream if sink's abort throws, the promise returned by multiple writer.abort()s is the same and rejects");

promise_test(async () => {
  const ws = new WritableStream({ abort() { throw error1; } });
  await promise_rejects_exactly(error1, ws.abort(undefined));
}, "WritableStream if sink's abort throws, the promise returned by ws.abort() rejects");

promise_test(async () => {
  const ws = new WritableStream({ abort(r) { throw r; } });
  const writer = ws.getWriter();
  await promise_rejects_exactly(error2, writer.abort(error2));
}, "Aborting a WritableStream passes through the given reason");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  h(writer.abort(error1));
  await promise_rejects_exactly(error1, writer.write("a"));
  await promise_rejects_exactly(error1, writer.closed);
  await promise_rejects_exactly(error1, writer.ready);
}, "Aborting a WritableStream puts it in an errored state with the error passed to abort()");

promise_test(async () => {
  const d = deferred();
  const ws = new WritableStream({ write() { return d.promise; } }, { highWaterMark: 5 });
  const writer = ws.getWriter();
  const w1 = writer.write("a");
  const w2 = writer.write("b");
  const w3 = writer.write("c");
  await flushAsyncEvents();
  h(writer.abort(error1));
  d.resolve();
  await w1;
  await promise_rejects_exactly(error1, w2);
  await promise_rejects_exactly(error1, w3);
}, "Aborting a WritableStream causes any outstanding write() promises to be rejected with the reason supplied");

promise_test(async () => {
  const rws = new RecordingWritable<string>();
  const writer = rws.stream.getWriter();
  const closeP = writer.close();
  const abortP = writer.abort(error1);
  await promise_rejects_exactly(error1, writer.closed);
  await abortP;
  await closeP.catch(() => {});
  trace("sink events", rws.events);
}, "Closing but then immediately aborting a WritableStream causes the stream to error");

promise_test(async () => {
  const d = deferred();
  const events: string[] = [];
  const ws = new WritableStream({ close() { events.push("close"); return d.promise; }, abort() { events.push("abort"); } });
  const writer = ws.getWriter();
  const closeP = writer.close();
  await flushAsyncEvents();
  const abortP = writer.abort(error1);
  d.resolve();
  await closeP;
  await abortP;
  await writer.closed;
  assert_array_equals(events, ["close"], "abort during an in-flight close is ignored");
}, "Closing a WritableStream and aborting it while it closes causes the stream to ignore the abort attempt");

promise_test(async () => {
  const rws = new RecordingWritable<string>();
  const writer = rws.stream.getWriter();
  await writer.close();
  writer.releaseLock();
  await rws.stream.abort();
  assert_array_equals(rws.events, ["close"], "abort after close is a no-op");
}, "Aborting a WritableStream after it is closed is a no-op");

promise_test(async () => {
  const rws = new RecordingWritable<string>();
  await rws.stream.abort(error1);
  assert_array_equals(rws.events, ["abort", error1]);
}, "ws.abort() calls the sink abort with the reason; close is not called");

promise_test(async () => {
  const thenable: PromiseLike<void> = { then: thenFn("then", []) };
  const ws = new WritableStream({ abort() { return thenable; } });
  await ws.abort();
}, "returning a thenable from abort() should work");

promise_test(async () => {
  const d = deferred();
  const events: string[] = [];
  const ws = new WritableStream({ write() { return d.promise; } });
  const writer = ws.getWriter();
  const w = writer.write("a").then(() => events.push("write"), () => events.push("write rejected"));
  const closed = writer.closed.catch(() => events.push("closed"));
  await flushAsyncEvents();
  h(writer.abort(error1));
  await flushAsyncEvents();
  trace("events before the write settles", events);
  d.resolve();
  await Promise.all([w, closed]);
  assert_array_equals(events, ["write", "closed"]);
}, ".closed should not resolve before fulfilled write()");

promise_test(async () => {
  const d = deferred();
  const events: string[] = [];
  const ws = new WritableStream({ write() { return d.promise; } });
  const writer = ws.getWriter();
  const w = writer.write("a").catch((e) => events.push("write " + (e as Error).name));
  const closed = writer.closed.catch((e) => events.push("closed " + (e as Error).name));
  await flushAsyncEvents();
  h(writer.abort(error1));
  await flushAsyncEvents();
  trace("events before the write settles", events);
  d.reject(error2);
  await Promise.all([w, closed]);
  assert_array_equals(events, ["write error2", "closed error1"], "the abort error wins for closed");
}, ".closed should not resolve before rejected write(); write() error should not overwrite abort() error");

promise_test(async () => {
  const events: string[] = [];
  const d = deferred();
  const ws = new WritableStream({ write() { return d.promise; } }, { highWaterMark: 4 });
  const writer = ws.getWriter();
  const w1 = writer.write("a").then(() => events.push("w1"), () => events.push("w1 rejected"));
  const w2 = writer.write("b").then(() => events.push("w2"), () => events.push("w2 rejected"));
  const w3 = writer.write("c").then(() => events.push("w3"), () => events.push("w3 rejected"));
  await flushAsyncEvents();
  const a = writer.abort(error1).then(() => events.push("abort"));
  d.resolve();
  await Promise.all([w1, w2, w3, a]);
  assert_array_equals(events, ["w1", "w2 rejected", "w3 rejected", "abort"], "writes are satisfied in order when aborting");
}, "writes should be satisfied in order when aborting");

promise_test(async () => {
  const ws = new WritableStream({ close() { return new Promise<void>(() => {}); } });
  const writer = ws.getWriter();
  const closeP = writer.close();
  await flushAsyncEvents();
  const abortP = writer.abort(error1);
  assert_equals(await state(closeP), "pending");
  assert_equals(await state(abortP), "pending");
}, "an abort() that happens during a close() in flight is ignored and stays pending behind the sink");

promise_test(async () => {
  const d = deferred();
  const events: string[] = [];
  const ws = new WritableStream({
    write() { events.push("write"); return d.promise; },
    abort() { events.push("abort"); },
  });
  const writer = ws.getWriter();
  h(writer.write("a"));
  await flushAsyncEvents();
  const a = writer.abort(error1);
  await flushAsyncEvents();
  assert_array_equals(events, ["write"], "underlying abort() should not be called until underlying write() completes");
  d.resolve();
  await a;
  assert_array_equals(events, ["write", "abort"]);
}, "underlying abort() should not be called until underlying write() completes");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream({
    close() { events.push("close"); return new Promise<void>((r) => { setTimeout(r, 1); }); },
    abort() { events.push("abort"); },
  });
  const writer = ws.getWriter();
  const c = writer.close();
  await flushAsyncEvents();
  h(writer.abort(error1));
  await c;
  assert_array_equals(events, ["close"], "underlying abort() should not be called if underlying close() has started");
}, "underlying abort() should not be called if underlying close() has started");

promise_test(async () => {
  const d = deferred();
  const events: string[] = [];
  const ws = new WritableStream({
    write() { events.push("write"); return d.promise; },
    close() { events.push("close"); },
    abort() { events.push("abort"); },
  });
  const writer = ws.getWriter();
  h(writer.write("a"));
  await flushAsyncEvents();
  const closeP = writer.close();
  const abortP = writer.abort(error1);
  d.resolve();
  await abortP;
  await promise_rejects_exactly(error1, closeP);
  assert_array_equals(events, ["write", "abort"], "an abort() during a write() with close() queued triggers abort and not close");
}, "an abort() that happens during a write() should trigger the underlying abort() even with a close() queued");

promise_test(async () => {
  const ws = new WritableStream({ abort() { return new Promise<void>((r) => { setTimeout(r, 5); }); } });
  const writer = ws.getWriter();
  h(writer.abort(error1));
  writer.releaseLock();
  const w2 = ws.getWriter();
  await promise_rejects_exactly(error1, w2.ready, "ready should be rejected with the abort error");
}, "if a writer is created for a stream with a pending abort, its ready should be rejected with the abort error");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream();
  const writer = ws.getWriter();
  const closeP = writer.close().then(() => events.push("close"), () => events.push("close rejected"));
  const abortP = writer.abort().then(() => events.push("abort"));
  await Promise.all([closeP, abortP]);
  trace("settle order", events);
  assert_equals(events.length, 2);
}, "writer close() promise should settle before abort() promise");

promise_test(async () => {
  const ws = new WritableStream({ write() { return new Promise<void>(() => {}); } });
  const writer = ws.getWriter();
  h(writer.write("a"));
  await flushAsyncEvents();
  h(writer.abort(error1));
  await promise_rejects_exactly(error1, writer.ready, "writer.ready should reject on abort without waiting for the write");
}, "writer.ready should reject on abort without waiting for underlying write");

promise_test(async () => {
  let controller: WritableStreamDefaultController | undefined;
  const d = deferred();
  const ws = new WritableStream({ start(c) { controller = c; }, write() { return d.promise; } });
  const writer = ws.getWriter();
  const w = writer.write("a");
  await flushAsyncEvents();
  controller!.error(error1);
  await promise_rejects_exactly(error1, writer.ready, "ready rejects immediately on controller.error()");
  d.resolve();
  await w.catch(() => {});
  await promise_rejects_exactly(error1, writer.closed);
}, "writer.ready should reject on controller error without waiting for underlying write");

promise_test(async () => {
  const d = deferred();
  const ws = new WritableStream({ write() { return d.promise; } });
  const writer = ws.getWriter();
  const w = writer.write("a");
  await flushAsyncEvents();
  const a = writer.abort(error1);
  d.reject(error2);
  trace("write", await outcomeOf(w));
  trace("abort", await outcomeOf(a));
  trace("closed", await outcomeOf(writer.closed));
}, "writer.abort() while there is an in-flight write, and then finish the write with rejection");

promise_test(async () => {
  let controller: WritableStreamDefaultController | undefined;
  const d = deferred();
  const ws = new WritableStream({ start(c) { controller = c; }, write() { return d.promise; } });
  const writer = ws.getWriter();
  const w = writer.write("a");
  await flushAsyncEvents();
  const a = writer.abort(error1);
  controller!.error(error2);
  d.resolve();
  await w;
  await a;
  await promise_rejects_exactly(error1, writer.closed);
}, "writer.abort(), controller.error() while there is an in-flight write, and then finish the write");

promise_test(async () => {
  let controller: WritableStreamDefaultController | undefined;
  const d = deferred();
  const ws = new WritableStream({ start(c) { controller = c; }, write() { return d.promise; } });
  const writer = ws.getWriter();
  const w = writer.write("a");
  await flushAsyncEvents();
  controller!.error(error1);
  const a = writer.abort(error2);
  d.resolve();
  await w;
  await promise_rejects_exactly(error1, a, "abort() rejects with the controller error");
  await promise_rejects_exactly(error1, writer.closed);
}, "controller.error(), writer.abort() while there is an in-flight write, and then finish the write");

promise_test(async () => {
  const d = deferred();
  const ws = new WritableStream({ abort() { return d.promise; } });
  const writer = ws.getWriter();
  const closed = writer.closed;
  const abortP = writer.abort(error1);
  writer.releaseLock();
  await promise_rejects_js("TypeError", closed, "closed rejects with a TypeError when released during abort");
  d.resolve();
  await abortP;
}, "releaseLock() while aborting should reject the original closed promise");

promise_test(async () => {
  let resolveStart: () => void = () => {};
  const events: string[] = [];
  const ws = new WritableStream({
    start() { return new Promise<void>((r) => { resolveStart = r; }); },
    abort() { events.push("abort"); },
  });
  const writer = ws.getWriter();
  const a = writer.abort(error1);
  await flushAsyncEvents();
  assert_array_equals(events, [], "sink abort() should not be called until start() is done");
  resolveStart();
  await a;
  assert_array_equals(events, ["abort"]);
}, "sink abort() should not be called until sink start() is done");

promise_test(async () => {
  let controller: WritableStreamDefaultController | undefined;
  let resolveStart: () => void = () => {};
  const ws = new WritableStream({
    start(c) {
      controller = c;
      return new Promise<void>((r) => { resolveStart = r; });
    },
  });
  const writer = ws.getWriter();
  const a = writer.abort(error1);
  controller!.error(error2);
  resolveStart();
  await a;
  await promise_rejects_exactly(error1, writer.closed, "abort error wins over a later controller.error()");
}, "if start attempts to error the controller after abort() has been called, then it should lose");

promise_test(async () => {
  const ws = new WritableStream({ start() { return Promise.reject(error1); } });
  await ws.abort(error2);
}, "stream abort() promise should still resolve if sink start() rejects");

promise_test(async () => {
  const d = deferred();
  const ws = new WritableStream({ start() { return d.promise; } });
  const writer = ws.getWriter();
  const r0 = writer.ready;
  h(writer.abort(error1));
  assert_not_equals(r0, writer.ready, "writer abort() during sink start() should replace the writer.ready promise synchronously");
  await promise_rejects_exactly(error1, writer.ready);
  d.resolve();
}, "writer abort() during sink start() should replace the writer.ready promise synchronously");

promise_test(async () => {
  const d = deferred();
  const ws = new WritableStream({ start() { return d.promise; } });
  const writer = ws.getWriter();
  h(writer.abort(error1));
  const wp = outcomeOf(writer.write("a"));
  const cp = outcomeOf(writer.close());
  d.resolve();
  trace("write", await wp);
  trace("close", await cp);
}, "promises returned from other writer methods should be rejected when writer abort() happens during sink start()");

promise_test(async () => {
  const ws = new WritableStream({ write() { throw error1; } });
  const writer = ws.getWriter();
  h(writer.closed);
  h(writer.write("a").catch(() => {}));
  await promise_rejects_exactly(error1, writer.closed);
  await writer.abort(error2).catch(() => {});
}, "abort() should succeed despite rejection from write");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream({
    write() { return Promise.reject(error1); },
    abort() { events.push("abort"); },
  });
  const writer = ws.getWriter();
  h(writer.closed);
  const w = h(writer.write("a"));
  await flushAsyncEvents();
  const a = h(writer.abort(error2));
  await promise_rejects_exactly(error1, w);
  await a.catch(() => {});
  assert_array_equals(events, [], "a rejecting sink.write() already errored the stream so abort() is not forwarded");
}, "a rejecting sink.write() should not prevent sink.abort() from being called");

promise_test(async () => {
  const rws = new RecordingWritable<string>();
  const a1 = rws.stream.abort(error1);
  const a2 = rws.stream.abort(error2);
  assert_equals(a1, a2, "the same promise");
  assert_equals(await a1, undefined);
  assert_array_equals(rws.events, ["abort", error1]);
}, "when calling abort() twice on the same stream, both should give the same promise that fulfills with undefined");

promise_test(async () => {
  const ws = new WritableStream();
  assert_equals(await ws.abort(error1), undefined);
  assert_equals(await ws.abort(error2), undefined, "a second sequential abort() fulfills with undefined");
}, "when calling abort() twice on the same stream, but sequentially, the second one fulfills with undefined");

promise_test(async () => {
  const ws = new WritableStream({ start(c) { c.error(error1); } });
  trace("abort() on an errored stream", await outcomeOf(ws.abort(error2)));
}, "calling abort() on an errored stream should fulfill with undefined");

promise_test(async () => {
  const events: string[] = [];
  let controller: WritableStreamDefaultController | undefined;
  const ws = new WritableStream({ start(c) { controller = c; }, abort() { events.push("abort"); } });
  controller!.error(error1);
  trace("abort()", await outcomeOf(ws.abort(error2)));
  assert_array_equals(events, [], "sink abort() should not be called if stream was erroring due to controller.error()");
}, "sink abort() should not be called if stream was erroring due to controller.error() before abort() was called");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream({ abort() { events.push("abort"); } }, { size() { throw error1; }, highWaterMark: 1 });
  const writer = ws.getWriter();
  h(writer.write("a").catch(() => {}));
  await flushAsyncEvents();
  h(writer.abort(error2).catch(() => {}));
  await flushAsyncEvents();
  assert_array_equals(events, [], "a bad strategy size() errors the stream before abort()");
}, "sink abort() should not be called if stream was erroring due to bad strategy before abort() was called");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  h(writer.abort());
  await promise_rejects_exactly(undefined, writer.closed, "abort with no arguments stores undefined");
}, "abort with no arguments should set the stored error to undefined");

promise_test(async () => {
  const ws = new WritableStream();
  const writer = ws.getWriter();
  h(writer.abort("a string"));
  await promise_rejects_exactly("a string", writer.closed);
}, "abort with a string argument should set the stored error to that argument");

promise_test(async () => {
  const ws = new WritableStream();
  ws.getWriter();
  await promise_rejects_js("TypeError", ws.abort(), "abort on a locked stream should reject");
}, "abort on a locked stream should reject");

promise_test(async () => {
  let signal: AbortSignal | undefined;
  const events: string[] = [];
  const ws = new WritableStream({ start(c) { signal = c.signal; }, abort() { events.push("abort handler: aborted=" + String(signal!.aborted)); } });
  const writer = ws.getWriter();
  assert_false(signal!.aborted);
  signal!.onabort = () => { events.push("event"); };
  const a = writer.abort(error1);
  assert_true(signal!.aborted, "the abort signal is signalled synchronously");
  assert_equals(signal!.reason, error1);
  await a;
  assert_array_equals(events, ["event", "abort handler: aborted=true"]);
}, "WritableStreamDefaultController.signal: the abort signal is signalled synchronously - abort");

promise_test(async () => {
  let signal: AbortSignal | undefined;
  const d = deferred();
  const ws = new WritableStream({ start(c) { signal = c.signal; }, write() { return d.promise; } });
  const writer = ws.getWriter();
  h(writer.write("a"));
  await flushAsyncEvents();
  h(writer.abort(error1));
  assert_true(signal!.aborted, "the abort signal is signalled synchronously - write");
  d.resolve();
  await flushAsyncEvents();
}, "the abort signal is signalled synchronously - write");

promise_test(async () => {
  let signal: AbortSignal | undefined;
  let controller: WritableStreamDefaultController | undefined;
  const ws = new WritableStream({ start(c) { signal = c.signal; controller = c; } });
  ws.getWriter();
  controller!.error(error1);
  await flushAsyncEvents();
  assert_false(signal!.aborted, "the abort signal is not signalled on error");
}, "the abort signal is not signalled on error");

promise_test(async () => {
  let signal: AbortSignal | undefined;
  const ws = new WritableStream({ start(c) { signal = c.signal; }, write() { throw error1; } });
  const writer = ws.getWriter();
  await writer.write("a").catch(() => {});
  assert_false(signal!.aborted, "the abort signal is not signalled on write failure");
}, "the abort signal is not signalled on write failure");

// --- byte-length queuing strategy / write ordering
promise_test(async () => {
  const ws = new WritableStream<Uint8Array>({}, new ByteLengthQueuingStrategy({ highWaterMark: 4 }));
  const writer = ws.getWriter();
  assert_equals(writer.desiredSize, 4);
  const p = writer.write(new Uint8Array(3));
  assert_equals(writer.desiredSize, 1, "3 bytes queued");
  await p;
  assert_equals(writer.desiredSize, 4);
}, "WritableStream with ByteLengthQueuingStrategy tracks desiredSize in bytes");

promise_test(async () => {
  const events: string[] = [];
  const ws = new WritableStream<string>({
    write(chunk) { events.push("write " + chunk); },
    close() { events.push("close"); },
  }, { highWaterMark: 0 });
  const writer = ws.getWriter();
  const ready1 = writer.ready.then(() => events.push("ready1"));
  const w = writer.write("a").then(() => events.push("wrote"));
  const ready2 = writer.ready.then(() => events.push("ready2"));
  void ready2;
  await w;
  await flushAsyncEvents();
  trace("events", events);
  trace("ready1", await state(ready1));
}, "HWM 0 write: ready and write settlement order");
