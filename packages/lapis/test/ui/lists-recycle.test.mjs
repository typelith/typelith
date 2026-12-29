// @lith-internals
// Recycled rows under key reuse, removal + re-insertion of a key, item type changes and scrolling, checked
// against the data after every step (a stale row, a wrong index or a row out of data order fails), and masonry lanes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VirtualList, RecycleList, Text } from '../../dist/index.js';
import { ref } from '../../dist/index.js';
import { renderTest } from '../../dist/testing.js';
import { Fragment } from '../../dist/jsx-runtime.js';
import { tracked } from '../../dist/signals/tracked.js';
import { signal, batch } from '../../dist/signals/index.js';

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const sizes = { scroll: { width: 200, height: 30 } };

test('recycled rows never show stale data across key reuse, re-insertion, type changes and scrolling', () => {
  for (const seed of [1, 2, 3, 4]) {
    const rand = rng(seed), list = ref();
    let next = 0;
    const make = () => ({ id: next++, kind: Math.floor(rand() * 3), rev: 0 });
    const items = tracked.Array(Array.from({ length: 60 }, make)), parked = [];
    let made = 0;
    const app = renderTest(() => RecycleList({ each: items, by: x => x.id, itemType: x => x.kind, size: 10, ref: list, children: (x, i) => {
      made++;
      return Text({ get id() { return 'i' + x.value.id; }, children: Fragment({ get children() { return x.value.id + ':' + x.value.rev + '@' + i.value; } }) });
    } }), { sizes });
    for (let step = 0; step < 400; step++) {
      const r = rand(), n = items.length, at = Math.floor(rand() * Math.max(1, n));
      if (r < 0.2) items.splice(at, 0, make());
      else if (r < 0.35 && n > 5) parked.push(...items.splice(at, 1));
      else if (r < 0.5 && parked.length) items.splice(at, 0, { ...parked.shift(), rev: 100 + step }); // a removed key comes back
      else if (r < 0.75 && n) { const old = items.toArray()[at]; items.splice(at, 1, { ...old, rev: old.rev + 1, kind: rand() < 0.3 ? (old.kind + 1) % 3 : old.kind }); } // same key, new object
      else if (r < 0.85) { const all = items.toArray(); const a = Math.floor(rand() * all.length), b = Math.floor(rand() * all.length); [all[a], all[b]] = [all[b], all[a]]; items.replace(all); }
      else list.value.scrollToIndex(Math.floor(rand() * items.length));
      const data = items.toArray(), top = list.value.scrollTop;
      assert.ok(top >= 0 && top <= Math.max(0, data.length * 10 - 30), `scroll ${top} in range`);
      const expected = [];
      for (let i = Math.floor(top / 10); i < data.length && i * 10 < top + 30; i++) expected.push(data[i].id + ':' + data[i].rev + '@' + i);
      assert.deepEqual(app.findAll(Text).map(t => t.text), expected, `seed ${seed} step ${step}`);
    }
    assert.ok(made < 60, `rows are recycled (${made} created)`); // three item types, three-row window
    app.dispose();
  }
});

test('lanes place each item in the shortest lane and window the masonry', () => {
  const list = ref();
  const app = renderTest(() => VirtualList({ each: Array.from({ length: 40 }, (_, id) => ({ id })), by: x => x.id, lanes: 2,
    estimateSize: x => x.id % 2 ? 20 : 10, ref: list, children: x => Text({ children: String(x.id) }) }), { sizes });
  const style = text => { const t = app.find(Text, { text }); return t.element.host.nodes[t.element.parent].styles; };
  // 0 [0,10) l0 · 1 [0,20) l1 · 2 [10,20) l0 · 3 [20,40) l0 · 4 [20,30) l1 · 5 [30,50) l1 · 6 [40,50) l0 · 7 [50,70) l0 · 8 [50,60) l1
  assert.deepEqual(app.findAll(Text).map(t => Number(t.text)), [0, 1, 2, 3, 4]);
  list.value.scrollToIndex(5); assert.equal(list.value.scrollTop, 30);
  assert.deepEqual(app.findAll(Text).map(t => Number(t.text)), [3, 5, 6, 7, 8]);
  assert.equal(style('5').left, '50%'); assert.equal(style('5').top, 30); assert.equal(style('6').left, '0%'); assert.equal(style('6').width, '50%');
  app.dispose();
  assert.throws(() => renderTest(() => VirtualList({ each: [1], lanes: 2, columns: 2, size: 10, children: x => Text({ children: String(x) }) }), { sizes }), /columns or lanes/);
});

