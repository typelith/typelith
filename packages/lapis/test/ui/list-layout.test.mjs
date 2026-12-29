// @lith-internals
// The incremental list geometry (Fenwick grid, chunked masonry lanes) against a from-scratch oracle, and the
// negative cases its consistency check must catch (stale or reused entries, stale prefix sums and lane placements).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ListLayout } from '../../dist/collections/list-layout.js';

function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const key = x => x.id;

/** The previous linear layout, kept here as the oracle: offsets and extents per entry and header, and the total. */
function oracle(model, options) {
  const out = new Map(); let total = 0, line, lastGroup;
  const heights = new Array(options.lanes ?? 0).fill(0);
  model.entries.forEach((entry, index) => {
    const group = options.group?.(entry.item);
    if (options.headers && (index === 0 || group !== lastGroup)) {
      const header = model.headers.find(h => h.index === index).entry, size = model.measured.get(header) ?? 32;
      if (options.lanes) { const start = Math.max(...heights); heights.fill(start + size); out.set(header, { offset: start, extent: size }); }
      else { line = undefined; out.set(header, { offset: total, extent: size }); total += size; }
    }
    lastGroup = group;
    const source = options.size ?? options.estimateSize, est = typeof source === 'function' ? source(entry.item, index) : source;
    const size = options.size === undefined ? model.measured.get(entry) ?? est : est;
    if (options.lanes) {
      let lane = 0; for (let l = 1; l < heights.length; l++) if (heights[l] < heights[lane]) lane = l;
      out.set(entry, { offset: heights[lane], extent: size, lane }); heights[lane] += size;
    } else {
      if (!line || line.boxes.length === options.columns) { line = { offset: total, size: 0, boxes: [] }; }
      const box = { offset: line.offset, extent: 0 }; line.boxes.push(box); out.set(entry, box);
      if (size > line.size) { total += size - line.size; line.size = size; }
      for (const b of line.boxes) b.extent = line.size;
    }
  });
  return { boxes: out, total: options.lanes ? Math.max(0, ...heights) : total };
}

function check(model, options, viewport, rand) {
  model.verify();
  const want = oracle(model, options);
  assert.ok(Math.abs(model.total - want.total) < 1e-6, `total ${model.total} vs ${want.total}`);
  for (const [entry, box] of want.boxes) {
    const got = model.box(entry);
    assert.ok(Math.abs(got.offset - box.offset) < 1e-6 && got.extent === box.extent, `box ${got.index}: ${got.offset}/${got.extent} vs ${box.offset}/${box.extent}`);
  }
  for (let i = 0; i < 4; i++) {
    const offset = rand() * Math.max(1, want.total), overscan = Math.floor(rand() * 30);
    const low = Math.max(0, offset - overscan), high = offset + viewport + overscan;
    const expected = [...want.boxes].filter(([, b]) => b.offset < high && b.offset + b.extent > low).map(([e]) => e);
    const got = model.window(offset, viewport, overscan).map(b => b.entry);
    assert.deepEqual(new Set(got), new Set(expected), `window at ${offset}`);
    assert.equal(got.length, expected.length);
  }
}

