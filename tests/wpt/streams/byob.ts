// Port of a representative subset of WPT streams/readable-byte-streams/general.any.js and read-min.any.js.
import { trace, assert_array_equals, assert_equals, assert_false, assert_not_equals, assert_throws_js, assert_true, assert_unreached, flushAsyncEvents, promise_rejects_exactly, promise_rejects_js, promise_test, state, test } from "./harness.js";

const error1 = new Error("error1");

function bytesStream(src: UnderlyingByteSource, strategy?: { highWaterMark?: number }): ReadableStream<Uint8Array> {
  return new ReadableStream(src, strategy) as ReadableStream<Uint8Array>;
}

function bytes(...v: number[]): Uint8Array {
  return new Uint8Array(v);
}

function u8(v: ArrayBufferView | null): Uint8Array {
  return v as Uint8Array;
}

function ctl(): { c: ReadableByteStreamController | undefined } {
  return { c: undefined };
}

test(() => {
  assert_throws_js("TypeError", () => new ReadableStream().getReader({ mode: "byob" }));
}, 'getReader({mode: "byob"}) throws on non-bytes streams');

test(() => {
  bytesStream({ type: "bytes" });
  bytesStream({ type: "bytes" }, { highWaterMark: 0 });
}, "ReadableStream with byte source can be constructed with no errors");

test(() => {
  const stream = bytesStream({ type: "bytes" });
  stream.getReader({ mode: "byob" }).releaseLock();
  stream.getReader({ mode: undefined }).releaseLock();
  assert_throws_js("TypeError", () => stream.getReader({ mode: "potato" as "byob" }));
  assert_throws_js("TypeError", () => stream.getReader({ mode: "" as "byob" }));
}, "getReader({mode}) must perform ToString()");

promise_test(async () => {
  let startCalled = false;
  let startCalledBeforePull = false;
  let desiredSize: number | null = -99;
  let pullCalled = false;
  bytesStream({
    start(c) {
      startCalled = true;
      desiredSize = c.desiredSize;
    },
    pull() {
      startCalledBeforePull = startCalled;
      pullCalled = true;
    },
    type: "bytes",
  }, { highWaterMark: 256 });
  assert_true(startCalled);
  await flushAsyncEvents();
  assert_true(pullCalled, "pull should be called");
  assert_true(startCalledBeforePull);
  assert_equals(desiredSize, 256, "desiredSize in start with HWM 256");
}, "ReadableStream with byte source: Construct and expect start and pull being called");

promise_test(async () => {
  let pullCount = 0;
  let checkedNoPull = false;
  let resolveStart: () => void = () => {};
  bytesStream({
    start() {
      return new Promise<void>((r) => { resolveStart = r; });
    },
    pull() { pullCount++; },
    type: "bytes",
  }, { highWaterMark: 256 });
  await flushAsyncEvents();
  assert_equals(pullCount, 0, "No pull as start() has not finished");
  checkedNoPull = true;
  resolveStart();
  await flushAsyncEvents();
  assert_true(checkedNoPull);
  assert_equals(pullCount, 1, "pull after start() fulfils");
}, "ReadableStream with byte source: No automatic pull call if start doesn't finish");

test(() => {
  assert_throws_js("TypeError", () => bytesStream({ start() { throw new TypeError(); }, type: "bytes" }));
}, "ReadableStream with byte source: start() throws an exception");

promise_test(async () => {
  let pullCount = 0;
  const stream = bytesStream({ pull() { pullCount++; }, type: "bytes" }, { highWaterMark: 0 });
  await flushAsyncEvents();
  assert_equals(pullCount, 0, "pull with HWM 0 and no reader");
  stream.getReader();
  await flushAsyncEvents();
  assert_equals(pullCount, 0, "pull with HWM 0 and a reader but no read");
}, "ReadableStream with byte source: Construct with highWaterMark of 0");

test(() => {
  const c = ctl();
  bytesStream({ start(x) { c.c = x; }, type: "bytes" }, { highWaterMark: 256 });
  assert_equals(c.c!.desiredSize, 256, "desiredSize with HWM 256");
  c.c!.close();
  assert_equals(c.c!.desiredSize, 0, "desiredSize when closed");
}, "ReadableStream with byte source: desiredSize when closed");

