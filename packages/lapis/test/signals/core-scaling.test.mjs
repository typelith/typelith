// @lith-internals
// deterministic work counts of the signal core. Repeated-read lookups stay O(1) per read however many sources a
// subscriber has (no O(M²) link scan), and the run queue costs O(log R) comparisons per reaction (no O(R²) sorted insertion),
// while the run order stays (owner depth, creation order).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signal, computed, effect, batch, scope, signalWork } from '../../dist/signals/core.js';

const probes = fn => { const before = signalWork.trackProbes; fn(); return signalWork.trackProbes - before; };
const steps = fn => { const before = signalWork.queueSteps; fn(); return signalWork.queueSteps - before; };

test('a subscriber reading M sources twice per run probes O(M) links, not O(M²)', () => {
  const run = m => {
    const sources = Array.from({ length: m }, (_, i) => signal(i));
    let sum = 0;
    const read = () => { sum = 0; for (const s of sources) sum += s.value; for (const s of sources) sum += s.value; };
    const e = effect(read);
    const n = probes(() => { sources[0].value = -1; });
    assert.equal(sum, 2 * (m * (m - 1) / 2 - 1));
    e.dispose();
    return n;
  };
  const small = run(250), large = run(4000);
  // Each read: a tail check, at most 8 list links before the run's index exists, then one index lookup.
  assert.ok(large <= 2 * 4000 * 10, 'probes for 4000 sources: ' + large);
  assert.ok(large <= small * 16 * 1.25, `linear growth: ${small} -> ${large}`);
});

test('interleaved nested computeds do not defeat the repeated-read lookup', () => {
  const m = 2000, sources = Array.from({ length: m }, (_, i) => signal(i));
  const memos = sources.map(s => computed(() => s.value * 2));
  let total = 0;
  const e = effect(() => { total = 0; for (let i = 0; i < m; i++) { total += sources[i].value; total += memos[i].value; total += sources[i].value; } });
  const n = probes(() => batch(() => { for (const s of sources) s.value = s.peek() + 1; }));
  assert.equal(total, 4 * (m * (m + 1) / 2));
  assert.ok(n <= m * 40, 'probes: ' + n);
  e.dispose();
});

test('read/write/read keeps the last revision with an index too (no redundant rerun)', () => {
  const many = Array.from({ length: 20 }, () => signal(0)), s = signal(0);
  let runs = 0;
  const e = effect(() => { runs++; for (const x of many) x.value; if (s.value === 0) { s.value = 1; s.value; } });
  assert.equal(runs, 1);
  many[3].value = 5; assert.equal(runs, 2);
  e.dispose();
});

test('R reactions queued by one write cost O(R log R) comparisons and run in creation order', () => {
  const run = r => {
    const s = signal(0), log = [], root = scope();
    root.run(() => { for (let i = 0; i < r; i++) effect(() => { if (s.value > 0) log.push(i); }); });
    const n = steps(() => { s.value = 1; });
    assert.deepEqual(log, Array.from({ length: r }, (_, i) => i));
    root.dispose();
    return n;
  };
  const small = run(256), large = run(4096);
  assert.ok(large <= 3 * 4096 * 12, 'queue steps for 4096: ' + large);
  assert.ok(large <= small * 16 * (12 / 8) * 1.25, `n log n growth: ${small} -> ${large}`);
});

test('differential: random scope trees run exactly in (depth, creation order) whatever the write order', () => {
  let seed = 0x8b5eed;
  const random = n => { seed = (seed * 1103515245 + 12345) >>> 0; return (seed >>> 8) % n; };
  for (let round = 0; round < 40; round++) {
    const sources = Array.from({ length: 8 }, () => signal(0)), created = [], log = [], root = scope();
    // Effects live in nested scopes of random depth, created in a random interleaving of depths.
    const scopes = [{ scope: root, depth: 0 }];
    for (let k = 0; k < 60; k++) {
      const parent = scopes[random(scopes.length)];
      if (random(3) === 0) { scopes.push({ scope: parent.scope.run(() => scope()), depth: parent.depth + 1 }); continue; }
      const id = created.length, deps = [random(8), random(8)];
      parent.scope.run(() => effect(() => { for (const d of deps) sources[d].value; log.push(id); }));
      created.push({ id, deps, depth: parent.depth + 1 });
    }
    for (let write = 0; write < 12; write++) {
      log.length = 0;
      const touched = Array.from({ length: 1 + random(4) }, () => random(8));
      batch(() => { for (const t of touched) sources[t].value++; });
      const expected = created.filter(c => c.deps.some(d => touched.includes(d)))
        .sort((a, b) => a.depth - b.depth || a.id - b.id).map(c => c.id);
      assert.deepEqual(log, expected, 'round ' + round + ' write ' + write);
    }
    root.dispose();
  }
});
