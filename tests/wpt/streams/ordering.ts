// Microtask / macrotask ordering transcripts. Each scenario starts a chain of microtask ticks (t1..t12) next to the stream operations and records,
// on one log, the tick at which every promise settled; a final setTimeout marker ("macro") shows what needed a macrotask. The log is printed as a
// trace line and compared against Node, so the number of promise hops inside the implementation is observable and must match.
import { h, promise_test, trace } from "./harness.js";

const error1 = new Error("error1");
error1.name = "error1";

function startTicks(log: string[], n: number): Promise<void> {
  let p: Promise<void> = Promise.resolve();
  for (let i = 1; i <= n; i++) {
    const label = "t" + String(i);
    p = p.then(() => { log.push(label); });
  }
  return p;
}

function mark<T>(log: string[], label: string, p: Promise<T>): Promise<void> {
  return p.then(() => { log.push(label); }, (e) => { log.push(label + " rejected " + (e instanceof Error ? e.name : String(e))); });
}

async function finish(log: string[], ticks: Promise<void>, name: string): Promise<void> {
  await ticks;
  await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
  log.push("macro");
  await new Promise<void>((resolve) => { setTimeout(resolve, 5); });
  trace(name, log);
}

function scenario(name: string, body: (log: string[]) => Promise<unknown>[]): void {
  promise_test(async () => {
    const log: string[] = [];
    const ticks = startTicks(log, 14);
    const pending = body(log);
    // promises that never settle (a closed promise of a stream that stays open) must not hang the scenario: settle what can, then compare
    await Promise.race([Promise.all(pending.map((p) => h(p))), new Promise<void>((resolve) => { setTimeout(resolve, 20); })]);
    await finish(log, ticks, "order");
  }, "ordering: " + name);
}

// --- ReadableStream default
scenario("read() of an already enqueued chunk", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); } });
  const r = rs.getReader();
  return [mark(log, "read", r.read()), mark(log, "closed", r.closed)];
});

scenario("read() then enqueue()", (log) => {
  let ctl: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { ctl = c; } });
  const r = rs.getReader();
  const p = mark(log, "read", r.read());
  ctl!.enqueue(1);
  log.push("enqueued");
  return [p];
});

scenario("read() then close()", (log) => {
  let ctl: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { ctl = c; } });
  const r = rs.getReader();
  const a = mark(log, "read", r.read());
  const b = mark(log, "closed", r.closed);
  ctl!.close();
  return [a, b];
});

scenario("read() then error()", (log) => {
  let ctl: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { ctl = c; } });
  const r = rs.getReader();
  const a = mark(log, "read", r.read());
  const b = mark(log, "closed", r.closed);
  ctl!.error(error1);
  return [a, b];
});

scenario("cancel() of an open stream", (log) => {
  const rs = new ReadableStream<number>({ cancel() { log.push("source cancel"); } });
  const r = rs.getReader();
  return [mark(log, "cancel", r.cancel("x")), mark(log, "closed", r.closed)];
});

scenario("cancel() with an async source cancel", (log) => {
  const rs = new ReadableStream<number>({ cancel() { log.push("source cancel"); return Promise.resolve(); } });
  return [mark(log, "cancel", rs.cancel("x"))];
});

scenario("releaseLock() with a pending read", (log) => {
  const rs = new ReadableStream<number>();
  const r = rs.getReader();
  const a = mark(log, "read", r.read());
  r.releaseLock();
  log.push("released");
  return [a, mark(log, "closed", r.closed)];
});

scenario("pull() promise gating: the second pull waits for the first", (log) => {
  let n = 0;
  const rs = new ReadableStream<number>({
    pull(c) {
      log.push("pull" + String(n));
      c.enqueue(n++);
      return Promise.resolve();
    },
  }, { highWaterMark: 0 });
  const r = rs.getReader();
  return [mark(log, "read0", r.read()), mark(log, "read1", r.read()), mark(log, "read2", r.read())];
});

scenario("ReadableStream.from() of an array", (log) => {
  const rs = ReadableStream.from([1, 2]);
  const r = rs.getReader();
  return [mark(log, "read0", r.read()), mark(log, "read1", r.read()), mark(log, "read2", r.read())];
});