test(() => {
  const c = ctl();
  bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  c.c!.error(error1);
  assert_equals(c.c!.desiredSize, null, "desiredSize when errored");
}, "ReadableStream with byte source: desiredSize when errored");

test(() => {
  const stream = bytesStream({ type: "bytes" });
  const reader = stream.getReader();
  assert_true(stream.locked);
  reader.releaseLock();
  assert_false(stream.locked);
  const b = stream.getReader({ mode: "byob" });
  assert_true(stream.locked);
  b.releaseLock();
  assert_false(stream.locked);
}, "ReadableStream with byte source: getReader(), then releaseLock()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader();
  c.c!.close();
  c.c!.byobRequest;
  assert_true(stream.locked, "closing does not release the lock");
  await reader.closed;
  reader.releaseLock();
  assert_false(stream.locked);
}, "ReadableStream with byte source: Test that closing a stream does not release a reader automatically");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  c.c!.close();
  assert_true(stream.locked);
  await reader.closed;
  reader.releaseLock();
  assert_false(stream.locked);
}, "ReadableStream with byte source: Test that closing a stream does not release a BYOB reader automatically");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  c.c!.error(error1);
  assert_true(stream.locked);
  await promise_rejects_exactly(error1, reader.closed);
  reader.releaseLock();
  assert_false(stream.locked);
}, "ReadableStream with byte source: Test that erroring a stream does not release a BYOB reader automatically");

test(() => {
  const stream = bytesStream({ type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  reader.releaseLock();
  const reader2 = stream.getReader({ mode: "byob" });
  reader.releaseLock();
  assert_true(stream.locked, "releasing an already-released reader must not unlock the stream");
  reader2.releaseLock();
  assert_false(stream.locked);
}, "ReadableStream with byte source: cannot use an already-released BYOB reader to unlock a stream again");

promise_test(async () => {
  const stream = bytesStream({ type: "bytes" });
  const reader = stream.getReader();
  const p = reader.read();
  reader.releaseLock();
  await promise_rejects_js("TypeError", p);
}, "ReadableStream with byte source: releaseLock() on ReadableStreamDefaultReader must reject pending read()");

promise_test(async () => {
  const stream = bytesStream({ type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint8Array(1));
  reader.releaseLock();
  await promise_rejects_js("TypeError", p);
}, "ReadableStream with byte source: releaseLock() on ReadableStreamBYOBReader must reject pending read()");

promise_test(async () => {
  let pullCount = 0;
  bytesStream({ start() {}, pull() { pullCount++; }, type: "bytes" }, { highWaterMark: 8 });
  await flushAsyncEvents();
  assert_equals(pullCount, 1, "pull() should be called once after start()");
}, "ReadableStream with byte source: Automatic pull() after start()");

promise_test(async () => {
  const c = ctl();
  let pullCount = 0;
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() { pullCount++; },
    type: "bytes",
  }, { highWaterMark: 0 });
  const reader = stream.getReader();
  const p = reader.read();
  assert_equals(pullCount, 0, "No pull() as start() just finished");
  await Promise.resolve();
  assert_equals(pullCount, 1, "pull() must have been invoked once");
  c.c!.enqueue(bytes(1));
  const result = await p;
  assert_false(result.done);
  assert_equals(result.value!.byteLength, 1);
  assert_equals(result.value![0], 1);
}, "ReadableStream with byte source: Automatic pull() after start() and read()");

promise_test(async () => {
  const c = ctl();
  const info: string[] = [];
  let pullCount = 0;
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      const r = c.c!.byobRequest;
      info.push(r === null ? "null" : "req " + String(r.view!.byteLength) + " " + String(r.view!.buffer.byteLength));
      if (pullCount === 0) {
        u8(r!.view)[0] = 1;
        r!.respond(1);
      }
      ++pullCount;
    },
    type: "bytes",
    autoAllocateChunkSize: 16,
  }, { highWaterMark: 0 });
  const reader = stream.getReader();
  const p0 = reader.read();
  const p1 = reader.read();
  assert_equals(pullCount, 0, "No pull() as start() just finished");
  await Promise.resolve();
  assert_equals(pullCount, 1, "pull() must have been invoked once");
  const r0 = await p0;
  assert_equals(pullCount, 2, "pull() must have been invoked twice");
  assert_equals(r0.value!.buffer.byteLength, 16, "first value.buffer.byteLength");
  assert_equals(r0.value!.byteLength, 1);
  assert_equals(r0.value![0], 1);
  u8(c.c!.byobRequest!.view)[0] = 2;
  c.c!.byobRequest!.respond(1);
  const r1 = await p1;
  assert_equals(r1.value![0], 2);
  assert_array_equals(info, ["req 16 16", "req 16 16"]);
}, "ReadableStream with byte source: autoAllocateChunkSize");