// A splice is laid out once by the splice itself; the revision effect then only re-lays out when a size or group callback
// answers differently. This differential test drives splices (with key reuse), measurements, and callback answers that
// change in the same batch as a splice, and checks every offset against a recount of the sizes the rows must have.
for (const seed of [11, 12, 13, 14, 21, 22, 23, 24]) test(`estimated rows match a recount across splices, measurements and same-batch callback changes (seed ${seed})`, () => {
  const rand = rng(seed), list = ref(), scale = signal(1), measured = new Map();
  let next = 0;
  const make = () => ({ id: next++ });
  const items = tracked.Array(Array.from({ length: 80 }, make));
  const estimate = x => (10 + (x.id % 4) * 5) * scale.value;
  const app = renderTest(() => VirtualList({ each: items, by: x => x.id, estimateSize: estimate, ref: list,
    children: x => Text({ id: 'i' + x.id, children: String(x.id) }) }), { sizes });
  const spliceHeavy = seed > 20;
  const size = x => measured.get(x) ?? estimate(x);
  for (let step = 0; step < 400; step++) {
    const r = spliceHeavy ? 0.3 + rand() * 0.7 : rand(), data = items.toArray(), at = Math.floor(rand() * (data.length + 1));
    if (r < 0.3) {
      const texts = app.findAll(Text);
      if (texts.length) {
        const t = texts[Math.floor(rand() * texts.length)], item = data.find(x => String(x.id) === t.text), h = 5 + Math.floor(rand() * 30);
        app.setSize(t.element.host.element(t.element.parent), 200, h); if (h > 0) measured.set(item, h);
      }
    } else if (r < 0.55) { const added = Array.from({ length: 1 + Math.floor(rand() * 3) }, make); items.splice(at, 0, ...added); }
    else if (r < 0.75 && data.length > 4) { for (const x of items.splice(Math.min(at, data.length - 1), 1 + Math.floor(rand() * 2))) measured.delete(x); }
    else if (r < 0.88 && data.length) { const i = Math.min(at, data.length - 1), old = data[i]; measured.delete(old); items.splice(i, 1, { id: old.id }); } // same key, new object
    else { // a callback answer changes in the same batch as a splice
      batch(() => { items.splice(at, 0, make()); scale.value = scale.value === 1 ? 2 : 1; });
    }
    const now = items.toArray(), viewport = 30;
    let total = 0; for (const x of now) total += size(x);
    for (let probe = 0; probe < 2 && now.length; probe++) {
      const k = Math.floor(rand() * now.length);
      let at = 0; for (let i = 0; i < k; i++) at += size(now[i]);
      list.value.scrollToIndex(k);
      assert.equal(list.value.scrollTop, Math.max(0, Math.min(at, total - viewport)), `seed ${seed} step ${step} index ${k}`);
    }
  }
  app.dispose();
});

test('renderTest({ log: false }) records no host operations; the default log is unchanged', () => {
  const quiet = renderTest(() => VirtualList({ each: [1, 2, 3], size: 10, children: x => Text({ children: String(x) }) }), { sizes, log: false });
  assert.deepEqual(quiet.log(), []); assert.deepEqual(quiet.findAll(Text).map(t => t.text), ['1', '2', '3']); quiet.dispose();
  const loud = renderTest(() => VirtualList({ each: [1, 2, 3], size: 10, children: x => Text({ children: String(x) }) }), { sizes });
  assert.ok(loud.log().some(line => line.startsWith('createElement '))); loud.dispose();
});