scenario("tee(): cancel both branches", (log) => {
  const rs = new ReadableStream<number>({ cancel() { log.push("source cancel"); } });
  const [a, b] = rs.tee();
  return [mark(log, "a.cancel", a!.cancel("a")), mark(log, "b.cancel", b!.cancel("b"))];
});

// --- async iteration
scenario("async iterator next() x3 over two chunks", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); c.close(); } });
  const it = rs.values();
  return [mark(log, "next0", it.next()), mark(log, "next1", it.next()), mark(log, "next2", it.next())];
});

scenario("async iterator return() while a next() is pending", (log) => {
  const rs = new ReadableStream<number>();
  const it = rs.values();
  const a = mark(log, "next", it.next());
  const b = mark(log, "return", it.return!(undefined));
  return [a, b];
});

// --- WritableStream
scenario("write(), close(): promise order", (log) => {
  const ws = new WritableStream<number>({ write() { log.push("sink write"); }, close() { log.push("sink close"); } });
  const w = ws.getWriter();
  return [mark(log, "ready", w.ready), mark(log, "write", w.write(1)), mark(log, "close", w.close()), mark(log, "closed", w.closed)];
});

scenario("write() with an async sink", (log) => {
  const ws = new WritableStream<number>({ write() { log.push("sink write"); return Promise.resolve(); } });
  const w = ws.getWriter();
  return [mark(log, "write0", w.write(1)), mark(log, "write1", w.write(2)), mark(log, "ready", w.ready)];
});

scenario("write() with HWM 1: ready follows the write", (log) => {
  const ws = new WritableStream<number>({ write() { return Promise.resolve(); } }, { highWaterMark: 1 });
  const w = ws.getWriter();
  const a = mark(log, "write", w.write(1));
  const b = mark(log, "ready", w.ready);
  return [a, b];
});

scenario("abort() of an idle stream", (log) => {
  const ws = new WritableStream<number>({ abort() { log.push("sink abort"); } });
  const w = ws.getWriter();
  return [mark(log, "abort", w.abort(error1)), mark(log, "closed", w.closed), mark(log, "ready", w.ready)];
});

scenario("close() then abort()", (log) => {
  const ws = new WritableStream<number>({ close() { log.push("sink close"); }, abort() { log.push("sink abort"); } });
  const w = ws.getWriter();
  return [mark(log, "close", w.close()), mark(log, "abort", w.abort(error1)), mark(log, "closed", w.closed)];
});

scenario("sink write rejects", (log) => {
  const ws = new WritableStream<number>({ write() { return Promise.reject(error1); } });
  const w = ws.getWriter();
  return [mark(log, "write", w.write(1)), mark(log, "closed", w.closed), mark(log, "ready", w.ready)];
});

scenario("controller.error() while a write is queued", (log) => {
  let ctl: WritableStreamDefaultController | undefined;
  const ws = new WritableStream<number>({ start(c) { ctl = c; }, write() { return new Promise<void>(() => {}); } }, { highWaterMark: 2 });
  const w = ws.getWriter();
  const a = mark(log, "write0", w.write(1));
  const b = mark(log, "write1", w.write(2));
  const c = mark(log, "closed", w.closed);
  ctl!.error(error1);
  return [b, c, a].slice(0, 2).concat([c]);
});

// --- TransformStream
scenario("transform: write then read", (log) => {
  const ts = new TransformStream<number, number>({ transform(chunk, c) { c.enqueue(chunk * 2); } });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "write", w.write(1)), mark(log, "read", r.read())];
});

scenario("transform: close then read", (log) => {
  const ts = new TransformStream<number, number>({ flush() { log.push("flush"); } });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "close", w.close()), mark(log, "read", r.read()), mark(log, "writer.closed", w.closed), mark(log, "reader.closed", r.closed)];
});

scenario("transform: async flush", (log) => {
  const ts = new TransformStream<number, number>({ flush() { log.push("flush"); return Promise.resolve(); } });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "close", w.close()), mark(log, "read", r.read())];
});