const SPLICE_SEEDS = [101, 202, 303, 404];
for (const shape of [{ columns: 1 }, { columns: 3 }, { columns: 1, lanes: 3 }, { columns: 1, lanes: 1 }]) {
  for (const grouped of [false, true]) for (const seed of [0, ...SPLICE_SEEDS]) {
    // seed 0: mixed measurements, splices and key reuse; the splice seeds: mostly splices (insert, remove, replace).
    const spliceHeavy = seed !== 0;
    test(`incremental geometry matches a full recount: ${JSON.stringify(shape)} grouped=${grouped} seed=${seed}`, () => {
      const rand = rng(17 + seed + shape.columns * 7 + (shape.lanes ?? 0) * 13 + Number(grouped)), model = new ListLayout();
      let next = 0; const make = () => ({ id: next++, kind: Math.floor(rand() * 3) });
      const options = { estimateSize: x => 10 + (x.id % 5) * 3, ...shape, group: grouped ? x => Math.floor(x.id / 37) : undefined, headers: grouped };
      model.splice(0, 0, Array.from({ length: 400 }, make), key); model.layout(options); check(model, options, 90, rand);
      for (let step = 0; step < (spliceHeavy ? 400 : 300); step++) {
        const r = spliceHeavy ? (rand() < 0.2 ? rand() * 0.7 : 0.7 + rand() * 0.3) : rand(), boxes = model.order;
        if (r < 0.7 && boxes.length) {
          const before = model.rebuilds;
          for (let k = 0; k < 1 + Math.floor(rand() * 4); k++) model.measure(boxes[Math.floor(rand() * boxes.length)].entry, 1 + Math.floor(rand() * 60) / 2);
          model.layout(options);
          assert.equal(model.rebuilds, before, 'a measurement must not rebuild the layout');
        } else if (r < 0.85) {
          const at = Math.floor(rand() * (model.entries.length + 1)), removed = Math.min(model.entries.length - at, Math.floor(rand() * 5));
          const kept = model.entries.filter((_, i) => i < at || i >= at + removed), boxes = new Map(kept.map(e => [e, model.boxes.get(e)]));
          model.splice(at, removed, Array.from({ length: Math.floor(rand() * 5) }, make), key); model.layout(options);
          // Surviving rows keep their box objects across the re-layout; removed rows leave the box map.
          for (const [entry, box] of boxes) assert.equal(model.boxes.get(entry), box);
        } else {
          // Reuse keys: the same keys come back as new objects; their old measurements must not survive.
          const at = Math.floor(rand() * model.entries.length), entry = model.entries[at];
          if (!entry) continue;
          model.measure(entry, 77); model.layout(options);
          model.splice(at, 1, [{ ...entry.item }], key); model.layout(options);
          assert.equal(model.entries[at], entry, 'a reused key keeps its entry identity');
          assert.equal(model.measured.has(entry), false, 'a reused key drops the old item measurement');
        }
        check(model, options, 90, rand);
      }
      assert.ok(model.increments > (spliceHeavy ? 10 : 100));
      // Grids (grouped or not) lay out every splice as a local patch: the only rebuild is the first layout.
      if (!shape.lanes) { assert.equal(model.rebuilds, 1, 'splices patch the grid without a rebuild'); assert.ok(model.patches > 50); }
      // The layout reports its callback answers as current only until something changes.
      const answers = model.entries.map((e, i) => options.estimateSize(e.item, i)), keys = grouped ? model.entries.map(e => options.group(e.item)) : undefined;
      const matchesAll = (s, g) => model.inputsReady(g !== undefined) && s.length === model.entries.length && s.every((v, i) => model.inputMatches(i, v, g?.[i]));
      assert.equal(matchesAll(answers, keys), true);
      assert.equal(matchesAll(answers.map((v, i) => i === 3 ? v + 1 : v), keys), false);
      if (grouped) assert.equal(matchesAll(answers, keys.map((k, i) => i === 5 ? -1 : k)), false);
      model.splice(0, 1, [], key); assert.equal(matchesAll(answers.slice(1), keys?.slice(1)), false, 'a pending splice is not current');
      model.layout(options); assert.equal(matchesAll(answers.slice(1), keys?.slice(1)), true);
    });
  }
}

test('lanes replay only from the changed chunk and stop once later lane heights converge', () => {
  const model = new ListLayout(), options = { estimateSize: 10, columns: 1, lanes: 2, headers: false };
  model.splice(0, 0, Array.from({ length: 50000 }, (_, id) => ({ id })), key); model.layout(options);
  const far = model.box(model.entries[49000]).offset;
  assert.equal(model.replayed, 50000);
  model.measure(model.entries[100], 30); model.layout(options);
  model.verify(); assert.equal(model.rebuilds, 1); assert.equal(model.increments, 1);
  assert.equal(model.box(model.entries[49000]).offset, far + 10); // the lanes stay 10 px taller: a replay to the end
  // 100 shrinks 30 -> 20 and 101 grows 10 -> 20 (other lane): the lanes re-balance inside chunk 64..127 and the
  // checkpoint at 128 is unchanged, so the replay stops there instead of placing the 49,872 boxes after it.
  model.measure(model.entries[100], 20); model.measure(model.entries[101], 20); model.layout(options);
  model.verify(); assert.equal(model.replayed, 64); assert.equal(model.rebuilds, 1);
  assert.equal(model.box(model.entries[49000]).offset, far + 10);
});

