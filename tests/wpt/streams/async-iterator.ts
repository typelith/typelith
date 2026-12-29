// Port of WPT streams/readable-streams/async-iterator.any.js.
import { RecordingReadable, assert_array_equals, assert_equals, assert_false, assert_read, assert_throws_js, assert_true, assert_unreached, flushAsyncEvents, promise_rejects_exactly, promise_test, test } from "./harness.js";

const error1 = new Error("error1");

function ret(it: ReadableStreamAsyncIterator<unknown>): Promise<IteratorResult<unknown, undefined>> {
  return it.return!(undefined);
}

function source123(): ReadableStream<number> {
  return new ReadableStream<number>({ start(c) { c.enqueue(1); c.enqueue(2); c.enqueue(3); c.close(); } });
}

function errorAfterFirst(): ReadableStream<number> {
  let timesPulled = 0;
  return new ReadableStream<number>({
    pull(c) {
      if (timesPulled === 0) {
        c.enqueue(0);
        ++timesPulled;
      } else {
        c.error(error1);
      }
    },
  });
}

test(() => {
  const it = new ReadableStream().values();
  assert_equals(typeof it.next, "function");
  assert_equals(typeof it.return, "function");
  assert_equals((it as unknown as { throw?: unknown }).throw, undefined, "throw should not exist");
}, "Async iterator instances should have the correct list of properties");

promise_test(async () => {
  const chunks: number[] = [];
  for await (const chunk of source123()) chunks.push(chunk);
  assert_array_equals(chunks, [1, 2, 3]);
}, "Async-iterating a push source");

promise_test(async () => {
  let i = 1;
  const s = new ReadableStream<number>({
    pull(c) {
      c.enqueue(i);
      if (i >= 3) c.close();
      i += 1;
    },
  });
  const chunks: number[] = [];
  for await (const chunk of s) chunks.push(chunk);
  assert_array_equals(chunks, [1, 2, 3]);
}, "Async-iterating a pull source");

promise_test(async () => {
  const s = new ReadableStream<undefined>({ start(c) { c.enqueue(undefined); c.enqueue(undefined); c.enqueue(undefined); c.close(); } });
  const chunks: undefined[] = [];
  for await (const chunk of s) chunks.push(chunk);
  assert_array_equals(chunks, [undefined, undefined, undefined]);
}, "Async-iterating a push source with undefined values");

promise_test(async () => {
  let i = 1;
  const s = new RecordingReadable<number>({
    pull(c) {
      c.enqueue(i);
      if (i >= 3) c.close();
      i += 1;
    },
  }, new CountQueuingStrategy({ highWaterMark: 0 }));
  const it = s.stream.values();
  assert_array_equals(s.events, []);
  assert_read(await it.next(), 1, false);
  assert_array_equals(s.events, ["pull"]);
  assert_read(await it.next(), 2, false);
  assert_array_equals(s.events, ["pull", "pull"]);
  assert_read(await it.next(), 3, false);
  assert_array_equals(s.events, ["pull", "pull", "pull"]);
  assert_read(await it.next(), undefined, true);
  assert_array_equals(s.events, ["pull", "pull", "pull"]);
}, "Async-iterating a pull source manually");

promise_test(async () => {
  const s = new ReadableStream({ start(c) { c.error("e"); } });
  let caught: unknown = "none";
  try {
    for await (const _chunk of s) { /* nothing */ }
    assert_unreached();
  } catch (e) {
    caught = e;
  }
  assert_equals(caught, "e");
}, "Async-iterating an errored stream throws");

promise_test(async () => {
  const s = new ReadableStream({ start(c) { c.close(); } });
  for await (const _chunk of s) assert_unreached();
}, "Async-iterating a closed stream never executes the loop body, but works fine");

promise_test(async () => {
  const s = new ReadableStream();
  const loop = async (): Promise<void> => {
    for await (const _chunk of s) assert_unreached();
    assert_unreached();
  };
  await Promise.race([loop(), flushAsyncEvents()]);
}, "Async-iterating an empty but not closed/errored stream never executes the loop body and stalls the async function");

promise_test(async () => {
  const s = source123();
  const reader = s.getReader();
  assert_read(await reader.read(), 1, false);
  reader.releaseLock();
  const chunks: number[] = [];
  for await (const chunk of s) chunks.push(chunk);
  assert_array_equals(chunks, [2, 3]);
}, "Async-iterating a partially consumed stream");

