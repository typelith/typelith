// Port of WPT streams/piping/error-propagation-backward.any.js: the cases where the destination is erroring or errors while the pipe
// is running (a write that rejects asynchronously, the last write of a closed source, a sink that never desires chunks, an abort before the
// pipe, controller.error() during a pending write). They pin the order of the reverse cancel and the stored-error propagation. The last upstream
// case of the file ("erroring writable stream before chunk enqueued does not write chunk") trips an assertion in Node 26.12.1 and lives in
// pipe-spec.ts.
import { RecordingReadable, assert_array_equals, assert_equals, assert_unreached, delay, flushAsyncEvents, promise_rejects_exactly, promise_test } from "./harness.js";

const error1 = new Error("error1!");
error1.name = "error1";
const error2 = new Error("error2!");
error2.name = "error2";

const withoutPulls = (events: unknown[]): unknown[] => events.filter((e) => e !== "pull");

/** WPT recordingWritableStream with its controller (resources/recording-streams.js). */
class RecWritable {
  readonly events: unknown[] = [];
  readonly stream: WritableStream<string>;
  controller: WritableStreamDefaultController | undefined;
  constructor(sink: UnderlyingSink<string> = {}, strategy?: QueuingStrategy<string>) {
    const events = this.events;
    const self = this;
    this.stream = new WritableStream<string>({
      start(c) {
        self.controller = c;
        return sink.start === undefined ? undefined : sink.start(c);
      },
      write(chunk, c) {
        events.push("write", chunk);
        return sink.write === undefined ? undefined : sink.write(chunk, c);
      },
      close() {
        events.push("close");
        return sink.close === undefined ? undefined : sink.close();
      },
      abort(reason) {
        events.push("abort", reason);
        return sink.abort === undefined ? undefined : sink.abort(reason);
      },
    }, strategy);
  }
}

function enqueueABC(c: ReadableStreamDefaultController<string>): void {
  c.enqueue("a");
  c.enqueue("b");
  c.enqueue("c");
}

// "rejected cancel promise": the source's cancel() throws error2
function source(variant: string, abc: boolean): UnderlyingDefaultSource<string> {
  const src: UnderlyingDefaultSource<string> = {};
  if (abc) src.start = enqueueABC;
  if (variant === "rejected") src.cancel = (): never => { throw error2; };
  return src;
}

for (const variant of ["fulfilled", "rejected", "preventCancel"]) {
  promise_test(async () => {
    const rs = new RecordingReadable<string>(source(variant, true));
    const ws: RecWritable = new RecWritable({
      write(): Promise<void> | undefined {
        if (ws.events.length > 2) return delay(0).then(() => { throw error1; });
        return undefined;
      },
    });
    const preventCancel = variant === "preventCancel";
    await promise_rejects_exactly(variant === "rejected" ? error2 : error1, rs.stream.pipeTo(ws.stream, { preventCancel }), "pipeTo rejection");
    assert_array_equals(withoutPulls(rs.events), preventCancel ? [] : ["cancel", error1]);
    assert_array_equals(ws.events, ["write", "a", "write", "b"]);
  }, "Errors must be propagated backward: becomes errored during piping due to write, but async; " + variant);
}

for (const variant of ["fulfilled", "rejected", "preventCancel"]) {
  for (const hwm0 of [false, true]) {
    promise_test(async () => {
      const rs = new RecordingReadable<string>(source(variant, false));
      const ws = new RecWritable(undefined, hwm0 ? new CountQueuingStrategy({ highWaterMark: 0 }) : undefined);
      const preventCancel = variant === "preventCancel";
      const pipePromise = promise_rejects_exactly(variant === "rejected" ? error2 : error1, rs.stream.pipeTo(ws.stream, { preventCancel }), "pipeTo rejection");
      setTimeout(() => { ws.controller!.error(error1); }, 10);
      await pipePromise;
      assert_array_equals(withoutPulls(rs.events), preventCancel ? [] : ["cancel", error1]);
      assert_array_equals(ws.events, []);
    }, "Errors must be propagated backward: becomes errored after piping" + (hwm0 ? "; dest never desires chunks" : "") + "; " + variant);
  }
}

for (const preventCancel of [false, true]) {
  promise_test(async () => {
    const rs = new RecordingReadable<string>({
      start(c) {
        enqueueABC(c);
        c.close();
      },
    });
    const ws = new RecWritable({
      write(chunk): Promise<void> | undefined {
        if (chunk === "c") return Promise.reject(error1);
        return undefined;
      },
    });
    await promise_rejects_exactly(error1, rs.stream.pipeTo(ws.stream, { preventCancel }), "pipeTo rejection");
    assert_array_equals(withoutPulls(rs.events), []);
    assert_array_equals(ws.events, ["write", "a", "write", "b", "write", "c"]);
  }, "Errors must be propagated backward: becomes errored after piping due to last write; source is closed; preventCancel=" + String(preventCancel));
}

promise_test(async () => {
  const rs = new RecordingReadable<string>();
  const ws = new RecWritable();
  ws.stream.abort(error1);
  await rs.stream.pipeTo(ws.stream).then(
    () => assert_unreached("the promise must not fulfill"),
    (err: unknown) => {
      assert_equals(err, error1, "the promise must reject with error1");
      assert_array_equals(withoutPulls(rs.events), ["cancel", err]);
      assert_array_equals(ws.events, ["abort", error1]);
    },
  );
}, "Errors must be propagated backward: becomes errored before piping via abort; preventCancel omitted; fulfilled cancel promise");

promise_test(async () => {
  const rs = new RecordingReadable<string>({ cancel(): never { throw error2; } });
  const ws = new RecWritable();
  ws.stream.abort(error1);
  await promise_rejects_exactly(error2, rs.stream.pipeTo(ws.stream), "pipeTo must reject with the cancel error");
  await ws.stream.getWriter().closed.then(
    () => assert_unreached("the promise must not fulfill"),
    (err: unknown) => {
      assert_equals(err, error1, "the promise must reject with error1");
      assert_array_equals(withoutPulls(rs.events), ["cancel", err]);
      assert_array_equals(ws.events, ["abort", error1]);
    },
  );
}, "Errors must be propagated backward: becomes errored before piping via abort; preventCancel omitted; rejected cancel promise");

promise_test(async () => {
  const rs = new RecordingReadable<string>();
  const ws = new RecWritable();
  ws.stream.abort(error1);
  await promise_rejects_exactly(error1, rs.stream.pipeTo(ws.stream, { preventCancel: true }), "pipeTo rejection");
  assert_array_equals(withoutPulls(rs.events), []);
  assert_array_equals(ws.events, ["abort", error1]);
}, "Errors must be propagated backward: becomes errored before piping via abort; preventCancel = true");

promise_test(async () => {
  const rs = new RecordingReadable<string>();
  let resolveWriteCalled: () => void = () => {};
  const writeCalledPromise = new Promise<void>((resolve) => { resolveWriteCalled = resolve; });
  const ws = new RecWritable({
    write(): Promise<void> {
      resolveWriteCalled();
      return flushAsyncEvents();
    },
  });
  const pipePromise = rs.stream.pipeTo(ws.stream);
  rs.controller!.enqueue("a");
  await writeCalledPromise;
  ws.controller!.error(error1);
  await promise_rejects_exactly(error1, pipePromise, "pipeTo rejection");
  assert_array_equals(withoutPulls(rs.events), ["cancel", error1]);
  assert_array_equals(ws.events, ["write", "a"]);
}, "Errors must be propagated backward: erroring via the controller errors once pending write completes");