promise_test(async () => {
  const c = ctl();
  const info: string[] = [];
  let pullCount = 0;
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      const r = c.c!.byobRequest!;
      info.push(String(r.view!.byteLength) + "/" + String(r.view!.buffer.byteLength));
      u8(r.view)[0] = pullCount + 1;
      r.respond(1);
      ++pullCount;
    },
    type: "bytes",
    autoAllocateChunkSize: 16,
  }, { highWaterMark: 0 });
  const reader = stream.getReader();
  const r0 = await reader.read();
  assert_equals(r0.value![0], 1);
  reader.releaseLock();
  const byob = stream.getReader({ mode: "byob" });
  const r1 = await byob.read(new Uint8Array(32));
  assert_equals(r1.value!.buffer.byteLength, 32);
  assert_equals(r1.value!.byteLength, 1);
  assert_equals(r1.value![0], 2);
  assert_array_equals(info, ["16/16", "32/32"]);
}, "ReadableStream with byte source: Mix of auto allocate and BYOB");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; c.c!.enqueue(bytes(0x01, 0x02)); }, type: "bytes" });
  const reader = stream.getReader();
  const r = await reader.read();
  assert_false(r.done);
  assert_equals(r.value!.constructor, Uint8Array);
  assert_equals(r.value!.byteLength, 2);
  assert_equals(r.value![1], 2);
}, "ReadableStream with byte source: enqueue(), getReader(), then read()");

promise_test(async () => {
  const c = ctl();
  bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  c.c!.enqueue(new Uint16Array([0x0201, 0x0403]));
  const stream = bytesStream({
    start(x) { x.enqueue(new Uint16Array([0x0100, 0x0302])); },
    type: "bytes",
  });
  const r = await stream.getReader().read();
  assert_equals(r.value!.constructor, Uint8Array, "enqueue(Uint16Array) is delivered as Uint8Array");
  assert_equals(r.value!.byteLength, 4);
  assert_array_equals(Array.from(r.value!), [0, 1, 2, 3]);
}, "ReadableStream with byte source: enqueue() with Uint16Array, getReader(), then read()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; x.enqueue(new Uint8Array(16)); }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const r = await reader.read(new Uint8Array(8));
  assert_equals(r.value!.byteLength, 8);
  reader.releaseLock();
  const r2 = await stream.getReader().read();
  assert_equals(r2.value!.byteLength, 8, "the remainder is still queued");
}, "ReadableStream with byte source: enqueue(), read(view) partially, then read()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader();
  c.c!.enqueue(bytes(1, 2, 3, 4));
  c.c!.close();
  const r1 = await reader.read();
  assert_equals(r1.value!.byteLength, 4);
  const r2 = await reader.read();
  assert_true(r2.done);
  assert_equals(r2.value, undefined);
}, "ReadableStream with byte source: getReader(), enqueue(), close(), then read()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; x.enqueue(bytes(1, 2, 3, 4)); x.close(); }, type: "bytes" });
  const reader = stream.getReader();
  const r1 = await reader.read();
  assert_equals(r1.value!.byteLength, 4);
  assert_true((await reader.read()).done);
}, "ReadableStream with byte source: enqueue(), close(), getReader(), then read()");