for (const type of ["throw", "break", "return"]) {
  for (const preventCancel of [false, true]) {
    promise_test(async () => {
      const s = new RecordingReadable<number>({ start(c) { c.enqueue(0); } });
      const loop = async (): Promise<void> => {
        for await (const _c of s.stream.values({ preventCancel })) {
          if (type === "throw") throw new Error();
          else if (type === "break") break;
          else return;
        }
      };
      try {
        await loop();
      } catch (_e) { /* expected for throw */ }
      if (preventCancel) assert_array_equals(s.events, ["pull"], "cancel() should not be called");
      else assert_array_equals(s.events, ["pull", "cancel", undefined], "cancel() should be called");
    }, "Cancellation behavior when " + type + "ing inside loop body; preventCancel = " + String(preventCancel));
  }
}

for (const preventCancel of [false, true]) {
  promise_test(async () => {
    const s = new RecordingReadable<number>({ start(c) { c.enqueue(0); } });
    const it = s.stream.values({ preventCancel });
    await ret(it);
    if (preventCancel) assert_array_equals(s.events, [], "cancel() should not be called");
    else assert_array_equals(s.events, ["cancel", undefined], "cancel() should be called");
  }, "Cancellation behavior when manually calling return(); preventCancel = " + String(preventCancel));
}

promise_test(async () => {
  const it = errorAfterFirst()[Symbol.asyncIterator]();
  assert_read(await it.next(), 0, false, "1st next()");
  await promise_rejects_exactly(error1, it.next(), "2nd next()");
}, "next() rejects if the stream errors");

promise_test(async () => {
  const it = errorAfterFirst()[Symbol.asyncIterator]();
  const r = await ret(it);
  assert_read(r, undefined, true);
}, "return() does not rejects if the stream has not errored yet");

promise_test(async () => {
  const s = new ReadableStream({ pull(c) { c.error(error1); } });
  const it = s[Symbol.asyncIterator]();
  await flushAsyncEvents();
  await promise_rejects_exactly(error1, ret(it));
}, "return() rejects if the stream has errored");

promise_test(async () => {
  const it = errorAfterFirst()[Symbol.asyncIterator]();
  assert_read(await it.next(), 0, false, "1st next()");
  await promise_rejects_exactly(error1, it.next(), "2nd next()");
  assert_read(await it.next(), undefined, true, "3rd next()");
}, "next() that succeeds; next() that reports an error; next()");

promise_test(async () => {
  const it = errorAfterFirst()[Symbol.asyncIterator]();
  const r = await Promise.allSettled([it.next(), it.next(), it.next()]);
  assert_equals(r[0]!.status, "fulfilled", "1st next() promise status");
  assert_read((r[0] as PromiseFulfilledResult<IteratorResult<number>>).value, 0, false, "1st next()");
  assert_equals(r[1]!.status, "rejected", "2nd next() promise status");
  assert_equals((r[1] as PromiseRejectedResult).reason, error1, "2nd next() rejection reason");
  assert_equals(r[2]!.status, "fulfilled", "3rd next() promise status");
  assert_read((r[2] as PromiseFulfilledResult<IteratorResult<number>>).value, undefined, true, "3rd next()");
}, "next() that succeeds; next() that reports an error(); next() [no awaiting]");

promise_test(async () => {
  const it = errorAfterFirst()[Symbol.asyncIterator]();
  assert_read(await it.next(), 0, false, "1st next()");
  await promise_rejects_exactly(error1, it.next(), "2nd next()");
  assert_read(await ret(it), undefined, true, "return()");
}, "next() that succeeds; next() that reports an error(); return()");

promise_test(async () => {
  const it = errorAfterFirst()[Symbol.asyncIterator]();
  const r = await Promise.allSettled([it.next(), it.next(), ret(it)]);
  assert_equals(r[0]!.status, "fulfilled");
  assert_equals(r[1]!.status, "rejected");
  assert_equals((r[1] as PromiseRejectedResult).reason, error1);
  assert_equals(r[2]!.status, "fulfilled", "return() promise status");
  assert_read((r[2] as PromiseFulfilledResult<IteratorResult<number>>).value, undefined, true, "return()");
}, "next() that succeeds; next() that reports an error(); return() [no awaiting]");

promise_test(async () => {
  let timesPulled = 0;
  const s = new ReadableStream<number>({ pull(c) { c.enqueue(timesPulled); ++timesPulled; } });
  const it = s[Symbol.asyncIterator]();
  assert_read(await it.next(), 0, false, "next()");
  assert_read(await ret(it), undefined, true, "return()");
  assert_equals(timesPulled, 2);
}, "next() that succeeds; return()");

promise_test(async () => {
  let timesPulled = 0;
  const s = new ReadableStream<number>({ pull(c) { c.enqueue(timesPulled); ++timesPulled; } });
  const it = s[Symbol.asyncIterator]();
  const r = await Promise.allSettled([it.next(), ret(it)]);
  assert_equals(r[0]!.status, "fulfilled");
  assert_read((r[0] as PromiseFulfilledResult<IteratorResult<number>>).value, 0, false, "next()");
  assert_read((r[1] as PromiseFulfilledResult<IteratorResult<number>>).value, undefined, true, "return()");
  assert_equals(timesPulled, 2);
}, "next() that succeeds; return() [no awaiting]");