scenario("transform: backpressure with HWM 1", (log) => {
  const ts = new TransformStream<number, number>({ transform(chunk, c) { c.enqueue(chunk); log.push("transform" + String(chunk)); } }, undefined, { highWaterMark: 1 });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "write0", w.write(0)), mark(log, "write1", w.write(1)), mark(log, "write2", w.write(2)), mark(log, "read0", r.read()), mark(log, "read1", r.read())];
});

// --- pipes
scenario("pipeTo of two chunks", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); c.close(); } });
  const ws = new WritableStream<number>({ write(ch) { log.push("write" + String(ch)); }, close() { log.push("sink close"); } });
  return [mark(log, "pipeTo", rs.pipeTo(ws))];
});

scenario("pipeTo with an erroring source", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.error(error1); } });
  const ws = new WritableStream<number>({ write(ch) { log.push("write" + String(ch)); }, abort() { log.push("sink abort"); } });
  return [mark(log, "pipeTo", rs.pipeTo(ws))];
});

scenario("pipeTo with a failing sink", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); }, cancel() { log.push("source cancel"); } });
  const ws = new WritableStream<number>({ write() { throw error1; } });
  return [mark(log, "pipeTo", rs.pipeTo(ws))];
});

scenario("pipeThrough an uppercasing transform", (log) => {
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.close(); } });
  const out = rs.pipeThrough(new TransformStream<string, string>({ transform(ch, c) { c.enqueue(ch.toUpperCase()); } }));
  const r = out.getReader();
  return [mark(log, "read0", r.read()), mark(log, "read1", r.read()), mark(log, "read2", r.read())];
});

scenario("pipeTo with a pre-aborted signal", (log) => {
  const rs = new ReadableStream<number>({ cancel() { log.push("source cancel"); } });
  const ws = new WritableStream<number>({ abort() { log.push("sink abort"); } });
  const ac = new AbortController();
  ac.abort(error1);
  return [mark(log, "pipeTo", rs.pipeTo(ws, { signal: ac.signal }))];
});

scenario("pipeTo aborted by a signal after one chunk", (log) => {
  let ctl: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { ctl = c; c.enqueue(1); }, cancel() { log.push("source cancel"); } });
  const ws = new WritableStream<number>({ write(ch) { log.push("write" + String(ch)); }, abort() { log.push("sink abort"); } });
  const ac = new AbortController();
  const p = mark(log, "pipeTo", rs.pipeTo(ws, { signal: ac.signal }));
  void ctl;
  Promise.resolve().then(() => { ac.abort(error1); });
  return [p];
});

// --- byte streams
scenario("byob read of queued bytes", (log) => {
  const rs = new ReadableStream({ type: "bytes", start(c) { c.enqueue(new Uint8Array([1, 2, 3])); } });
  const r = rs.getReader({ mode: "byob" });
  return [mark(log, "read", r.read(new Uint8Array(2))), mark(log, "read2", r.read(new Uint8Array(2)))];
});

scenario("byob read then respond()", (log) => {
  let ctl: ReadableByteStreamController | undefined;
  const rs = new ReadableStream({ type: "bytes", start(c) { ctl = c; } });
  const r = rs.getReader({ mode: "byob" });
  const p = mark(log, "read", r.read(new Uint8Array(2)));
  ctl!.byobRequest!.respond(1);
  log.push("responded");
  return [p];
});

scenario("byte stream tee", (log) => {
  const rs = new ReadableStream({ type: "bytes", start(c) { c.enqueue(new Uint8Array([1, 2])); c.close(); } });
  const [a, b] = rs.tee();
  const ra = a!.getReader({ mode: "byob" });
  const rb = b!.getReader();
  return [mark(log, "a.read", ra.read(new Uint8Array(4))), mark(log, "b.read", rb.read()), mark(log, "a.closed", ra.closed), mark(log, "b.closed", rb.closed)];
});

// --- second batch: errors, cancellation, queued operations, byte streams, iteration
scenario("pipeTo: source closes with preventClose", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.close(); } });
  const ws = new WritableStream<number>({ write(ch) { log.push("write" + String(ch)); }, close() { log.push("sink close"); } });
  return [mark(log, "pipeTo", rs.pipeTo(ws, { preventClose: true }))];
});

