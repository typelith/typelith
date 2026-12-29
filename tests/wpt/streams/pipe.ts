// Port of a representative subset of WPT streams/piping/{general,abort,close-propagation-*,error-propagation-*,flow-control,multiple-propagation,transform-streams}.any.js.
// The propagation files are table-driven here: every case prints the recorded source/sink events so the full matrix is compared against Node.
import { h, RecordingReadable, RecordingWritable, assert_array_equals, assert_equals, assert_false, assert_true, delay, flushAsyncEvents, promise_rejects_exactly, promise_rejects_js, promise_test, state, test, trace } from "./harness.js";

const error1 = new Error("error1");
error1.name = "error1";
const error2 = new Error("error2");
error2.name = "error2";

function describeValue(v: unknown): string {
  if (v instanceof Error) return v.name;
  return String(v);
}

function describeEvents(events: unknown[]): string {
  return events.map(describeValue).join(" ");
}

async function outcome(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "fulfilled";
  } catch (e) {
    return "rejected " + describeValue(e);
  }
}

// --- general
promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.close(); } });
  const ws = new WritableStream<string>();
  const pipe = rs.pipeTo(ws);
  assert_true(rs.locked, "ReadableStream must be locked");
  assert_true(ws.locked, "WritableStream must be locked");
  await pipe;
  assert_false(rs.locked, "ReadableStream must be unlocked after piping");
  assert_false(ws.locked, "WritableStream must be unlocked after piping");
}, "Piping must lock both the ReadableStream and WritableStream, and unlock them when finished");

promise_test(async () => {
  const rs = new ReadableStream<string>();
  const ws = new WritableStream<string>();
  rs.getReader();
  await promise_rejects_js("TypeError", rs.pipeTo(ws), "pipeTo fails with a locked readable");
  assert_false(ws.locked, "pipeTo must not lock the writable");
  const rs2 = new ReadableStream<string>();
  const ws2 = new WritableStream<string>();
  ws2.getWriter();
  await promise_rejects_js("TypeError", rs2.pipeTo(ws2), "pipeTo fails with a locked writable");
  assert_false(rs2.locked, "pipeTo must not lock the readable");
}, "pipeTo must fail if the ReadableStream or WritableStream is locked, and not lock the other");

promise_test(async () => {
  const rs = new ReadableStream<number>({ start(c) { for (let i = 0; i < 10; i++) c.enqueue(i); c.close(); } });
  const rws = new RecordingWritable<number>();
  await rs.pipeTo(rws.stream);
  assert_equals(rws.chunks.length, 10);
  assert_equals(rws.events[rws.events.length - 1], "close");
}, "Piping from a ReadableStream from which lots of chunks are synchronously readable");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<string> | undefined;
  const rs = new ReadableStream<string>({ start(c) { controller = c; } });
  const rws = new RecordingWritable<string>();
  const pipe = rs.pipeTo(rws.stream);
  await delay(10);
  controller!.enqueue("a");
  await delay(10);
  controller!.enqueue("b");
  controller!.close();
  await pipe;
  assert_array_equals(rws.events, ["write", "a", "write", "b", "close"]);
}, "Piping from a ReadableStream for which a chunk becomes asynchronously readable after the pipeTo");

promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.close(); } });
  const ws = new WritableStream<string>();
  await rs.pipeTo(ws, undefined);
  const rs2 = new ReadableStream<string>({ start(c) { c.close(); } });
  await rs2.pipeTo(new WritableStream<string>(), undefined);
}, "pipeTo() promise should resolve if undefined is passed");

promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.close(); } });
  const ws = new WritableStream<string>();
  const options = {
    get preventAbort(): boolean { ws.getWriter(); return false; },
  };
  await promise_rejects_js("TypeError", rs.pipeTo(ws, options), "pipeTo should reject");
}, "pipeTo() should reject if an option getter grabs a writer");

test(() => {
  const rs = new ReadableStream();
  const ws = new WritableStream();
  const order: string[] = [];
  const options = {
    get preventAbort(): boolean { order.push("preventAbort"); return false; },
    get preventCancel(): boolean { order.push("preventCancel"); return false; },
    get preventClose(): boolean { order.push("preventClose"); return false; },
    get signal(): AbortSignal | undefined { order.push("signal"); return undefined; },
  };
  rs.pipeTo(ws, options);
  trace("option getter order", order);
}, "pipeTo reads its options in a fixed order");

