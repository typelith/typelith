// pipeTo cases where Node 26.12.1 departs from WHATWG Streams; a deviation fixture, the expectation was checked against the
// spec-shaped web-streams-polyfill 4.0.0 (see README.md).
//
// 1. Not a WPT port: pipeTo from a byte stream whose last queued chunk is read together with the close. ReadableByteStreamController's
// FillReadRequestFromQueue closes the stream (HandleQueueDrain) before it runs the read request's chunk steps, so the pipe sees "source closed"
// while that chunk is still on its way to the destination. WHATWG Streams ReadableStreamPipeTo: shutdown must "wait until every chunk that has
// been read has been written (i.e. the corresponding promises have settled)", with or without preventClose. Node 26.12.1 resolves the pipe
// before the last write settled under preventClose: true.
// 2. The last case of WPT piping/error-propagation-backward.any.js (the others are in pipe-erroring.ts): Node's forwardChunk asserts
// (ERR_INTERNAL_ASSERTION, the same path as pipe-write-fail.ts) when the destination errored before the chunk arrived.
import { RecordingReadable, assert_array_equals, delay, flushAsyncEvents, promise_rejects_exactly, promise_test, trace } from "./harness.js";

const error1 = new Error("error1!");
error1.name = "error1";

function bytes(...v: number[]): Uint8Array {
  return new Uint8Array(v);
}

type Fill = "start" | "pull";

async function run(fill: Fill, preventClose: boolean): Promise<string[]> {
  const log: string[] = [];
  const rs = new ReadableStream({
    type: "bytes",
    start(c: ReadableByteStreamController) {
      if (fill === "start") {
        c.enqueue(bytes(1, 2));
        c.enqueue(bytes(3));
        c.close();
      }
    },
    pull(c: ReadableByteStreamController) {
      if (fill === "pull") {
        // the first chunk fulfils the pipe's pending read, the second one is queued and read together with the close
        c.enqueue(bytes(1, 2));
        c.enqueue(bytes(3));
        c.close();
      }
    },
  });
  const ws = new WritableStream({
    write(chunk: unknown): Promise<void> {
      log.push("write " + Array.from(chunk as Uint8Array).join(","));
      return delay(5).then(() => { log.push("write done"); });
    },
    close() { log.push("sink close"); },
  });
  await rs.pipeTo(ws, { preventClose }).then(() => { log.push("pipeTo resolved"); }, (e: unknown) => { log.push("pipeTo rejected " + String(e)); });
  await delay(20);
  return log;
}

for (const preventClose of [false, true]) {
  for (const fill of ["start", "pull"] as Fill[]) {
    promise_test(async () => {
      const log = await run(fill, preventClose);
      trace("events", log);
      const tail = preventClose ? ["pipeTo resolved"] : ["sink close", "pipeTo resolved"];
      const head = ["write 1,2", "write done", "write 3", "write done"];
      assert_array_equals(log, head.concat(tail));
    }, "pipeTo from a byte stream whose last chunk is read with the close (" + fill + "), preventClose=" + String(preventClose));
  }
}

promise_test(async () => {
  const rs = new RecordingReadable<string>();
  let wc: WritableStreamDefaultController | undefined;
  const writes: unknown[] = [];
  const ws = new WritableStream<string>({ start(c) { wc = c; }, write(chunk) { writes.push(chunk); } });
  const pipePromise = rs.stream.pipeTo(ws, { preventCancel: true });
  await flushAsyncEvents();
  wc!.error(error1);
  rs.controller!.enqueue("a");
  await promise_rejects_exactly(error1, pipePromise, "pipeTo rejection");
  assert_array_equals(rs.events.filter((e) => e !== "pull"), []);
  assert_array_equals(writes, []);
}, "Errors must be propagated backward: erroring writable stream before chunk enqueued does not write chunk");