scenario("pipeTo: asynchronous source (chunk arrives after the pipe started)", (log) => {
  let ctl: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { ctl = c; } });
  const ws = new WritableStream<number>({ write(ch) { log.push("write" + String(ch)); }, close() { log.push("sink close"); } });
  const p = mark(log, "pipeTo", rs.pipeTo(ws));
  Promise.resolve().then(() => { ctl!.enqueue(1); log.push("enqueued"); }).then(() => { ctl!.close(); });
  return [p];
});

scenario("pipeTo: slow sink exerts backpressure", (log) => {
  const rs = new ReadableStream<number>({ start(c) { for (let i = 0; i < 4; i++) c.enqueue(i); c.close(); } });
  const ws = new WritableStream<number>({ write(ch) { log.push("write" + String(ch)); return Promise.resolve(); }, close() { log.push("sink close"); } });
  return [mark(log, "pipeTo", rs.pipeTo(ws))];
});

scenario("pipeTo: sink with HWM 3 takes a batch", (log) => {
  const rs = new ReadableStream<number>({ start(c) { for (let i = 0; i < 4; i++) c.enqueue(i); c.close(); } });
  const ws = new WritableStream<number>({ write(ch) { log.push("write" + String(ch)); }, close() { log.push("sink close"); } }, { highWaterMark: 3 });
  return [mark(log, "pipeTo", rs.pipeTo(ws))];
});

scenario("pipeTo: byte source", (log) => {
  const rs = new ReadableStream({ type: "bytes", start(c) { c.enqueue(new Uint8Array([1, 2])); c.close(); } }) as ReadableStream<Uint8Array>;
  const ws = new WritableStream<Uint8Array>({ write(ch) { log.push("write" + String(ch.byteLength)); }, close() { log.push("sink close"); } });
  return [mark(log, "pipeTo", rs.pipeTo(ws))];
});

scenario("pipeTo: closed destination", (log) => {
  const rs = new ReadableStream<number>({ cancel() { log.push("source cancel"); } });
  const ws = new WritableStream<number>();
  const w = ws.getWriter();
  const closeP = mark(log, "close", w.close());
  w.releaseLock();
  return [closeP, mark(log, "pipeTo", rs.pipeTo(ws))];
});

scenario("pipeTo: errored destination", (log) => {
  const rs = new ReadableStream<number>({ cancel() { log.push("source cancel"); } });
  const ws = new WritableStream<number>({ start(c) { c.error(error1); } });
  return [mark(log, "pipeTo", rs.pipeTo(ws))];
});

scenario("pipeTo: source errors after a chunk", (log) => {
  let ctl: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { ctl = c; c.enqueue(1); } });
  const ws = new WritableStream<number>({ write(ch) { log.push("write" + String(ch)); }, abort() { log.push("sink abort"); } });
  const p = mark(log, "pipeTo", rs.pipeTo(ws));
  Promise.resolve().then(() => Promise.resolve()).then(() => { ctl!.error(error1); });
  return [p];
});

scenario("pipeTo: preventAbort and preventCancel on a sink error", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); }, cancel() { log.push("source cancel"); } });
  const ws = new WritableStream<number>({ write() { throw error1; } });
  return [mark(log, "pipeTo", rs.pipeTo(ws, { preventCancel: true }))];
});

scenario("pipeThrough: through an identity TransformStream with 3 chunks", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); c.enqueue(3); c.close(); } });
  const out = rs.pipeThrough(new TransformStream<number, number>());
  const r = out.getReader();
  return [mark(log, "read0", r.read()), mark(log, "read1", r.read()), mark(log, "read2", r.read()), mark(log, "read3", r.read()), mark(log, "closed", r.closed)];
});

scenario("tee(): source errors", (log) => {
  let ctl: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { ctl = c; } });
  const [a, b] = rs.tee();
  const ra = a!.getReader();
  const rb = b!.getReader();
  const x = mark(log, "a.read", ra.read());
  const y = mark(log, "b.closed", rb.closed);
  ctl!.error(error1);
  return [x, y, mark(log, "a.closed", ra.closed)];
});