// --- matrix: close / error propagation forward and backward
for (const preventClose of [false, true]) {
  for (const sourceEnd of ["close", "error", "open"]) {
    for (const preventAbort of [false, true]) {
      promise_test(async () => {
        const rrs = new RecordingReadable<string>({
          start(c) {
            c.enqueue("a");
            if (sourceEnd === "close") c.close();
            else if (sourceEnd === "error") c.error(error1);
          },
        });
        const rws = new RecordingWritable<string>();
        const p = rrs.stream.pipeTo(rws.stream, { preventClose, preventAbort });
        const result = sourceEnd === "open" ? await state(p) : await outcome(p);
        await flushAsyncEvents();
        trace("result", result);
        trace("source events", describeEvents(rrs.events));
        trace("sink events", describeEvents(rws.events));
        assert_equals(rws.stream.locked, sourceEnd === "open", "writable lock state");
      }, "pipeTo forward propagation: source " + sourceEnd + ", preventClose=" + String(preventClose) + ", preventAbort=" + String(preventAbort));
    }
  }
}

// The number of source pull() calls is not compared in the backward / multiple matrices: the Streams spec leaves "how the chunks are read" to the
// implementation ("flexibility in how this is done"), and Node batches reads before it notices an already-errored sink.
for (const preventCancel of [false, true]) {
  for (const sinkState of ["error-on-write", "closed-before", "errored-before", "closing"]) {
    promise_test(async () => {
      const rrs = new RecordingReadable<string>({
        start(c) { c.enqueue("a"); c.enqueue("b"); },
      });
      const sink: UnderlyingSink<string> = {};
      if (sinkState === "error-on-write") sink.write = (): never => { throw error2; };
      if (sinkState === "errored-before") sink.start = (c): void => { c.error(error2); };
      const rws = new RecordingWritable<string>(sink);
      if (sinkState === "closed-before") await rws.stream.close();
      let closing: Promise<void> | undefined;
      if (sinkState === "closing") {
        const w = rws.stream.getWriter();
        closing = w.close();
        w.releaseLock();
      }
      const p = rrs.stream.pipeTo(rws.stream, { preventCancel });
      const result = await outcome(p);
      await flushAsyncEvents();
      if (closing !== undefined) await closing;
      trace("result", result);
      trace("source events", describeEvents(rrs.events.filter((e) => e !== "pull")));
      trace("sink events", describeEvents(rws.events));
    }, "pipeTo backward propagation: sink " + sinkState + ", preventCancel=" + String(preventCancel));
  }
}

for (const initialSource of ["closed", "errored"]) {
  for (const initialSink of ["erroring", "errored", "closing", "closed"]) {
    for (const prevent of [false, true]) {
      promise_test(async () => {
        const rrs = new RecordingReadable<string>({
          start(c) { if (initialSource === "closed") c.close(); else c.error(error1); },
        });
        let controller: WritableStreamDefaultController | undefined;
        const rws = new RecordingWritable<string>({ start(c) { controller = c; }, write() { return new Promise<void>(() => {}); } });
        const w = rws.stream.getWriter();
        if (initialSink === "erroring") {
          h(w.write("x"));
          controller!.error(error2);
        } else if (initialSink === "errored") {
          controller!.error(error2);
        } else if (initialSink === "closing") {
          h(w.close());
        } else {
          await w.close();
        }
        w.releaseLock();
        await flushAsyncEvents();
        const p = rrs.stream.pipeTo(rws.stream, { preventAbort: prevent, preventClose: prevent, preventCancel: prevent });
        const result = await outcome(Promise.race([p, delay(20).then(() => "timeout")]));
        trace("result", result);
        trace("source events", describeEvents(rrs.events.filter((e) => e !== "pull")));
        trace("sink events", describeEvents(rws.events));
      }, "pipeTo multiple propagation: " + initialSource + " source into " + initialSink + " sink, prevent*=" + String(prevent));
    }
  }
}

