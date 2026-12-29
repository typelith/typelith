// Port of WPT streams/readable-streams/tee.any.js (including the templatedRSTeeCancel cases).
import { h, RecordingReadable, assert_array_equals, assert_equals, assert_read, assert_true, delay, flushAsyncEvents, promise_rejects_exactly, promise_test, readableStreamToArray, test } from "./harness.js";

test(() => {
  const result = new ReadableStream().tee();
  assert_true(Array.isArray(result), "return value should be an array");
  assert_equals(result.length, 2, "array should have length 2");
  assert_true(result[0] instanceof ReadableStream);
  assert_true(result[1] instanceof ReadableStream);
}, "ReadableStream teeing: rs.tee() returns an array of two ReadableStreams");

promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.close(); } });
  const [branch1, branch2] = rs.tee();
  const reader1 = branch1!.getReader();
  const reader2 = branch2!.getReader();
  let branch2Closed = false;
  reader2.closed.then(() => { branch2Closed = true; });
  await Promise.all([
    reader1.closed,
    reader1.read().then((r) => assert_read(r, "a", false)),
    reader1.read().then((r) => assert_read(r, "b", false)),
    reader1.read().then((r) => assert_read(r, undefined, true)),
    reader2.read().then((r) => assert_read(r, "a", false)),
  ]);
  assert_equals(branch2Closed, false, "branch2 should not be closed");
}, "ReadableStream teeing: should be able to read one branch to the end without affecting the other");

promise_test(async () => {
  const theObject = { the: "test object" };
  const rs = new ReadableStream<object>({ start(c) { c.enqueue(theObject); } });
  const [b1, b2] = rs.tee();
  const values = await Promise.all([b1!.getReader().read(), b2!.getReader().read()]);
  assert_equals(values[0].value, values[1].value, "the values should be identical");
}, "ReadableStream teeing: values should be equal across each branch");

promise_test(async () => {
  const theError = { name: "boo!" };
  const rs = new ReadableStream<string>({
    start(c) { c.enqueue("a"); c.enqueue("b"); },
    pull() { throw theError; },
  });
  const branches = rs.tee();
  const reader1 = branches[0].getReader();
  const reader2 = branches[1].getReader();
  await Promise.all([
    promise_rejects_exactly(theError, reader1.closed),
    promise_rejects_exactly(theError, reader2.closed),
    reader1.read().then((r) => assert_read(r, "a", false)),
    reader1.read().then(async (r) => {
      assert_read(r, "b", false);
      await promise_rejects_exactly(theError, reader2.read());
    }).then(() => promise_rejects_exactly(theError, reader1.read())),
  ]);
}, "ReadableStream teeing: errors in the source should propagate to both branches");

promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.close(); } });
  const [branch1, branch2] = rs.tee();
  branch1!.cancel();
  const [c1, c2] = await Promise.all([readableStreamToArray(branch1!), readableStreamToArray(branch2!)]);
  assert_array_equals(c1, [], "branch1 should have no chunks");
  assert_array_equals(c2, ["a", "b"], "branch2 should have two chunks");
}, "ReadableStream teeing: canceling branch1 should not impact branch2");

promise_test(async () => {
  const rs = new ReadableStream<string>({ start(c) { c.enqueue("a"); c.enqueue("b"); c.close(); } });
  const [branch1, branch2] = rs.tee();
  branch2!.cancel();
  const [c1, c2] = await Promise.all([readableStreamToArray(branch1!), readableStreamToArray(branch2!)]);
  assert_array_equals(c1, ["a", "b"], "branch1 should have two chunks");
  assert_array_equals(c2, [], "branch2 should have no chunks");
}, "ReadableStream teeing: canceling branch2 should not impact branch1");

// templatedRSTeeCancel
promise_test(async () => {
  const log: unknown[] = [];
  const rs = new ReadableStream<string>({ cancel(reason) { log.push(reason); } });
  const [b1, b2] = rs.tee();
  const reason1 = new Error("r1");
  const reason2 = new Error("r2");
  await Promise.all([b1!.cancel(reason1), b2!.cancel(reason2)]);
  assert_equals(log.length, 1, "source cancel is called once");
  const composite = log[0] as unknown[];
  assert_equals(composite.length, 2);
  assert_equals(composite[0], reason1);
  assert_equals(composite[1], reason2);
}, "ReadableStream teeing: canceling both branches calls the source cancel once with the composite reason");