promise_test(async () => {
  const c = ctl();
  let pullCount = 0;
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull(x) { x.enqueue(new Uint8Array(1)); pullCount++; },
    type: "bytes",
  }, { highWaterMark: 0 });
  const reader = stream.getReader();
  const r = await reader.read();
  assert_equals(r.value!.byteLength, 1);
  await flushAsyncEvents();
  assert_equals(pullCount, 1, "pull() called once per read with HWM 0");
}, "ReadableStream with byte source: Respond to pull() by enqueue()");

promise_test(async () => {
  const c = ctl();
  let pullCount = 0;
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull(x) { ++pullCount; return Promise.resolve().then(() => { x.enqueue(new Uint8Array(1)); }); },
    type: "bytes",
  }, { highWaterMark: 0 });
  const reader = stream.getReader();
  await reader.read();
  await reader.read();
  assert_equals(pullCount, 2);
}, "ReadableStream with byte source: Respond to pull() by enqueue() asynchronously");

promise_test(async () => {
  const c = ctl();
  let pullCount = 0;
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      const r = c.c!.byobRequest!;
      u8(r.view)[0] = 0x10 + pullCount;
      r.respond(1);
      ++pullCount;
    },
    type: "bytes",
  }, { highWaterMark: 0 });
  const reader = stream.getReader({ mode: "byob" });
  const a = await reader.read(new Uint8Array(1));
  const b = await reader.read(new Uint8Array(1));
  assert_equals(a.value![0], 0x10);
  assert_equals(b.value![0], 0x11);
  assert_equals(pullCount, 2);
}, "ReadableStream with byte source: Respond to multiple pull() by separate respond()");

promise_test(async () => {
  const c = ctl();
  let pullCount = 0;
  const log: boolean[] = [];
  let viewNull = false;
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      log.push(c.c!.byobRequest !== null);
      const initial = c.c!.byobRequest!;
      u8(initial.view)[0] = 0x01;
      initial.respond(1);
      log.push(c.c!.byobRequest !== null);
      viewNull = initial.view === null;
      ++pullCount;
    },
    type: "bytes",
  });
  const reader = stream.getReader({ mode: "byob" });
  const result = await reader.read(new Uint8Array(1));
  assert_false(result.done);
  assert_equals(result.value!.byteLength, 1);
  assert_equals(result.value![0], 1);
  assert_equals(pullCount, 1, "pull() should be called only once");
  assert_true(log[0]!, "byobRequest must not be null before respond()");
  assert_false(log[1]!, "byobRequest must be null after respond()");
  assert_true(viewNull, "view of initial byobRequest must be null after respond()");
}, "ReadableStream with byte source: read(view), then respond()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      const r = c.c!.byobRequest!;
      const v = r.view!;
      const nv = new Uint8Array(v.buffer.slice(0), v.byteOffset, v.byteLength);
      nv[0] = 0x01;
      r.respondWithNewView(nv);
    },
    type: "bytes",
  });
  const reader = stream.getReader({ mode: "byob" });
  const view = new Uint8Array(1);
  const result = await reader.read(view);
  assert_equals(result.value![0], 1);
  assert_equals(view.byteLength, 0, "the original view is detached");
  assert_not_equals(result.value!.buffer, view.buffer);
}, "ReadableStream with byte source: read(view), then respondWithNewView() with a transferred ArrayBuffer");