// --- abort signal
promise_test(async () => {
  const rrs = new RecordingReadable<string>({ pull(c) { c.error("failed to abort"); } }, { highWaterMark: 0 });
  const ws = new WritableStream<string>();
  const ac = new AbortController();
  ac.abort();
  await promise_rejects_js("AbortError", rrs.stream.pipeTo(ws, { signal: ac.signal }), "pipeTo should reject");
  await rrs.stream.getReader().closed;
  await promise_rejects_js("AbortError", ws.getWriter().closed, "writer.closed should reject");
  assert_equals(rrs.events.length, 2, "cancel should have been called");
  assert_equals(rrs.events[0], "cancel");
  assert_equals((rrs.events[1] as Error).name, "AbortError");
  assert_true(rrs.events[1] instanceof DOMException);
}, "an aborted signal should cause the writable stream to reject with an AbortError");

for (const reason of [null, undefined, error1]) {
  promise_test(async () => {
    const rrs = new RecordingReadable<string>({ pull(c) { c.error("failed to abort"); } }, { highWaterMark: 0 });
    const ws = new WritableStream<string>();
    const ac = new AbortController();
    ac.abort(reason);
    const pipe = rrs.stream.pipeTo(ws, { signal: ac.signal });
    const error = await pipe.then(() => "none", (e) => e as unknown);
    if (reason !== undefined) assert_equals(error, reason, "pipeTo rejects with abort reason");
    else assert_equals((error as Error).name, "AbortError", "pipeTo rejects with AbortError");
    await rrs.stream.getReader().closed;
    await promise_rejects_exactly(error, ws.getWriter().closed, "the writable should be errored with the same object");
    assert_equals(ac.signal.reason, error, "signal.reason should be error");
    assert_equals(rrs.events.length, 2, "cancel should have been called");
    assert_equals(rrs.events[1], error, "the readable should be canceled with the same object");
  }, "(reason: '" + String(reason) + "') all the error objects should be the same object");
}

for (const [preventCancel, preventAbort] of [[true, false], [false, true], [true, true]] as [boolean, boolean][]) {
  promise_test(async () => {
    const rrs = new RecordingReadable<string>({ pull(c) { c.error("failed to abort"); } }, { highWaterMark: 0 });
    const rws = new RecordingWritable<string>();
    const ac = new AbortController();
    ac.abort();
    await promise_rejects_js("AbortError", rrs.stream.pipeTo(rws.stream, { signal: ac.signal, preventCancel, preventAbort }));
    assert_equals(rrs.events.length, preventCancel ? 0 : 2, "cancel only without preventCancel");
    assert_equals(rws.events.length, preventAbort ? 0 : 2, "abort only without preventAbort");
    await rws.stream.getWriter().ready.catch(() => {});
  }, "abort with preventCancel=" + String(preventCancel) + " preventAbort=" + String(preventAbort));
}

for (const reason of [null, undefined, error1]) {
  promise_test(async () => {
    const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.close(); } });
    const ac = new AbortController();
    const rws = new RecordingWritable<string>({ write() { ac.abort(reason); } });
    const pipe = rs.pipeTo(rws.stream, { signal: ac.signal });
    const error = await pipe.then(() => "none", (e) => e as unknown);
    if (reason !== undefined) assert_equals(error, reason);
    else assert_equals((error as Error).name, "AbortError");
    assert_equals(ac.signal.reason, error, "signal.reason should be error");
    trace("sink events", describeEvents(rws.events));
  }, "(reason: '" + String(reason) + "') abort during a write: sink events");
}

promise_test(async () => {
  const rrs = new RecordingReadable<string>({}, { highWaterMark: 0 });
  const rws = new RecordingWritable<string>();
  const ac = new AbortController();
  const pipe = rrs.stream.pipeTo(rws.stream, { signal: ac.signal });
  await flushAsyncEvents();
  ac.abort(error1);
  await promise_rejects_exactly(error1, pipe);
  await flushAsyncEvents();
  trace("source events", describeEvents(rrs.events));
  trace("sink events", describeEvents(rws.events));
}, "abort while waiting on a pending read");

promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.close(); } });
  const ws = new WritableStream<string>();
  const ac = new AbortController();
  await rs.pipeTo(ws, { signal: ac.signal });
  ac.abort();
  assert_false(rs.locked);
  assert_false(ws.locked);
}, "an abort after pipeTo has finished does nothing");

promise_test(async () => {
  const log: string[] = [];
  const rs = new ReadableStream<string>({ cancel() { log.push("cancel"); } }, { highWaterMark: 0 });
  const ws = new WritableStream<string>({ abort() { log.push("abort"); } });
  const ac = new AbortController();
  const pipe = rs.pipeTo(ws, { signal: ac.signal });
  ac.abort();
  await pipe.catch(() => {});
  await flushAsyncEvents();
  trace("order of cancel and abort", log);
}, "abort signal: order of source cancel and sink abort");