promise_test(async () => {
  const log: unknown[] = [];
  const rs = new ReadableStream<string>({ cancel(reason) { log.push(reason); } });
  const [b1, b2] = rs.tee();
  const reason1 = new Error("r1");
  const reason2 = new Error("r2");
  await Promise.all([b2!.cancel(reason2), b1!.cancel(reason1)]);
  const composite = log[0] as unknown[];
  assert_equals(composite[0], reason1, "branch order is fixed regardless of cancel order");
  assert_equals(composite[1], reason2);
}, "ReadableStream teeing: composite cancel reason is ordered by branch");

promise_test(async () => {
  const log: string[] = [];
  const rs = new ReadableStream<string>({ cancel() { log.push("cancel"); } });
  const [b1, _b2] = rs.tee();
  const p = b1!.cancel("x").then(() => log.push("b1 settled"));
  await flushAsyncEvents();
  assert_array_equals(log, [], "cancelling only one branch does not cancel the source or settle");
  const state = await Promise.race([p.then(() => "settled"), delay(5).then(() => "pending")]);
  assert_equals(state, "pending");
}, "ReadableStream teeing: canceling one branch alone leaves the source alone and the promise pending");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<unknown> | undefined;
  const stream = new ReadableStream<unknown>({ start(c) { controller = c; } });
  const [branch1, branch2] = stream.tee();
  const error = new Error();
  error.name = "distinctive";
  controller!.enqueue(undefined);
  controller!.enqueue(undefined);
  await delay(0);
  controller!.error(error);
  const reader1 = branch1!.getReader();
  const reader2 = branch2!.getReader();
  await Promise.all([
    promise_rejects_exactly(error, reader1.closed, "reader1.closed should reject"),
    promise_rejects_exactly(error, reader2.closed, "reader2.closed should reject"),
  ]);
}, "ReadableStream teeing: erroring a teed stream should error both branches");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<unknown> | undefined;
  const rs = new ReadableStream<unknown>({ start(c) { controller = c; } });
  const branches = rs.tee();
  const reader1 = branches[0].getReader();
  const reader2 = branches[1].getReader();
  const promise = Promise.all([reader1.closed, reader2.closed]);
  controller!.close();
  await promise;
}, "ReadableStream teeing: closing the original should immediately close the branches");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<unknown> | undefined;
  const rs = new ReadableStream<unknown>({ start(c) { controller = c; } });
  const branches = rs.tee();
  const reader1 = branches[0].getReader();
  const reader2 = branches[1].getReader();
  const theError = { name: "boo!" };
  const promise = Promise.all([promise_rejects_exactly(theError, reader1.closed), promise_rejects_exactly(theError, reader2.closed)]);
  controller!.error(theError);
  await promise;
}, "ReadableStream teeing: erroring the original should immediately error the branches");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<string> | undefined;
  const rs = new ReadableStream<string>({ start(c) { controller = c; } });
  const [b1, b2] = rs.tee();
  const reader1 = b1!.getReader();
  const reader2 = b2!.getReader();
  const cancelPromise = reader2.cancel();
  controller!.enqueue("a");
  assert_read(await reader1.read(), "a", false, "first read() from branch1");
  controller!.close();
  assert_read(await reader1.read(), undefined, true, "second read() from branch1");
  await Promise.all([reader1.closed, cancelPromise]);
}, "ReadableStream teeing: canceling branch1 should finish when branch2 reads until end of stream");

promise_test(async () => {
  let controller: ReadableStreamDefaultController<string> | undefined;
  const theError = { name: "boo!" };
  const rs = new ReadableStream<string>({ start(c) { controller = c; } });
  const [b1, b2] = rs.tee();
  const reader1 = b1!.getReader();
  const reader2 = b2!.getReader();
  const cancelPromise = reader2.cancel();
  controller!.error(theError);
  await Promise.all([promise_rejects_exactly(theError, reader1.read()), cancelPromise]);
}, "ReadableStream teeing: canceling branch1 should finish when original stream errors");

promise_test(async () => {
  const [branch1, branch2] = new ReadableStream({}).tee();
  const cancel1 = branch1!.cancel();
  await flushAsyncEvents();
  const cancel2 = branch2!.cancel();
  await Promise.all([cancel1, cancel2]);
}, "ReadableStream teeing: canceling both branches in sequence with delay");