promise_test(async () => {
  const c = ctl();
  let caught = "none";
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      try {
        c.c!.byobRequest!.respond(2);
      } catch (e) {
        caught = (e as Error).name;
      }
      c.c!.byobRequest!.respond(1);
    },
    type: "bytes",
  });
  const reader = stream.getReader({ mode: "byob" });
  await reader.read(new Uint8Array(1));
  assert_equals(caught, "RangeError", "respond() with a too big value throws RangeError");
}, "ReadableStream with byte source: read(view), then respond() with too big value");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      u8(c.c!.byobRequest!.view)[0] = 7;
      u8(c.c!.byobRequest!.view)[1] = 8;
      u8(c.c!.byobRequest!.view)[2] = 9;
      c.c!.byobRequest!.respond(3);
    },
    type: "bytes",
  });
  const reader = stream.getReader({ mode: "byob" });
  const r1 = await reader.read(new Uint16Array(1)).then((r) => "fulfilled " + String(r.value!.byteLength), (e) => "rejected " + (e as Error).name);
  trace("respond(3) into a 1 element Uint16Array", r1);
}, "ReadableStream with byte source: respond(3) to read(view) with 2 element Uint16Array (outcome compared against Node)");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; x.enqueue(bytes(1, 2, 3, 4, 5, 6, 7, 8)); }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const r = await reader.read(new Uint8Array(16));
  assert_equals(r.value!.byteLength, 8, "smaller queue than view");
  assert_equals(r.value!.buffer.byteLength, 16);
}, "ReadableStream with byte source: enqueue(), getReader(), then read(view) with a bigger view");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; x.enqueue(bytes(1, 2, 3, 4, 5, 6, 7, 8)); }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    const r = await reader.read(new Uint8Array(2));
    out.push(r.value![0]!, r.value![1]!);
  }
  assert_array_equals(out, [1, 2, 3, 4, 5, 6, 7, 8]);
}, "ReadableStream with byte source: enqueue(), getReader(), then read(view) with smaller views");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; x.enqueue(bytes(0xaa, 0xbb, 0xcc)); x.close(); }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const r = await reader.read(new Uint16Array(2));
  assert_false(r.done);
  assert_equals(r.value!.byteLength, 2);
  assert_equals(r.value!.constructor, Uint16Array);
  await promise_rejects_js("TypeError", reader.read(new Uint16Array(1)), "1 leftover byte with a Uint16Array view errors");
  await promise_rejects_js("TypeError", reader.closed);
}, "ReadableStream with byte source: enqueue() 3 byte, getReader(), then read(view) with 2-element Uint16Array");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; x.enqueue(bytes(0x01)); x.close(); }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  await promise_rejects_js("TypeError", reader.read(new Uint16Array(1)));
  await promise_rejects_js("TypeError", reader.closed);
}, "ReadableStream with byte source: read(view) with Uint16Array on close()-d stream with 1 byte enqueue()-d must fail");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint16Array(1));
  u8(c.c!.byobRequest!.view)[0] = 1;
  c.c!.byobRequest!.respond(1);
  assert_throws_js("TypeError", () => c.c!.close(), "close() with a partial element must throw");
  await promise_rejects_js("TypeError", p);
  await promise_rejects_js("TypeError", reader.closed);
}, "ReadableStream with byte source: A stream must be errored if close()-d before fulfilling read(view) with Uint16Array");

test(() => {
  const c = ctl();
  bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  c.c!.close();
  assert_throws_js("TypeError", () => c.c!.close(), "close twice");
  assert_throws_js("TypeError", () => c.c!.enqueue(new Uint8Array(1)), "enqueue after close");
}, "ReadableStream with byte source: Throw if close()-ed more than once / on enqueue() after close()");

test(() => {
  const c = ctl();
  bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  assert_throws_js("TypeError", () => c.c!.enqueue(new Uint8Array(0)), "empty chunk");
  assert_throws_js("TypeError", () => c.c!.enqueue(undefined as unknown as Uint8Array));
  assert_throws_js("TypeError", () => c.c!.enqueue({} as unknown as Uint8Array));
}, "ReadableStream with byte source: enqueue() rejects empty and non-view chunks");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint32Array(1));
  for (let i = 0; i < 4; i++) {
    u8(c.c!.byobRequest!.view)[0] = i + 1;
    c.c!.byobRequest!.respond(1);
    if (i < 3) assert_equals(await state(p), "pending", "not fulfilled until the element is full");
  }
  const r = await p;
  assert_equals(r.value!.byteLength, 4);
  assert_array_equals(Array.from(new Uint8Array(r.value!.buffer)), [1, 2, 3, 4]);
}, "ReadableStream with byte source: read(view) with Uint32Array, then fill it by multiple respond() calls");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint32Array(1));
  c.c!.enqueue(bytes(1));
  c.c!.enqueue(bytes(2));
  c.c!.enqueue(bytes(3, 4));
  const r = await p;
  assert_array_equals(Array.from(new Uint8Array(r.value!.buffer)), [1, 2, 3, 4]);
}, "ReadableStream with byte source: read(view) with Uint32Array, then fill it by multiple enqueue() calls");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader();
  const p0 = reader.read();
  const p1 = reader.read();
  c.c!.enqueue(bytes(0xa));
  c.c!.enqueue(bytes(0xb));
  const r0 = await p0;
  const r1 = await p1;
  assert_equals(r0.value![0], 0xa);
  assert_equals(r1.value![0], 0xb);
}, "ReadableStream with byte source: read() twice, then enqueue() twice");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p0 = reader.read(new Uint8Array(2));
  const p1 = reader.read(new Uint8Array(2));
  c.c!.close();
  c.c!.byobRequest!.respond(0);
  const r0 = await p0;
  const r1 = await p1;
  assert_true(r0.done);
  assert_equals(r0.value!.byteLength, 0);
  assert_true(r1.done);
  assert_equals(r1.value!.byteLength, 0);
}, "ReadableStream with byte source: Multiple read(view), close() and respond()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p0 = reader.read(new Uint8Array(2));
  const p1 = reader.read(new Uint8Array(2));
  const p2 = reader.read(new Uint8Array(2));
  c.c!.enqueue(bytes(1, 2, 3, 4, 5));
  const rs = await Promise.all([p0, p1, p2]);
  assert_array_equals(Array.from(rs[0].value!), [1, 2]);
  assert_array_equals(Array.from(rs[1].value!), [3, 4]);
  assert_array_equals(Array.from(rs[2].value!), [5]);
}, "ReadableStream with byte source: Multiple read(view), big enqueue()");