test('anchors survive measurement in place and fall back to the next, then previous, surviving entry', () => {
  const model = new ListLayout(), options = { size: undefined, estimateSize: 10, columns: 1, headers: false };
  model.splice(0, 0, Array.from({ length: 100 }, (_, id) => ({ id })), key); model.layout(options);
  let anchor = model.anchor(255); // entry 25 at 250, 5 px above the scroll offset
  model.measure(model.entries[3], 40); model.layout(options);
  assert.equal(model.restore(anchor, -1), 255 + 30);
  anchor = model.anchor(285);
  model.splice(25, 3, [], key); model.layout(options); // the anchor and the next two go; entry 28 is next
  assert.equal(model.restore(anchor, -1), 255); // entry 28 was 25 px below the offset and is at 280 now
  const end = model.total - 5;
  anchor = model.anchor(end); // the last entry, 5 px of it above the end
  model.splice(90, model.entries.length - 90, [], key); model.layout(options); // nothing after it survives: entry 89 is used
  assert.equal(model.restore(anchor, -1), end);
  anchor = model.anchor(0);
  model.splice(0, model.entries.length, [], key); model.layout(options);
  assert.equal(model.restore(anchor, -7), -7);
});

test('negative: the consistency check catches stale measurements, reused entries and stale geometry', () => {
  const options = { estimateSize: 10, columns: 1, headers: false };
  const fresh = () => { const m = new ListLayout(); m.splice(0, 0, Array.from({ length: 300 }, (_, id) => ({ id })), key); m.layout(options); m.verify(); return m; };
  let model = fresh();
  // A measurement kept for an entry that already left the list.
  model.measured.set({ item: { id: -1 }, key: -1 }, 20);
  assert.throws(() => model.verify(), /stale measurement/);
  // The same entry object at two positions: two rows would share one identity.
  model = fresh(); model.entries.splice(5, 1, model.entries[4]); model.invalidate(); model.layout(options);
  assert.throws(() => model.verify(), /entry reused at position 5/);
  // A row's size changed behind the Fenwick tree's back.
  model = fresh(); model.order[7].size = 99; model.measured.set(model.order[7].entry, 99);
  const g = model.anchor(0).geometry; g.sizes[7] = 99;
  assert.throws(() => model.verify(), /line 7 size is stale/);
  model = fresh(); model.anchor(0).geometry.tree[4] += 3;
  assert.throws(() => model.verify(), /prefix sum/);
  // Lanes: a start that no longer matches the shortest-lane placement.
  model = new ListLayout(); model.splice(0, 0, Array.from({ length: 300 }, (_, id) => ({ id })), key);
  model.layout({ ...options, lanes: 3 }); model.verify();
  model.anchor(0).geometry.starts[200] += 1;
  assert.throws(() => model.verify(), /lane placement of ordinal 200/);
  // Unapplied changes are refused rather than reported as consistent.
  model = fresh(); model.splice(0, 1, [], key);
  assert.throws(() => model.verify(), /needs a layout/);
  assert.throws(() => model.layout({ ...options, lanes: 2, columns: 2 }), /columns or lanes/);
  assert.throws(() => model.layout({ ...options, lanes: 1.5 }), /lanes must be a positive integer/);
});

test('a late measurement of a removed entry and a rebuild that throws leave the layout sound', () => {
  const model = new ListLayout(); let fail = false;
  const options = { estimateSize: () => { if (fail) throw new Error('size'); return 10; }, columns: 1, headers: false };
  model.splice(0, 0, [{ id: 0 }, { id: 1 }, { id: 2 }], key); model.layout(options);
  const gone = model.entries[1];
  model.splice(1, 1, [], key); model.layout(options);
  model.measure(gone, 30); model.verify();
  fail = true; model.invalidate();
  assert.throws(() => model.layout(options), /size/);
  fail = false;
  model.splice(2, 0, [{ id: 3 }], key); model.layout(options); model.verify();
  assert.equal(model.total, 30);
});