promise_test(async () => {
  const theError = { name: "boo!" };
  const rs = new ReadableStream({ cancel() { throw theError; } });
  const [branch1, branch2] = rs.tee();
  const cancel1 = branch1!.cancel();
  await flushAsyncEvents();
  const cancel2 = branch2!.cancel();
  await Promise.all([promise_rejects_exactly(theError, cancel1), promise_rejects_exactly(theError, cancel2)]);
}, "ReadableStream teeing: failing to cancel when canceling both branches in sequence with delay");

promise_test(async () => {
  const rs = new RecordingReadable<string>({}, { highWaterMark: 0 });
  rs.stream.tee();
  await flushAsyncEvents();
  assert_array_equals(rs.events, ["pull"], "pull should only be called once");
}, "ReadableStreamTee should not pull more chunks than can fit in the branch queue");

promise_test(async () => {
  const rs = new RecordingReadable<string>({ pull(c) { c.enqueue("a"); } }, { highWaterMark: 0 });
  const [b1, b2] = rs.stream.tee();
  await Promise.all([b1!.getReader().read(), b2!.getReader().read()]);
  assert_array_equals(rs.events, ["pull", "pull"], "pull should be called twice");
}, "ReadableStreamTee should only pull enough to fill the emptiest queue");

promise_test(async () => {
  const rs = new RecordingReadable<string>({}, { highWaterMark: 0 });
  const theError = { name: "boo!" };
  rs.controller!.error(theError);
  const [b1, b2] = rs.stream.tee();
  const reader1 = b1!.getReader();
  const reader2 = b2!.getReader();
  await flushAsyncEvents();
  assert_array_equals(rs.events, [], "pull should not be called");
  await Promise.all([promise_rejects_exactly(theError, reader1.closed), promise_rejects_exactly(theError, reader2.closed)]);
}, "ReadableStreamTee should not pull when original is already errored");

for (const branch of [1, 2]) {
  promise_test(async () => {
    const rs = new RecordingReadable<string>({}, { highWaterMark: 0 });
    const theError = { name: "boo!" };
    const [b1, b2] = rs.stream.tee();
    const reader1 = b1!.getReader();
    const reader2 = b2!.getReader();
    await flushAsyncEvents();
    assert_array_equals(rs.events, ["pull"], "pull should be called once");
    rs.controller!.enqueue("a");
    await (branch === 1 ? reader1 : reader2).read();
    await flushAsyncEvents();
    assert_array_equals(rs.events, ["pull", "pull"], "pull should be called twice");
    rs.controller!.error(theError);
    await Promise.all([promise_rejects_exactly(theError, reader1.closed), promise_rejects_exactly(theError, reader2.closed)]);
    await flushAsyncEvents();
    assert_array_equals(rs.events, ["pull", "pull"], "pull should be called twice");
  }, "ReadableStreamTee stops pulling when original stream errors while branch " + String(branch) + " is reading");
}

promise_test(async () => {
  const rs = new RecordingReadable<string>({}, { highWaterMark: 0 });
  const theError = { name: "boo!" };
  const [b1, b2] = rs.stream.tee();
  const reader1 = b1!.getReader();
  const reader2 = b2!.getReader();
  await flushAsyncEvents();
  assert_array_equals(rs.events, ["pull"], "pull should be called once");
  rs.controller!.enqueue("a");
  await Promise.all([reader1.read(), reader2.read()]);
  await flushAsyncEvents();
  assert_array_equals(rs.events, ["pull", "pull"], "pull should be called twice");
  rs.controller!.error(theError);
  await Promise.all([promise_rejects_exactly(theError, reader1.closed), promise_rejects_exactly(theError, reader2.closed)]);
  await flushAsyncEvents();
  assert_array_equals(rs.events, ["pull", "pull"], "pull should be called twice");
}, "ReadableStreamTee stops pulling when original stream errors while both branches are reading");

promise_test(async () => {
  const rs = new RecordingReadable<string>();
  const [b1, b2] = rs.stream.tee();
  const reader1 = b1!.getReader();
  const reader2 = b2!.getReader();
  const branch1Reads = [reader1.read(), reader1.read()];
  const branch2Reads = [reader2.read(), reader2.read()];
  await flushAsyncEvents();
  rs.controller!.enqueue("a");
  rs.controller!.close();
  assert_read(await branch1Reads[0]!, "a", false, "first chunk from branch1");
  assert_read(await branch2Reads[0]!, "a", false, "first chunk from branch2");
  assert_read(await branch1Reads[1]!, undefined, true, "second read() from branch1");
  assert_read(await branch2Reads[1]!, undefined, true, "second read() from branch2");
}, "ReadableStream teeing: enqueue() and close() while both branches are pulling");
