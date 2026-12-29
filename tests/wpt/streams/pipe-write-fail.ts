// Not a WPT port: a write precondition failure of pipeTo's pump. The destination errors synchronously while a chunk is in flight,
// so the pump's write fails its precondition; the pipe must stop reading, reject with the stored error and release both locks.
// Node asserts (ERR_INTERNAL_ASSERTION in forwardChunk, node:internal/webstreams/readablestream) on this path, so the case is a deviation fixture.
import { RecordingReadable, flushAsyncEvents, promise_rejects_exactly, promise_test, trace, assert_false } from "./harness.js";

const error1 = new Error("error1");
error1.name = "error1";

// a precondition failure of the pump's write (the destination errors synchronously while the chunk is in flight) must stop the pump:
// the source is not pulled again
promise_test(async () => {
  const rr = new RecordingReadable<number>({ pull(c) { c.enqueue(1); } }, { highWaterMark: 0 });
  let sinkController: WritableStreamDefaultController | undefined;
  const ws = new WritableStream<number>({ start(c) { sinkController = c; } });
  const pipe = rr.stream.pipeTo(ws, { preventCancel: true });
  sinkController!.error(error1);
  await promise_rejects_exactly(error1, pipe);
  await flushAsyncEvents();
  assert_false(rr.stream.locked, "the source is unlocked after the pipe settled");
  trace("pulls after the destination errored", rr.events.filter((e: unknown): boolean => e === "pull").length);
}, "pipeTo stops pulling the source when a write fails its precondition");