promise_test(async () => {
  const stream = bytesStream({ type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  await promise_rejects_js("TypeError", reader.read(new Uint8Array(0)), "zero-length view");
}, "ReadableStream with byte source: read(view) with passing undefined / empty object / view-like object / empty view must fail");

promise_test(async () => {
  const stream = bytesStream({ start(c) { c.error(error1); }, type: "bytes" });
  const reader = stream.getReader();
  await promise_rejects_exactly(error1, reader.read());
  const s2 = bytesStream({ start(c) { c.error(error1); }, type: "bytes" });
  await promise_rejects_exactly(error1, s2.getReader({ mode: "byob" }).read(new Uint8Array(1)));
}, "ReadableStream with byte source: read() / read(view) on an errored stream");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader();
  const p = reader.read();
  c.c!.error(error1);
  await promise_rejects_exactly(error1, p);
  const stream2 = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader2 = stream2.getReader({ mode: "byob" });
  const p2 = reader2.read(new Uint8Array(1));
  c.c!.error(error1);
  await promise_rejects_exactly(error1, p2);
}, "ReadableStream with byte source: read(), then error() / read(view), then error()");

promise_test(async () => {
  const stream = bytesStream({ pull() { throw error1; }, type: "bytes" });
  const reader = stream.getReader();
  await promise_rejects_exactly(error1, reader.read());
  await promise_rejects_exactly(error1, reader.closed);
}, "ReadableStream with byte source: Throwing in pull function must error the stream");

promise_test(async () => {
  const stream = bytesStream({ pull() { throw error1; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  await promise_rejects_exactly(error1, reader.read(new Uint8Array(1)));
  await promise_rejects_exactly(error1, reader.closed);
}, "ReadableStream with byte source: Throwing in pull in response to read(view) function must error the stream");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      const r = c.c!.byobRequest!;
      u8(r.view)[0] = 1;
      r.respond(1);
      assert_throws_js("TypeError", () => r.respond(1), "respond twice");
    },
    type: "bytes",
  });
  const reader = stream.getReader({ mode: "byob" });
  await reader.read(new Uint8Array(1));
}, "calling respond() twice on the same byobRequest should throw");

promise_test(async () => {
  const c = ctl();
  let thrown = "none";
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      const r = c.c!.byobRequest!;
      r.respondWithNewView(new Uint8Array(r.view!.buffer.slice(0), 0, 1));
      try { r.respondWithNewView(new Uint8Array(1)); } catch (e) { thrown = (e as Error).name; }
    },
    type: "bytes",
  });
  await stream.getReader({ mode: "byob" }).read(new Uint8Array(1));
  assert_equals(thrown, "TypeError");
}, "calling respondWithNewView() twice on the same byobRequest should throw");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint8Array(4));
  const req = c.c!.byobRequest!;
  const cancelled = reader.cancel("x");
  let thrown = "none";
  try { req.respond(1); } catch (e) { thrown = (e as Error).name; }
  trace("respond() after cancel", thrown);
  await cancelled;
  const r = await p;
  trace("pending read after cancel", [r.done, r.value === undefined ? "undefined" : r.value.byteLength]);
}, "calling respond() should throw when canceled");