// --- flow control
promise_test(async () => {
  const rrs = new RecordingReadable<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.enqueue("c"); } });
  const rws = new RecordingWritable<string>(undefined, { highWaterMark: 0 });
  rrs.stream.pipeTo(rws.stream);
  await flushAsyncEvents();
  assert_array_equals(rrs.events, [], "pull is not called when the source queue is full");
  assert_array_equals(rws.events, [], "nothing written while the sink does not desire chunks");
}, "Piping from a non-empty ReadableStream into a WritableStream that does not desire chunks");

promise_test(async () => {
  let resolveWrite: () => void = () => {};
  const rws = new RecordingWritable<string>({ write() { return new Promise<void>((r) => { resolveWrite = r; }); } }, { highWaterMark: 1 });
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.enqueue("c"); c.close(); } });
  const pipe = rs.pipeTo(rws.stream);
  await flushAsyncEvents();
  trace("after first flush", describeEvents(rws.events));
  resolveWrite();
  await flushAsyncEvents();
  trace("after first ack", describeEvents(rws.events));
  resolveWrite();
  await flushAsyncEvents();
  resolveWrite();
  await pipe;
  trace("final", describeEvents(rws.events));
}, "Piping to a WritableStream that does not consume the writes fast enough exerts backpressure on the ReadableStream");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<number> | undefined;
  let pulls = 0;
  const rs = new ReadableStream<number>({ start(c) { controller = c; }, pull() { pulls++; } }, { highWaterMark: 0 });
  const rws = new RecordingWritable<number>(undefined, { highWaterMark: 3 });
  rs.pipeTo(rws.stream);
  await flushAsyncEvents();
  const first = pulls;
  controller!.enqueue(1);
  await flushAsyncEvents();
  trace("pulls", [first, pulls]);
  trace("sink", describeEvents(rws.events));
}, "pipeTo pulls while the sink desires chunks");

// --- transform
promise_test(async () => {
  const ts = new TransformStream<string, string>({ transform(chunk, c) { c.enqueue(chunk + chunk); } });
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.close(); } });
  const rws = new RecordingWritable<string>();
  await rs.pipeThrough(ts).pipeTo(rws.stream);
  assert_array_equals(rws.events, ["write", "aa", "write", "bb", "close"]);
}, "pipeThrough with a TransformStream");

test(() => {
  const rs = new ReadableStream();
  const ws = new WritableStream();
  const pair = { readable: new ReadableStream(), writable: ws };
  assert_true(rs.pipeThrough(pair) === pair.readable, "pipeThrough returns the readable");
  rs.pipeTo(new WritableStream()).catch(() => {});
}, "pipeThrough returns the readable of the pair");

test(() => {
  const rs = new ReadableStream();
  const locked = new ReadableStream();
  locked.getReader();
  assert_throws_js_pipe(() => rs.pipeThrough({ readable: locked, writable: new WritableStream() }), false);
  assert_throws_js_pipe(() => rs.pipeThrough({ readable: new ReadableStream(), writable: undefined as unknown as WritableStream }), true);
}, "pipeThrough argument validation");

function assert_throws_js_pipe(fn: () => unknown, mustThrow: boolean): void {
  let threw = "none";
  try { fn(); } catch (e) { threw = (e as Error).name; }
  trace("pipeThrough threw", threw);
  if (mustThrow) assert_equals(threw, "TypeError");
}

promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.close(); } });
  const ws = new WritableStream<string>();
  const rs2 = new ReadableStream<string>({ start(c) { c.close(); } });
  const readable = rs.pipeThrough({ readable: rs2, writable: ws }, { preventClose: true });
  await flushAsyncEvents();
  assert_true(readable === rs2);
  assert_false(rs.locked, "source unlocked after the pipe finishes");
  const w = ws.getWriter();
  await w.write("again").catch(() => {});
}, "pipeThrough with preventClose leaves the writable open");

promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.error(error1); } });
  const ts = new TransformStream<string, string>();
  const out = rs.pipeThrough(ts);
  await promise_rejects_exactly(error1, out.getReader().closed);
}, "pipeThrough propagates a source error to the readable");