scenario("tee(): chunk forwarded to both branches", (log) => {
  let ctl: ReadableStreamDefaultController<number> | undefined;
  const rs = new ReadableStream<number>({ start(c) { ctl = c; } });
  const [a, b] = rs.tee();
  const ra = a!.getReader();
  const rb = b!.getReader();
  const x = mark(log, "a.read", ra.read());
  const y = mark(log, "b.read", rb.read());
  ctl!.enqueue(1);
  return [x, y];
});

scenario("async iterator: for-await over two chunks", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); c.close(); } });
  const run = async (): Promise<void> => {
    for await (const v of rs) log.push("chunk" + String(v));
    log.push("end");
  };
  return [run()];
});

scenario("async iterator: break cancels", (log) => {
  const rs = new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); }, cancel() { log.push("source cancel"); } });
  const run = async (): Promise<void> => {
    for await (const v of rs) {
      log.push("chunk" + String(v));
      break;
    }
    log.push("after");
  };
  return [run()];
});

scenario("ReadableStream.from(): async generator", (log) => {
  async function* gen(): AsyncGenerator<number> {
    yield 1;
    yield 2;
  }
  const r = ReadableStream.from(gen()).getReader();
  return [mark(log, "read0", r.read()), mark(log, "read1", r.read()), mark(log, "read2", r.read()), mark(log, "closed", r.closed)];
});

scenario("ReadableStream.from(): cancel returns the iterator", (log) => {
  const it = {
    next(): Promise<IteratorResult<number>> { return Promise.resolve({ done: false, value: 1 }); },
    return(): Promise<IteratorResult<number>> { log.push("iterator return"); return Promise.resolve({ done: true, value: undefined }); },
    [Symbol.asyncIterator](): AsyncIterator<number> { return this; },
  };
  const rs = ReadableStream.from(it as AsyncIterable<number>);
  const r = rs.getReader();
  const a = mark(log, "read", r.read());
  return [a, mark(log, "cancel", r.cancel("x"))];
});

// --- WritableStream: queued operations
scenario("write() x3 with HWM 3 then close()", (log) => {
  const ws = new WritableStream<number>({ write(ch) { log.push("sink write" + String(ch)); return Promise.resolve(); }, close() { log.push("sink close"); } }, { highWaterMark: 3 });
  const w = ws.getWriter();
  return [mark(log, "w0", w.write(0)), mark(log, "w1", w.write(1)), mark(log, "w2", w.write(2)), mark(log, "close", w.close()), mark(log, "closed", w.closed)];
});

scenario("abort() with a write in flight", (log) => {
  const ws = new WritableStream<number>({
    write() { log.push("sink write"); return new Promise<void>((resolve) => { setTimeout(resolve, 1); }); },
    abort() { log.push("sink abort"); },
  });
  const w = ws.getWriter();
  const a = mark(log, "write", w.write(1));
  const b = new Promise<void>((resolve) => { setTimeout(resolve, 0); }).then(() => mark(log, "abort", w.abort(error1)));
  return [a, b, mark(log, "closed", w.closed)];
});

scenario("releaseLock() of a writer with pending operations", (log) => {
  const ws = new WritableStream<number>({ write() { return Promise.resolve(); } }, { highWaterMark: 0 });
  const w = ws.getWriter();
  const a = mark(log, "ready", w.ready);
  const b = mark(log, "write", w.write(1));
  w.releaseLock();
  return [a, b, mark(log, "closed", w.closed)];
});

scenario("sink close() rejects", (log) => {
  const ws = new WritableStream<number>({ close() { return Promise.reject(error1); } });
  const w = ws.getWriter();
  return [mark(log, "close", w.close()), mark(log, "closed", w.closed), mark(log, "ready", w.ready)];
});

scenario("sink start() rejects", (log) => {
  const ws = new WritableStream<number>({ start() { return Promise.reject(error1); } });
  const w = ws.getWriter();
  return [mark(log, "ready", w.ready), mark(log, "closed", w.closed), mark(log, "write", w.write(1))];
});