promise_test(async () => {
  const it = new ReadableStream().values();
  assert_read(await ret(it), undefined, true, "return()");
  assert_read(await it.next(), undefined, true, "next()");
}, "return(); next()");

promise_test(async () => {
  const it = new ReadableStream().values();
  const order: string[] = [];
  const r = await Promise.allSettled([
    ret(it).then((x) => { order.push("return"); return x; }),
    it.next().then((x) => { order.push("next"); return x; }),
  ]);
  assert_array_equals(order, ["return", "next"], "resolve order");
  assert_read((r[0] as PromiseFulfilledResult<IteratorResult<number>>).value, undefined, true, "return()");
  assert_read((r[1] as PromiseFulfilledResult<IteratorResult<number>>).value, undefined, true, "next()");
}, "return(); next() [no awaiting]");

promise_test(async () => {
  let resolveCancelPromise: () => void = () => {};
  const rs = new ReadableStream<number>({
    cancel() {
      return new Promise<void>((r) => { resolveCancelPromise = r; });
    },
  });
  const it = rs.values();
  const returnPromise = ret(it);
  await flushAsyncEvents();
  const nextPromise = it.next();
  const log: string[] = [];
  returnPromise.then(() => log.push("return"));
  nextPromise.then(() => log.push("next"));
  await flushAsyncEvents();
  assert_array_equals(log, [], "neither settles while cancel is pending");
  resolveCancelPromise();
  await Promise.all([returnPromise, nextPromise]);
  assert_array_equals(log, ["return", "next"]);
  assert_read(await returnPromise, undefined, true, "return()");
  assert_read(await nextPromise, undefined, true, "next()");
}, "return(); next() with delayed cancel()");

promise_test(async () => {
  const it = new ReadableStream().values();
  assert_read(await ret(it), undefined, true, "return() 1");
  assert_read(await ret(it), undefined, true, "return() 2");
}, "return(); return()");

promise_test(async () => {
  const it = new ReadableStream().values();
  const r = await Promise.allSettled([ret(it), ret(it)]);
  assert_read((r[0] as PromiseFulfilledResult<IteratorResult<number>>).value, undefined, true, "return() 1");
  assert_read((r[1] as PromiseFulfilledResult<IteratorResult<number>>).value, undefined, true, "return() 2");
}, "return(); return() [no awaiting]");

test(() => {
  const s = new ReadableStream();
  const reader = s.getReader();
  assert_throws_js("TypeError", () => s.values(), "values() should throw");
  reader.releaseLock();
}, "values() throws if there's already a lock");

promise_test(async () => {
  const s = source123();
  const chunks: number[] = [];
  for await (const chunk of s) chunks.push(chunk);
  assert_array_equals(chunks, [1, 2, 3]);
  const reader = s.getReader();
  await reader.closed;
}, "Acquiring a reader after exhaustively async-iterating a stream");

promise_test(async () => {
  const s = errorAfterFirst();
  const it = s[Symbol.asyncIterator]();
  assert_read(await it.next(), 0, false);
  await promise_rejects_exactly(error1, it.next());
  await promise_rejects_exactly(error1, s.getReader().closed);
}, "Acquiring a reader after next() reported an error");

promise_test(async () => {
  const s = source123();
  for await (const chunk of s) {
    if (chunk === 2) break;
  }
  assert_false(s.locked, "break releases the lock");
  const reader = s.getReader();
  assert_read(await reader.read(), undefined, true, "stream was cancelled by break");
}, "Acquiring a reader after partially async-iterating a stream");

promise_test(async () => {
  const s = source123();
  for await (const chunk of s.values({ preventCancel: true })) {
    if (chunk === 1) break;
  }
  assert_false(s.locked);
  const reader = s.getReader();
  assert_read(await reader.read(), 2, false);
  assert_read(await reader.read(), 3, false);
  assert_read(await reader.read(), undefined, true);
}, "Acquiring a reader and reading the remaining chunks after partially async-iterating a stream with preventCancel = true");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<number> | undefined;
  const s = new ReadableStream<number>({ start(c) { controller = c; } });
  const it = s[Symbol.asyncIterator]();
  const p = it.next();
  controller!.close();
  assert_read(await p, undefined, true);
}, "close() while next() is pending");

promise_test(async () => {
  const s = source123();
  const it = s.values();
  assert_true(s.locked);
  await ret(it);
  assert_false(s.locked, "return() releases the lock");
}, "return() releases the lock");
