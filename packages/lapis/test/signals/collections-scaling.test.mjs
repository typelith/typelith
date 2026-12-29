// @lith-internals
// deterministic copy counts of TrackedArray mutations. An append or a set copies O(k) elements, not the whole array
// twice; a replacement or reorder copies O(N) once per pass; no mutation spreads the array into a call (stack limits).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tracked } from '../../dist/signals/tracked.js';
import { effect } from '../../dist/signals/index.js';
import { arrayWork } from '../../dist/signals/collections.js';

const copies = fn => { const before = arrayWork.copied; fn(); return arrayWork.copied - before; };

test('push, pop, set and tail splices copy O(changed + tail) elements, independent of the array length', () => {
  for (const n of [1000, 100000]) {
    const a = tracked.Array(Array.from({ length: n }, (_, i) => i));
    assert.equal(copies(() => a.push(-1)), 1);
    assert.equal(copies(() => a.push(-2, -3)), 2);
    assert.equal(copies(() => a.pop()), 2, 'removed slice + change record');
    assert.equal(copies(() => a.set(5, 7)), 3, 'replace one in place: removed, written, record');
    assert.equal(copies(() => a.set(a.length, 9)), 1);
    assert.equal(copies(() => a.splice(a.length - 3, 2, 'x')), 2 + 1 + 1 + 2);
    assert.equal(copies(() => a.set(5, 7)), 1, 'a no-op set copies only the removed slice');
    assert.equal(a.length, n + 2);
  }
});

test('reorders and replacements copy each element a constant number of times', () => {
  const n = 50000, a = tracked.Array(Array.from({ length: n }, (_, i) => n - i));
  assert.equal(copies(() => a.reverse()), 4 * n, 'copy, swap (2), added');
  assert.equal(copies(() => a.sort((x, y) => y - x)), 4 * n);
  assert.equal(copies(() => a.sort((x, y) => y - x)), n, 'an unchanged sort only copies');
  const next = Array.from({ length: n + 5 }, (_, i) => i);
  assert.ok(copies(() => a.replace(next)) <= 4 * (n + 5));
  assert.deepEqual(a.toArray(), next);
});

test('large arrays mutate without spreading the whole array into a call', () => {
  const n = 600000, big = Array.from({ length: n }, (_, i) => i), a = tracked.Array();
  const seen = [];
  const sub = a.subscribe((self, change) => { if (change) seen.push([change.index, change.removed.length, change.added.length]); });
  let lengths = 0;
  const e = effect(() => { a.length; lengths++; });
  a.replace(big);
  a.splice(10, 3);
  a.reverse();
  a.unshift(-1);
  a.fill(0, 0, 5);
  assert.equal(a.length, n - 2);
  assert.equal(a.at(0), 0); assert.equal(a.at(5), n - 5);
  assert.equal(lengths, 4);
  assert.deepEqual(seen, [[0, 0, n], [10, 3, 0], [0, n - 3, n - 3], [0, 0, 1], [0, n - 2, n - 2]]);
  e.dispose(); sub.unsubscribe();
});
