// Not a WPT port: a TransformStream whose backpressure flips false -> true -> false inside one synchronous stack while a write is
// parked on it. WHATWG Streams (TransformStreamDefaultSinkWriteAlgorithm) reacts to the one backpressureChangePromise the write captured, so
// the parked write continues exactly once. Node 26.12.1 queues one continuation per false flip and dies with ERR_INTERNAL_ASSERTION
// (writableStreamFinishInFlightWriteWithError) on the second one, so the cases are a deviation fixture; the expectation was checked against
// the spec-shaped web-streams-polyfill 4.0.0 (see README.md).
import { assert_array_equals, assert_equals, delay, promise_test, trace } from "./harness.js";

const error1 = new Error("error1 message");
error1.name = "error1";

function describe(v: unknown): string {
  if (v instanceof Error) return v.name;
  if (v === undefined) return "undefined";
  return JSON.stringify(v);
}

// pull (false) -> enqueue (true) -> controller.error (false): the parked write rejects once with the stored error
promise_test(async () => {
  let ctrl: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { ctrl = c; } });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  await delay(0);
  const log: string[] = [];
  writer.write("a").then(() => { log.push("write fulfilled"); }, (e: unknown) => { log.push("write rejected " + describe(e)); });
  reader.read().then((r) => { log.push("read " + describe(r.value) + " done=" + String(r.done)); }, (e: unknown) => { log.push("read rejected " + describe(e)); });
  ctrl!.enqueue("b");
  log.push("desiredSize " + String(ctrl!.desiredSize));
  ctrl!.error(error1);
  await delay(0);
  writer.closed.then(() => { log.push("closed fulfilled"); }, (e: unknown) => { log.push("closed rejected " + describe(e)); });
  await delay(0);
  trace("events", log);
  assert_array_equals(log, ["desiredSize 0", "read \"b\" done=false", "write rejected error1", "closed rejected error1"]);
}, "a write parked across two backpressure releases in one stack (error) continues once");

// pull (false) -> enqueue (true) -> controller.terminate (false): the parked write rejects once with the terminate TypeError
promise_test(async () => {
  let ctrl: TransformStreamDefaultController<string> | undefined;
  const ts = new TransformStream<string, string>({ start(c) { ctrl = c; } });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  await delay(0);
  const log: string[] = [];
  writer.write("a").then(() => { log.push("write fulfilled"); }, (e: unknown) => { log.push("write rejected " + describe(e)); });
  reader.read().then((r) => { log.push("read " + describe(r.value) + " done=" + String(r.done)); }, (e: unknown) => { log.push("read rejected " + describe(e)); });
  ctrl!.enqueue("b");
  ctrl!.terminate();
  await delay(0);
  const end = await reader.read();
  log.push("read " + describe(end.value) + " done=" + String(end.done));
  trace("events", log);
  assert_array_equals(log, ["read \"b\" done=false", "write rejected TypeError", "read undefined done=true"]);
}, "a write parked across two backpressure releases in one stack (terminate) continues once");

// a single release, then backpressure again before the continuation ran: the parked write still continues (once) and is transformed
promise_test(async () => {
  let ctrl: TransformStreamDefaultController<string> | undefined;
  const transformed: string[] = [];
  const ts = new TransformStream<string, string>({
    start(c) { ctrl = c; },
    transform(chunk, c) { transformed.push(chunk); },
  });
  const writer = ts.writable.getWriter();
  const reader = ts.readable.getReader();
  await delay(0);
  let wrote = "pending";
  writer.write("a").then(() => { wrote = "fulfilled"; }, (e: unknown) => { wrote = "rejected " + describe(e); });
  reader.read();
  ctrl!.enqueue("b");
  await delay(0);
  assert_array_equals(transformed, ["a"], "the parked chunk was transformed once");
  assert_equals(wrote, "fulfilled", "the parked write settled");
}, "a write parked across a release and a re-block in one stack continues once");