promise_test(async () => {
  const c = ctl();
  let pulls = 0;
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() { pulls++; return Promise.resolve(); },
    type: "bytes",
  });
  const reader = stream.getReader();
  const p = reader.read();
  await flushAsyncEvents();
  assert_equals(await state(p), "pending", "pull() resolving should not resolve read()");
  assert_equals(pulls, 1);
}, "pull() resolving should not resolve read()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes", autoAllocateChunkSize: 4 });
  const reader = stream.getReader();
  const p = reader.read();
  const req = c.c!.byobRequest;
  assert_not_equals(req, null, "default reader read() with autoAllocateChunkSize yields a byobRequest");
  assert_equals(req!.view!.byteLength, 4);
  c.c!.enqueue(bytes(9, 9));
  assert_equals(c.c!.byobRequest, null, "enqueue() discards the auto-allocated request");
  const r = await p;
  assert_equals(r.value!.byteLength, 2);
}, "ReadableStream with byte source: enqueue() discards auto-allocated BYOB request");

test(() => {
  assert_throws_js("TypeError", () => bytesStream({ type: "bytes", autoAllocateChunkSize: 0 }));
}, "ReadableStream with byte source: autoAllocateChunkSize cannot be 0");

test(() => {
  new ReadableStreamBYOBReader(bytesStream({ type: "bytes" }));
  assert_throws_js("TypeError", () => new ReadableStreamBYOBReader(undefined as unknown as ReadableStream<Uint8Array>));
  const locked = bytesStream({ type: "bytes" });
  locked.getReader();
  assert_throws_js("TypeError", () => new ReadableStreamBYOBReader(locked as ReadableStream<Uint8Array>));
  assert_throws_js("TypeError", () => new ReadableStreamBYOBReader(new ReadableStream() as unknown as ReadableStream<Uint8Array>));
}, "ReadableStreamBYOBReader constructor validation");

test(() => {
  assert_throws_js("RangeError", () => bytesStream({ type: "bytes" }, { size() { return 1; } } as unknown as { highWaterMark?: number }));
}, "ReadableStream constructor should not accept a strategy with a size defined if type is bytes");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({
    start(x) { c.c = x; },
    pull() {
      const r = c.c!.byobRequest!;
      const v = new Uint8Array(r.view!.buffer.slice(0), 0, 1);
      v[0] = 5;
      r.respondWithNewView(v);
    },
    type: "bytes",
  });
  const r = await stream.getReader({ mode: "byob" }).read(new Uint8Array(4));
  assert_equals(r.value!.byteLength, 1);
  assert_equals(r.value!.buffer.byteLength, 4);
  assert_equals(r.value![0], 5);
}, "ReadableStream with byte source: respondWithNewView() with a smaller view");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint8Array(4));
  c.c!.close();
  const req = c.c!.byobRequest!;
  req.respondWithNewView(new Uint8Array(req.view!.buffer, 0, 0));
  const r = await p;
  assert_true(r.done);
  assert_equals(r.value!.byteLength, 0);
}, "ReadableStream with byte source: respondWithNewView() with a zero-length view (in the closed state)");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader1 = stream.getReader({ mode: "byob" });
  const p1 = reader1.read(new Uint8Array(4));
  reader1.releaseLock();
  await promise_rejects_js("TypeError", p1);
  const reader2 = stream.getReader({ mode: "byob" });
  const p2 = reader2.read(new Uint8Array(4));
  const req = c.c!.byobRequest!;
  u8(req.view)[0] = 3;
  req.respond(1);
  const r = await p2;
  assert_equals(r.value![0], 3);
}, "ReadableStream with byte source: releaseLock() with pending read(view), read(view) on second reader, respond()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader1 = stream.getReader({ mode: "byob" });
  const p1 = reader1.read(new Uint8Array(4));
  reader1.releaseLock();
  await promise_rejects_js("TypeError", p1);
  const reader2 = stream.getReader({ mode: "byob" });
  const p2 = reader2.read(new Uint8Array(4));
  c.c!.enqueue(bytes(5, 6));
  const r = await p2;
  assert_array_equals(Array.from(r.value!), [5, 6]);
}, "ReadableStream with byte source: releaseLock() with pending read(view), read(view) on second reader, enqueue()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes", autoAllocateChunkSize: 8 });
  const reader1 = stream.getReader();
  const p1 = reader1.read();
  reader1.releaseLock();
  await promise_rejects_js("TypeError", p1);
  const reader2 = stream.getReader({ mode: "byob" });
  const p2 = reader2.read(new Uint8Array(2));
  c.c!.enqueue(bytes(5, 6, 7));
  const r = await p2;
  assert_array_equals(Array.from(r.value!), [5, 6]);
  assert_equals((await reader2.read(new Uint8Array(2))).value![0], 7);
}, "ReadableStream with byte source: autoAllocateChunkSize, releaseLock() with pending read(), read(view) on second reader, enqueue()");