// --- TransformStream
scenario("transform: flush enqueues then closes", (log) => {
  const ts = new TransformStream<number, number>({
    flush(c) { c.enqueue(99); log.push("flush"); },
  });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "close", w.close()), mark(log, "read0", r.read()), mark(log, "read1", r.read()), mark(log, "closed", r.closed)];
});

scenario("transform: transform() throws", (log) => {
  const ts = new TransformStream<number, number>({ transform() { throw error1; } }, undefined, { highWaterMark: 1 });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "write", w.write(1)), mark(log, "read", r.read()), mark(log, "writer.closed", w.closed), mark(log, "reader.closed", r.closed)];
});

scenario("transform: async transform with queued writes", (log) => {
  const ts = new TransformStream<number, number>({
    transform(chunk, c) { return new Promise<void>((resolve) => { Promise.resolve().then(() => { c.enqueue(chunk); log.push("transformed" + String(chunk)); resolve(); }); }); },
  }, undefined, { highWaterMark: 4 });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "w0", w.write(0)), mark(log, "w1", w.write(1)), mark(log, "read0", r.read()), mark(log, "read1", r.read())];
});

scenario("transform: readable cancel", (log) => {
  const ts = new TransformStream<number, number>({ cancel() { log.push("transformer cancel"); } });
  const w = ts.writable.getWriter();
  return [mark(log, "cancel", ts.readable.cancel(error1)), mark(log, "closed", w.closed), mark(log, "write", w.write(1))];
});

scenario("transform: writable abort", (log) => {
  const ts = new TransformStream<number, number>({ cancel() { log.push("transformer cancel"); } });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "abort", w.abort(error1)), mark(log, "reader.closed", r.closed)];
});

scenario("transform: terminate", (log) => {
  const ts = new TransformStream<number, number>({ transform(chunk, c) { c.terminate(); } }, undefined, { highWaterMark: 1 });
  const w = ts.writable.getWriter();
  const r = ts.readable.getReader();
  return [mark(log, "write", w.write(1)), mark(log, "read", r.read()), mark(log, "writer.closed", w.closed)];
});

// --- text streams
scenario("TextEncoderStream / TextDecoderStream round trip", (log) => {
  const enc = new TextEncoderStream();
  const dec = new TextDecoderStream();
  const out = new ReadableStream<string>({ start(c) { c.enqueue("héllo"); c.close(); } }).pipeThrough(enc).pipeThrough(dec);
  const r = out.getReader();
  return [mark(log, "read0", r.read()), mark(log, "read1", r.read())];
});

// --- BYOB
scenario("byob: read() then enqueue()", (log) => {
  let ctl: ReadableByteStreamController | undefined;
  const rs = new ReadableStream({ type: "bytes", start(c) { ctl = c; } });
  const r = rs.getReader({ mode: "byob" });
  const p = mark(log, "read", r.read(new Uint8Array(4)));
  ctl!.enqueue(new Uint8Array([1, 2]));
  return [p];
});

scenario("byob: close() with a pending read", (log) => {
  let ctl: ReadableByteStreamController | undefined;
  const rs = new ReadableStream({ type: "bytes", start(c) { ctl = c; } });
  const r = rs.getReader({ mode: "byob" });
  const p = mark(log, "read", r.read(new Uint8Array(4)));
  ctl!.close();
  ctl!.byobRequest!.respond(0);
  return [p, mark(log, "closed", r.closed)];
});

scenario("byob: cancel() with a pending read", (log) => {
  const rs = new ReadableStream({ type: "bytes", cancel() { log.push("source cancel"); } });
  const r = rs.getReader({ mode: "byob" });
  const p = mark(log, "read", r.read(new Uint8Array(4)));
  return [p, mark(log, "cancel", r.cancel("x"))];
});

scenario("byte stream: default reader read() twice then enqueue", (log) => {
  let ctl: ReadableByteStreamController | undefined;
  const rs = new ReadableStream({ type: "bytes", start(c) { ctl = c; } });
  const r = rs.getReader();
  const a = mark(log, "read0", r.read());
  const b = mark(log, "read1", r.read());
  ctl!.enqueue(new Uint8Array([1]));
  ctl!.enqueue(new Uint8Array([2]));
  return [a, b];
});

