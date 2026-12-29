import assert from "node:assert/strict";
import { test } from "node:test";
import { RingQueue } from "../src/streams/queue.ts";

test("a full wrapped queue grows in request order and releases drained slots", () => {
  const queue = new RingQueue();
  const capacity = queue.slots.length;
  const requests = Array.from({ length: capacity * 4 }, (_, i) => ({ i }));
  for (const request of requests.slice(0, capacity)) queue.enqueue(request);
  for (let i = 0; i < 3; i++) {
    assert.equal(queue.peek(), requests[i]);
    assert.equal(queue.dequeue(), requests[i]);
    assert.equal(queue.slots[i], undefined);
  }
  for (const request of requests.slice(capacity)) queue.enqueue(request);
  assert.equal(queue.slots.length, capacity * 4);
  for (let i = 3; i < requests.length; i++) {
    assert.equal(queue.length, requests.length - i);
    assert.equal(queue.dequeue(), requests[i]);
  }
  assert.equal(queue.slots.length, capacity);
  assert.equal(queue.length, 0);
  assert.equal(queue.peek(), undefined);
  assert.equal(queue.dequeue(), undefined);
});

test("undefined is a value and an empty queue can be reused", () => {
  const queue = new RingQueue();
  for (let i = 0; i < 16; i++) {
    queue.enqueue(undefined);
    queue.enqueue(i);
    assert.equal(queue.dequeue(), undefined);
    assert.equal(queue.length, 1);
    assert.equal(queue.peek(), i);
    assert.equal(queue.dequeue(), i);
    assert.equal(queue.length, 0);
  }
});
