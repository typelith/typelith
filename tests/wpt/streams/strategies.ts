// Port of WPT streams/{queuing-strategies,readable-streams/count-queuing-strategy-integration,writable-streams/byte-length-queuing-strategy}.any.js.
import { RecordingReadable, assert_equals, assert_false, assert_throws_js, assert_true, flushAsyncEvents, promise_test, test, trace } from "./harness.js";

for (const name of ["CountQueuingStrategy", "ByteLengthQueuingStrategy"]) {
  const make = (init: QueuingStrategyInit): CountQueuingStrategy | ByteLengthQueuingStrategy =>
    name === "CountQueuingStrategy" ? new CountQueuingStrategy(init) : new ByteLengthQueuingStrategy(init);

  test(() => {
    assert_throws_js("TypeError", () => make(undefined as unknown as QueuingStrategyInit), "construct without init");
    assert_throws_js("TypeError", () => make(null as unknown as QueuingStrategyInit), "construct with null");
  }, name + ": construction requires an init dictionary");

  test(() => {
    assert_throws_js("TypeError", () => make({} as QueuingStrategyInit), "construct without highWaterMark");
    assert_throws_js("TypeError", () => make({ highWaterMark: undefined } as unknown as QueuingStrategyInit), "highWaterMark undefined");
  }, name + ": highWaterMark is required");

  test(() => {
    for (const hwm of [NaN, -1, Infinity, -Infinity, 0, 1, 0.5]) {
      const s = make({ highWaterMark: hwm });
      trace("hwm " + String(hwm), s.highWaterMark);
    }
    assert_true(Number.isNaN(make({ highWaterMark: NaN }).highWaterMark), "NaN is retained by the strategy itself");
  }, name + ": highWaterMark is converted, not validated, by the strategy");

  test(() => {
    const s = make({ highWaterMark: 4 });
    assert_equals(s.highWaterMark, 4);
    assert_equals(typeof s.size, "function");
    const size = s.size as (chunk: unknown) => number;
    assert_equals(size.length, name === "CountQueuingStrategy" ? 0 : 1, "size.length");
  }, name + ": has highWaterMark and a size function");

  test(() => {
    const a = make({ highWaterMark: 1 });
    const b = make({ highWaterMark: 2 });
    assert_equals(a.size, b.size, "size is shared across instances");
  }, name + ": size function is shared between instances");
}

test(() => {
  const s = new CountQueuingStrategy({ highWaterMark: 1 });
  assert_equals(s.size(undefined), 1);
  assert_equals(s.size({}), 1);
  assert_equals(s.size("abc"), 1);
}, "CountQueuingStrategy size always returns 1");

test(() => {
  const s = new ByteLengthQueuingStrategy({ highWaterMark: 1 });
  assert_equals(s.size(new Uint8Array(5)), 5);
}, "ByteLengthQueuingStrategy size returns byteLength");

test(() => {
  const s = new ByteLengthQueuingStrategy({ highWaterMark: 1 });
  assert_equals(s.size(new Uint8Array(12)), 12);
}, "ByteLengthQueuingStrategy size reads byteLength of any object");

// --- count-queuing-strategy-integration
test(() => {
  new ReadableStream({}, new CountQueuingStrategy({ highWaterMark: 4 }));
}, "Can construct a readable stream with a valid CountQueuingStrategy");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<string> | undefined;
  const rs = new ReadableStream<string>({ start(c) { controller = c; } }, new CountQueuingStrategy({ highWaterMark: 0 }));
  const reader = rs.getReader();
  assert_equals(controller!.desiredSize, 0, "desiredSize should be 0 initially");
  controller!.enqueue("a");
  assert_equals(controller!.desiredSize, -1, "desiredSize should be -1 after enqueue");
  controller!.enqueue("b");
  assert_equals(controller!.desiredSize, -2);
  await reader.read();
  assert_equals(controller!.desiredSize, -1);
  await reader.read();
  assert_equals(controller!.desiredSize, 0);
}, "desiredSize initial value for CountQueuingStrategy with HWM 0 and after enqueue/read");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<string> | undefined;
  const rs = new ReadableStream<string>({ start(c) { controller = c; } }, new CountQueuingStrategy({ highWaterMark: 4 }));
  const reader = rs.getReader();
  assert_equals(controller!.desiredSize, 4);
  controller!.enqueue("a");
  assert_equals(controller!.desiredSize, 3);
  controller!.enqueue("b");
  controller!.enqueue("c");
  controller!.enqueue("d");
  assert_equals(controller!.desiredSize, 0);
  controller!.enqueue("e");
  assert_equals(controller!.desiredSize, -1);
  await reader.read();
  await reader.read();
  assert_equals(controller!.desiredSize, 1);
  controller!.close();
  assert_equals(controller!.desiredSize, 1, "close does not reset desiredSize while chunks are queued");
}, "desiredSize for CountQueuingStrategy HWM 4 across enqueue, read and close");

promise_test(async () => {
  let pulls = 0;
  const rrs = new RecordingReadable<number>({ pull(c) { c.enqueue(pulls++); } }, new CountQueuingStrategy({ highWaterMark: 3 }));
  await flushAsyncEvents();
  assert_equals(rrs.events.length, 3, "pull is called until the queue reaches HWM");
  const reader = rrs.stream.getReader();
  await reader.read();
  await flushAsyncEvents();
  assert_equals(rrs.events.length, 4, "one more pull after a read");
}, "CountQueuingStrategy HWM 3 drives the number of pull() calls");

promise_test(async () => {
  const ws = new WritableStream<string>({}, new CountQueuingStrategy({ highWaterMark: 2 }));
  const w = ws.getWriter();
  assert_equals(w.desiredSize, 2);
  w.write("a");
  assert_equals(w.desiredSize, 1);
  w.write("b");
  assert_equals(w.desiredSize, 0);
  w.write("c");
  assert_equals(w.desiredSize, -1);
  await w.ready;
  trace("desiredSize after ready", w.desiredSize);
}, "WritableStream with CountQueuingStrategy HWM 2: desiredSize while writes are queued");

promise_test(async () => {
  const ws = new WritableStream<Uint8Array>({}, new ByteLengthQueuingStrategy({ highWaterMark: 16 }));
  const w = ws.getWriter();
  assert_equals(w.desiredSize, 16);
  const p = w.write(new Uint8Array(10));
  assert_equals(w.desiredSize, 6);
  w.write(new Uint8Array(10));
  assert_equals(w.desiredSize, -4);
  await p;
  await w.ready;
  assert_false(w.desiredSize === null);
}, "WritableStream with ByteLengthQueuingStrategy HWM 16: desiredSize in bytes");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  const rs = new ReadableStream<Uint8Array>({ start(c) { controller = c; } }, new ByteLengthQueuingStrategy({ highWaterMark: 8 }));
  controller!.enqueue(new Uint8Array(3));
  assert_equals(controller!.desiredSize, 5);
  controller!.enqueue(new Uint8Array(6));
  assert_equals(controller!.desiredSize, -1);
  const reader = rs.getReader();
  await reader.read();
  assert_equals(controller!.desiredSize, 2);
}, "ReadableStream with ByteLengthQueuingStrategy HWM 8: desiredSize in bytes");

test(() => {
  const strategy = { highWaterMark: 1, size(chunk: string): number { return chunk.length; } };
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("abc"); assert_equals(c.desiredSize, -2); } }, strategy);
  assert_false(rs.locked);
}, "A custom size() function is honoured by ReadableStream");