// --- third batch: state x operation matrices
type WState = "fresh" | "in-flight write" | "queued writes" | "close in flight" | "closed" | "errored" | "aborted" | "erroring";
const writableStates: WState[] = ["fresh", "in-flight write", "queued writes", "close in flight", "closed", "errored", "aborted", "erroring"];
const writableOps: string[] = ["write", "close", "abort", "ready", "closed", "releaseLock"];

function makeWritable(state: WState, log: string[]): { ws: WritableStream<number>; w: WritableStreamDefaultWriter<number>; settle: () => void } {
  let release: () => void = () => {};
  let ctl: WritableStreamDefaultController | undefined;
  const slow = new Promise<void>((resolve) => { release = resolve; });
  const ws = new WritableStream<number>({
    start(c) { ctl = c; },
    write(ch) {
      log.push("sink write" + String(ch));
      return state === "in-flight write" || state === "queued writes" || state === "erroring" ? slow : undefined;
    },
    close() {
      log.push("sink close");
      return state === "close in flight" ? slow : undefined;
    },
    abort(r) { log.push("sink abort " + String(r instanceof Error ? r.name : r)); },
  }, { highWaterMark: 2 });
  const w = ws.getWriter();
  if (state === "in-flight write") h(w.write(1));
  if (state === "queued writes") { h(w.write(1)); h(w.write(2)); }
  if (state === "close in flight") h(w.close());
  if (state === "erroring") { h(w.write(1)); ctl!.error(error1); }
  return { ws, w, settle: release };
}

function stateStep(state: WState, w: WritableStreamDefaultWriter<number>): Promise<void> {
  if (state === "closed") return w.close();
  if (state === "aborted") return w.abort(error1);
  if (state === "errored") {
    return Promise.resolve();
  }
  return Promise.resolve();
}

for (const state of writableStates) {
  for (const op of writableOps) {
    promise_test(async () => {
      const log: string[] = [];
      const ticks = startTicks(log, 14);
      const { w, settle } = makeWritable(state, log);
      if (state === "closed" || state === "aborted") await stateStep(state, w).catch(() => {});
      if (state === "errored") {
        const ws2 = new WritableStream<number>({ start(c) { c.error(error1); } });
        const w2 = ws2.getWriter();
        await h(w2.closed).catch(() => {});
        await runOp(log, w2, op);
      } else {
        await runOp(log, w, op);
      }
      settle();
      await finish(log, ticks, "writable " + state + " / " + op);
    }, "ordering matrix: writable " + state + " then " + op);
  }
}

async function runOp(log: string[], w: WritableStreamDefaultWriter<number>, op: string): Promise<void> {
  const pending: Promise<unknown>[] = [];
  if (op === "write") pending.push(mark(log, "write", w.write(9)));
  else if (op === "close") pending.push(mark(log, "close", w.close()));
  else if (op === "abort") pending.push(mark(log, "abort", w.abort(error2)));
  else if (op === "ready") pending.push(mark(log, "ready", w.ready));
  else if (op === "closed") pending.push(mark(log, "closed", w.closed));
  else if (op === "releaseLock") {
    pending.push(mark(log, "closed", w.closed));
    pending.push(mark(log, "ready", w.ready));
    w.releaseLock();
  }
  await Promise.race([Promise.all(pending), new Promise<void>((resolve) => { setTimeout(resolve, 3); })]);
}

const error2 = new Error("error2");
error2.name = "error2";

type RState = "empty" | "one chunk" | "closed" | "closed with chunk" | "errored" | "cancelled" | "pull rejects";
const readableStates: RState[] = ["empty", "one chunk", "closed", "closed with chunk", "errored", "cancelled", "pull rejects"];
const readableOps: string[] = ["read", "read x2", "cancel", "releaseLock", "closed", "tee", "values", "pipeTo"];