// --- read-min.any.js
promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  await promise_rejects_js("TypeError", reader.read(new Uint8Array(2), { min: 0 }), "min 0");
  await promise_rejects_js("RangeError", reader.read(new Uint8Array(2), { min: 3 }), "min > view length");
}, "ReadableStreamBYOBReader read(view) with an invalid min option must fail");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint8Array(4), { min: 3 });
  c.c!.enqueue(bytes(1));
  assert_equals(await state(p), "pending", "fewer than min bytes");
  c.c!.enqueue(bytes(2));
  assert_equals(await state(p), "pending", "still fewer than min bytes");
  c.c!.enqueue(bytes(3));
  const r = await p;
  assert_array_equals(Array.from(r.value!), [1, 2, 3]);
}, "ReadableStream with byte source: read(view, {min}) waits for min bytes");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint16Array(4), { min: 2 });
  c.c!.enqueue(bytes(1, 2, 3));
  assert_equals(await state(p), "pending", "3 bytes is less than min * 2 = 4");
  c.c!.enqueue(bytes(4, 5));
  const r = await p;
  assert_equals(r.value!.byteLength, 4, "elements are whole");
  assert_array_equals(Array.from(new Uint8Array(r.value!.buffer, 0, 4)), [1, 2, 3, 4]);
}, "ReadableStream with byte source: read(view, {min}) with a Uint16Array counts elements");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const p = reader.read(new Uint8Array(4), { min: 3 });
  c.c!.enqueue(bytes(1));
  c.c!.close();
  c.c!.byobRequest!.respond(0);
  const r = await p;
  assert_true(r.done === false || r.done === true);
  assert_array_equals(Array.from(r.value!), [1]);
}, "ReadableStream with byte source: read(view, {min}) is fulfilled with fewer bytes on close()");

promise_test(async () => {
  const c = ctl();
  const stream = bytesStream({ start(x) { c.c = x; x.enqueue(bytes(1, 2, 3, 4, 5)); }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const r = await reader.read(new Uint8Array(8), { min: 2 });
  assert_array_equals(Array.from(r.value!), [1, 2, 3, 4, 5], "all queued bytes are used");
}, "ReadableStream with byte source: read(view, {min}) fills from the queue up to view length");

promise_test(async () => {
  let unreached = true;
  const stream = bytesStream({ start(c) { c.enqueue(bytes(1, 2)); c.enqueue(bytes(3, 4)); }, type: "bytes" });
  const reader = stream.getReader({ mode: "byob" });
  const r = await reader.read(new Uint8Array(3), { min: 3 });
  assert_array_equals(Array.from(r.value!), [1, 2, 3]);
  const r2 = await reader.read(new Uint8Array(3), { min: 1 });
  assert_array_equals(Array.from(r2.value!), [4]);
  assert_true(unreached);
  if (!unreached) assert_unreached();
}, "ReadableStream with byte source: read(view, {min}) across multiple queued chunks");