for (const state of readableStates) {
  for (const op of readableOps) {
    // tee() of a closed / cancelled stream closes its branches differently from Node (nextTick): see ordering-tee.ts
    if (op === "tee" && (state === "closed" || state === "cancelled")) continue;
    promise_test(async () => {
      const log: string[] = [];
      const ticks = startTicks(log, 14);
      const rs = new ReadableStream<number>({
        start(c) {
          if (state === "one chunk" || state === "closed with chunk") c.enqueue(1);
          if (state === "closed" || state === "closed with chunk") c.close();
          if (state === "errored") c.error(error1);
        },
        pull() { if (state === "pull rejects") return Promise.reject(error1); return undefined; },
        cancel() { log.push("source cancel"); },
      });
      if (state === "cancelled") await rs.cancel("x");
      const r = rs.getReader();
      const pending: Promise<unknown>[] = [];
      if (op === "read") pending.push(mark(log, "read", r.read()));
      else if (op === "read x2") { pending.push(mark(log, "read0", r.read())); pending.push(mark(log, "read1", r.read())); }
      else if (op === "cancel") pending.push(mark(log, "cancel", r.cancel("y")));
      else if (op === "releaseLock") { pending.push(mark(log, "closed", r.closed)); r.releaseLock(); }
      else if (op === "closed") pending.push(mark(log, "closed", r.closed));
      else if (op === "tee") {
        r.releaseLock();
        const [a, b] = rs.tee();
        pending.push(mark(log, "a.read", a!.getReader().read()));
        pending.push(mark(log, "b.read", b!.getReader().read()));
      } else if (op === "values") {
        r.releaseLock();
        const it = rs.values();
        pending.push(mark(log, "next", it.next()));
        pending.push(mark(log, "return", it.return!(undefined)));
      } else if (op === "pipeTo") {
        r.releaseLock();
        const ws = new WritableStream<number>({ write(ch) { log.push("sink write" + String(ch)); }, close() { log.push("sink close"); }, abort() { log.push("sink abort"); } });
        pending.push(mark(log, "pipeTo", rs.pipeTo(ws)));
      }
      await Promise.race([Promise.all(pending.map((p) => h(p))), new Promise<void>((resolve) => { setTimeout(resolve, 3); })]);
      await finish(log, ticks, "readable " + state + " / " + op);
    }, "ordering matrix: readable " + state + " then " + op);
  }
}

type TState = "fresh" | "closed writable" | "readable cancelled" | "writable aborted" | "errored by transform" | "terminated";
const transformStates: TState[] = ["fresh", "closed writable", "readable cancelled", "writable aborted", "errored by transform", "terminated"];
const transformOps: string[] = ["write", "read", "close", "abort", "cancel", "writer.closed", "reader.closed"];

for (const state of transformStates) {
  for (const op of transformOps) {
    promise_test(async () => {
      const log: string[] = [];
      const ticks = startTicks(log, 14);
      const ts = new TransformStream<number, number>({
        transform(chunk, c) {
          if (state === "errored by transform") throw error1;
          if (state === "terminated") c.terminate();
          else c.enqueue(chunk);
        },
        flush() { log.push("flush"); },
        cancel(r) { log.push("transformer cancel"); void r; },
      }, undefined, { highWaterMark: 1 });
      const w = ts.writable.getWriter();
      const r = ts.readable.getReader();
      if (state === "closed writable") await h(w.close());
      if (state === "readable cancelled") await h(r.cancel(error2));
      if (state === "writable aborted") await h(w.abort(error2));
      if (state === "errored by transform" || state === "terminated") await h(w.write(1)).catch(() => {});
      const pending: Promise<unknown>[] = [];
      if (op === "write") pending.push(mark(log, "write", w.write(5)));
      else if (op === "read") pending.push(mark(log, "read", r.read()));
      else if (op === "close") pending.push(mark(log, "close", w.close()));
      else if (op === "abort") pending.push(mark(log, "abort", w.abort(error2)));
      else if (op === "cancel") pending.push(mark(log, "cancel", r.cancel(error2)));
      else if (op === "writer.closed") pending.push(mark(log, "writer.closed", w.closed));
      else pending.push(mark(log, "reader.closed", r.closed));
      await Promise.race([Promise.all(pending.map((p) => h(p))), new Promise<void>((resolve) => { setTimeout(resolve, 3); })]);
      await finish(log, ticks, "transform " + state + " / " + op);
    }, "ordering matrix: transform " + state + " then " + op);
  }
}
