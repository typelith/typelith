// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { VirtualList, RecycleList, Text, View, ref, exit, Show } from '../../dist/index.js';
import { Button } from '../../../lapis-primitives/dist/components/index.js';
import { renderTest } from '../../dist/testing.js';
import { Fragment, jsx } from '../../dist/jsx-runtime.js';
import { signal, defer, batch, Scope } from '../../dist/signals/index.js';
import { expression } from '../../dist/runtime/runtime.js';
import { tracked } from '../../dist/signals/tracked.js';
const sizes = { scroll: { width: 200, height: 30 } };
const data = (n = 20) => Array.from({ length: n }, (_, id) => ({ id, kind: id % 2 }));
const ids = app => app.findAll(Text).map(n => Number(n.text));
const row = (item, index) => Text({ id: 'i' + item.id, children: String(item.id) });
const recycled = (item, index) => Text({ get id() { return 'i' + item.value.id; }, children: Fragment({ get children() { return String(item.value.id); } }) });
const wrapper = node => node.element.host.element(node.element.parent);
const latch = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };

test('fixed list windows, overscan, all alignments, refs and missing indices/keys', () => {
  const list = ref(), source = data(), seen = [];
  const app = renderTest(() => VirtualList({ each: source, by: x => x.id, size: 10, overscan: 5, ref: list, children: (x, i) => { seen.push(i); return row(x); } }), { sizes });
  assert.deepEqual(ids(app), [0, 1, 2, 3]);
  list.value.scrollToIndex(8); assert.equal(list.value.scrollTop, 80); assert.deepEqual(ids(app), [7, 8, 9, 10, 11]);
  list.value.scrollToKey(10, { align: 'center' }); assert.equal(list.value.scrollTop, 90);
  list.value.scrollToIndex(10, { align: 'end' }); assert.equal(list.value.scrollTop, 80);
  list.value.scrollToIndex(9, { align: 'nearest' }); assert.equal(list.value.scrollTop, 80);
  list.value.scrollToIndex(3, { align: 'nearest' }); assert.equal(list.value.scrollTop, 30);
  list.value.scrollToIndex(10, { align: 'nearest' }); assert.equal(list.value.scrollTop, 80);
  for (const i of [-1, 0.5, 100]) list.value.scrollToIndex(i);
  list.value.scrollToKey('missing'); assert.equal(list.value.scrollTop, 80);
  const old = list.value; app.dispose(); assert.equal(list.value, undefined); old.scrollToIndex(1);
});

test('tracked records and keyed plain arrays retain rows, indices and visual anchors', async () => {
  for (const useTracked of [false, true]) {
    const values = data(), source = useTracked ? tracked.Array(values) : signal(values), list = ref(); let snapshots = 0;
    if (useTracked) { const original = source.toArray.bind(source); source.toArray = () => { snapshots++; return original(); }; }
    const indices = new Map();
    const app = renderTest(() => VirtualList({ get each() { return useTracked ? source : source.value; }, by: x => x.id, size: 10, ref: list, children: (x, i) => { indices.set(x.id, i); return row(x); } }), { sizes });
    list.value.scrollToIndex(8); const visible = app.find(Text, { text: '8' }).element;
    const set = next => useTracked ? source.replace(next) : source.value = next;
    if (useTracked) source.unshift({ id: 99 }); else set([{ id: 99 }, ...values]);
    assert.equal(list.value.scrollTop, 90); assert.equal(app.find(Text, { text: '8' }).element, visible); assert.equal(indices.get(8).value, 9);
    if (useTracked) source.splice(0, 3); else set(source.value.slice(3));
    assert.equal(list.value.scrollTop, 60); assert.deepEqual(ids(app), [8, 9, 10]);
    const next = useTracked ? [...source] : source.value.slice(); [next[6], next[7]] = [next[7], next[6]]; set(next);
    assert.equal(list.value.scrollTop, 70); assert.equal(app.find(Text, { text: '8' }).element, visible);
    if (useTracked) assert.equal(snapshots, 1);
    await app[Symbol.asyncDispose]();
  }
});

test('VirtualList only data removal animates; scrolling cleans synchronously and resets refs', async () => {
  const items = tracked.Array(data()), list = ref(), gate = latch(), cleaned = [], exits = [], refs = new Map();
  const app = renderTest(() => VirtualList({ each: items, by: x => x.id, size: 10, ref: list, children: x => {
    defer(() => cleaned.push(x.id)); const r = ref(); refs.set(x.id, r);
    return Text({ ref: r, children: String(x.id), use: exit(() => { exits.push(x.id); return gate.promise; }) });
  } }), { sizes });
  const old = app.find(Text, { text: '0' }).element;
  list.value.scrollToIndex(4); assert.ok(cleaned.includes(0)); assert.equal(old.parent, null); assert.equal(refs.get(0).value, undefined); assert.deepEqual(exits, []);
  const removed = app.find(Text, { text: '4' }).element; items.splice(4, 1);
  assert.deepEqual(exits, [4]); assert.equal(cleaned.includes(4), false); assert.notEqual(removed.parent, null); assert.equal(refs.get(4).value, removed);
  gate.resolve(); await app.settle(); assert.deepEqual(cleaned.filter(id => id === 4), [4]); assert.equal(removed.parent, null); assert.equal(refs.get(4).value, undefined);
  await app[Symbol.asyncDispose]();
});

test('focused descendants stay alive offscreen, and retire when deleted', async () => {
  for (const Component of [VirtualList, RecycleList]) {
    const items = tracked.Array(data()), list = ref(), ended = [], gate = latch();
    const app = renderTest(() => Component({ each: items, size: 10, ref: list, by: x => x.id, children: raw => {
      const x = Component === VirtualList ? raw : raw.value;
      return View({ children: Button({ id: String(x.id), use: exit(() => { ended.push(x.id); return gate.promise; }) }) });
    } }), { sizes });
    const focused = app.find('button', { id: '1' }); focused.focus(); list.value.scrollToIndex(12);
    assert.equal(app.find('button', { id: '1' }).element, focused.element);
    items.splice(1, 1);
    assert.equal(app.findAll('button', { id: '1' }).length, 0);
    assert.deepEqual(ended, Component === VirtualList ? [1] : []); gate.resolve(); await app.settle(); await app[Symbol.asyncDispose]();
  }
});

test('a tree that goes with the focus in a row drawn later goes without an error', async () => {
  for (const Component of [VirtualList, RecycleList]) {
    const items = tracked.Array(data(1));
    const app = renderTest(() => View({ children: Component({ each: items, size: 10, by: x => x.id, children: raw => Button({ id: String((Component === VirtualList ? raw : raw.value).id) }) }) }), { sizes });
    // Such a row goes before the list itself has ended, and the focus with it.
    items.push({ id: 1, kind: 1 });
    app.find('button', { id: '1' }).focus();
    await app[Symbol.asyncDispose]();
  }
});

test('recycle pools are separated by itemType and update readonly item/index signals without remounting', async () => {
  const list = ref(), items = tracked.Array(data()), made = [], exits = [];
  const app = renderTest(() => RecycleList({ each: items, by: x => x.id, size: 10, ref: list, itemType: x => x.kind, children: (x, i) => {
    const kind = x.value.kind; made.push(kind);
    return Text({ get id() { return String(x.value.id); }, children: Fragment({ get children() { return `${x.value.id}:${i.value}:${kind}`; } }), use: exit(() => { exits.push(kind); }) });
  } }), { sizes });
  const initial = app.findAll(Text).map(n => n.element); list.value.scrollToIndex(4);
  assert.equal(made.length, 3); assert.deepEqual(app.findAll(Text).map(n => n.text), ['4:4:0', '5:5:1', '6:6:0']);
  assert.ok(app.findAll(Text).every(n => initial.includes(n.element)));
  list.value.scrollToIndex(5); assert.equal(made.length, 4);
  items.splice(5, 1); assert.deepEqual(exits, []);
  await app[Symbol.asyncDispose](); assert.deepEqual(exits, []);
});

test('chat starts at end, follows appended content only at bottom, preserves prepends and measurements', () => {
  const items = tracked.Array(data(10)), list = ref();
  const app = renderTest(() => VirtualList({ each: items, estimateSize: x => 10, anchor: 'end', ref: list, children: row }), { sizes });
  assert.equal(list.value.scrollTop, 70); items.push({ id: 10 }); assert.equal(list.value.scrollTop, 80);
  list.value.scrollToIndex(3); items.push({ id: 11 }); assert.equal(list.value.scrollTop, 30);
  items.unshift({ id: -1 }); assert.equal(list.value.scrollTop, 40); assert.deepEqual(ids(app), [3, 4, 5]);
  const first = wrapper(app.find(Text, { text: '3' })); app.setSize(first, 200, 25);
  assert.equal(list.value.scrollTop, 40); assert.deepEqual(ids(app), [3, 4]);
  list.value.scrollToIndex(items.length - 1, { align: 'end' }); const before = list.value.scrollTop;
  app.setSize(wrapper(app.find(Text, { text: '11' })), 200, 20); assert.equal(list.value.scrollTop, before + 10);
  app.dispose();
});

test('horizontal sizing, measured correction above anchor, grid row maxima and responsive columns', () => {
  const list = ref(), count = signal(2), orientation = signal(false), source = data(30);
  const app = renderTest(() => VirtualList({ each: source, estimateSize: x => x.id % 2 ? 20 : 10, ref: list, get horizontal() { return orientation.value; }, columns: width => width >= 200 ? count.value : 1, children: row }), { sizes });
  assert.deepEqual(ids(app), [0, 1, 2, 3]); list.value.scrollToIndex(8); assert.equal(list.value.scrollTop, 80);
  app.setSize(wrapper(app.find(Text, { text: '8' })), 100, 50); assert.deepEqual(ids(app), [8, 9]);
  count.value = 3; assert.equal(list.value.scrollTop, 40); assert.deepEqual(ids(app), [6, 7, 8]);
  app.setSize(list.value, 100, 30); assert.equal(list.value.scrollTop, 90); // leading row anchor is item 6 after the grid change
  orientation.value = true; assert.equal(list.value.scrollLeft, 90); assert.equal(list.value.scrollTop, 0);
  list.value.scrollToIndex(20, { align: 'end' }); assert.ok(list.value.scrollLeft > 0);
  app.dispose();
});

test('group headers, measured header sizes and sticky push-off share geometry with grids', () => {
  const list = ref(), items = data(12), sticky = signal(true);
  const app = renderTest(() => VirtualList({ each: items, size: 10, columns: 2, group: x => Math.floor(x.id / 4), header: key => Button({ id: 'h' + key, children: 'g' + key }), get stickyHeaders() { return sticky.value; }, ref: list, children: row }), { sizes });
  assert.deepEqual(ids(app), []); assert.equal(app.find('button').text, 'g0');
  app.setSize(wrapper(app.find('button')), 200, 12); assert.deepEqual(ids(app), [0, 1, 2, 3]);
  // The host pins the header (position: sticky) inside a hit-transparent section spanning its group (header + 2 rows).
  const section = node => { const inner = wrapper(node); return inner.host.element(inner.parent); };
  const pinned = (id, top, extent) => {
    const header = app.find('button', { id }), inner = wrapper(header), box = section(header);
    assert.deepEqual([inner.styles.position, inner.styles.top, box.styles.top, box.styles.height, box.styles.zIndex, box.hitThrough], ['sticky', 0, top, extent, 1, true]);
  };
  list.value.scrollToIndex(2); assert.equal(list.value.scrollTop, 22); pinned('h0', 0, 32);
  list.value.scrollToIndex(4); assert.equal(app.findAll('button', { id: 'h0' }).length, 0); pinned('h1', 32, 52); // h1 is not measured yet: 32px estimate + 2 rows
  sticky.value = false; assert.equal(app.findAll('button', { id: 'h1' }).length, 0);
  list.value.scrollToIndex(2); const plain = section(app.find('button', { id: 'h1' }));
  assert.deepEqual([wrapper(app.find('button', { id: 'h1' })).styles.position, plain.styles.top, plain.styles.height, plain.hitThrough], [undefined, 32, undefined, false]);
  app.dispose();
});

test('edge callbacks rearm on leaving threshold and permit synchronous append', () => {
  const items = tracked.Array(data(8)), list = ref(); let starts = 0, ends = 0;
  const app = renderTest(() => VirtualList({ each: items, size: 10, endThreshold: 5, ref: list, onStartReached: () => starts++, onEndReached: () => { ends++; if (ends === 1) items.push({ id: 8 }); }, children: row }), { sizes });
  assert.equal(starts, 1); list.value.scrollToIndex(7); assert.equal(ends, 1); assert.deepEqual(ids(app), [5, 6, 7]);
  list.value.scrollToIndex(8); assert.equal(ends, 2); list.value.scrollToIndex(8); assert.equal(ends, 2);
  list.value.scrollToIndex(0); assert.equal(starts, 2); app.dispose();
});

test('source replacement unsubscribes; keyed replacement rebuilds VirtualList but rebinds RecycleList', async () => {
  for (const Component of [VirtualList, RecycleList]) {
    const first = tracked.Array(data(5)), second = tracked.Array(data(8)), source = signal(first), list = ref();
    const app = renderTest(() => Component({ get each() { return source.value; }, by: x => x.id, size: x => 10, ref: list, children: Component === VirtualList ? row : recycled }), { sizes });
    const old = app.find(Text, { text: '0' }).element;
    source.value = second; await app.settle();
    assert.equal(app.find(Text, { text: '0' }).element === old, Component === RecycleList);
    first.clear(); assert.deepEqual(ids(app), [0, 1, 2]); second.clear(); assert.deepEqual(ids(app), []);
    app.dispose();
  }
});

test('invalid sizing and layout options report errors and clean up', () => {
  for (const props of [{}, { size: 1, estimateSize: 2 }, { size: 0 }, { size: NaN }, { size: -1 }, { size: 1, columns: 0 }, { size: 1, columns: 1.5 }, { size: 1, overscan: -1 }, { size: 1, endThreshold: Infinity }]) {
    assert.throws(() => renderTest(() => VirtualList({ each: [1], ...props, children: String }), { sizes }));
  }
});

// Independent brute-force rows and anchor selection; no geometry module is imported.
for (const Component of [VirtualList, RecycleList]) for (const useTracked of [false, true]) test(`${Component.name} seeded insert/remove/move/scroll differential (${useTracked ? 'records' : 'keys'})`, async () => {
  let seed = 0xb174, nextId = 40, items = data(40), offset = 0;
  const random = n => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % n; };
  const source = useTracked ? tracked.Array(items) : signal(items), list = ref(), col = 3, view = 57, over = 9;
  const extent = item => 8 + item.id % 7;
  const geometry = values => { let total = 0; const boxes = []; for (let i = 0; i < values.length; i += col) { const group = values.slice(i, i + col), height = Math.max(...group.map(extent)); for (const item of group) boxes.push({ item, top: total, end: total + height, own: extent(item) }); total += height; } return { boxes, total }; };
  const app = renderTest(() => Component({ get each() { return useTracked ? source : source.value; }, by: x => x.id, size: extent, columns: col, overscan: over, ref: list, children: Component === VirtualList ? row : recycled }), { sizes: { scroll: { width: 300, height: view } } });
  for (let step = 0; step < 500; step++) {
    const old = geometry(items), operation = random(4), index = random(items.length + 1);
    if (operation === 3) {
      offset = Math.min(Math.max(0, old.total - view), random(old.total + 30)); list.value.scrollTo({ top: offset });
    } else {
      const first = old.boxes.findIndex(box => box.end > offset);
      const anchors = first < 0 ? old.boxes.slice().reverse() : [...old.boxes.slice(first), ...old.boxes.slice(0, first).reverse()];
      items = items.slice();
      if (operation === 0) { const added = { id: nextId++, kind: random(2) }; items.splice(index, 0, added); if (useTracked) source.splice(index, 0, added); }
      else if (operation === 1) { items.splice(index, 1); if (useTracked) source.splice(index, 1); }
      else { const removed = items.splice(Math.min(index, items.length - 1), 1); items.splice(random(items.length + 1), 0, ...removed); if (useTracked) source.replace(items); }
      if (!useTracked) source.value = items;
      const next = geometry(items); const anchor = anchors.find(box => items.includes(box.item));
      if (anchor) offset += next.boxes.find(box => box.item === anchor.item).top - anchor.top;
      offset = Math.max(0, Math.min(offset, Math.max(0, next.total - view)));
    }
    const now = geometry(items), expected = now.boxes.filter(box => box.end > Math.max(0, offset - over) && box.top < offset + view + over).map(box => box.item.id);
    assert.equal(list.value.scrollTop, offset, `offset step ${step}`);
    assert.deepEqual(ids(app), expected, `window step ${step}`);
  }
  await app[Symbol.asyncDispose]();
});

test('measurement above the visible anchor preserves pixel position; fixed/estimated and axis changes reobserve', () => {
  const list = ref(), fixed = signal(false), horizontal = signal(false);
  const app = renderTest(() => VirtualList({ each: data(30), get size() { return fixed.value ? 10 : undefined; }, get estimateSize() { return fixed.value ? undefined : 10; }, get horizontal() { return horizontal.value; }, overscan: 20, ref: list, children: row }), { sizes: { scroll: { width: 30, height: 30 } } });
  list.value.scrollTo({ top: 85 }); const above = wrapper(app.find(Text, { text: '7' }));
  app.setSize(above, 20, 25); assert.equal(list.value.scrollTop, 100); assert.equal(wrapper(app.find(Text, { text: '8' })).styles.top - list.value.scrollTop, -5);
  fixed.value = true; assert.equal(list.value.scrollTop, 85);
  app.setSize(above, 20, 30); assert.equal(list.value.scrollTop, 85);
  fixed.value = false; app.flushResize(); assert.equal(list.value.scrollTop, 105);
  horizontal.value = true; app.flushResize(); assert.equal(list.value.scrollTop, 0); assert.equal(list.value.scrollLeft, 95);
  app.dispose();
});

test('focused row identity survives moves and keyed replacement until blur; list ref resets after physical exit', async () => {
  const items = signal(data(8)), list = ref(), open = signal(true), gate = latch();
  const app = renderTest(() => Show({ get when() { return open.value; }, children: () => VirtualList({ get each() { return items.value; }, by: x => x.id, size: 10, ref: list, children: x => Button({ id: String(x.id), use: exit(() => gate.promise) }) }) }), { sizes });
  const focused = app.find('button', { id: '1' }); focused.focus(); const rowNode = wrapper(focused); const before = app.log().length;
  items.value = [items.value[1], items.value[0], ...items.value.slice(2)];
  assert.equal(app.find('button', { id: '1' }).element, focused.element);
  assert.ok(!app.log().slice(before).some(line => line.startsWith('insert ') && line.split(' ')[2] === String(rowNode.id)));
  list.value.scrollToIndex(0);
  items.value = items.value.map(x => x.id === 1 ? { ...x } : x); assert.equal(app.find('button', { id: '1' }).element, focused.element);
  focused.blur(); assert.notEqual(app.find('button', { id: '1' }).element, focused.element);
  const old = list.value; open.value = false; assert.equal(list.value, old); old.scrollToIndex(1);
  gate.resolve(); await app.settle(); assert.equal(list.value, undefined); app.dispose();
});

test('empty lists, duplicates/NaN keys, adjacent equal groups, reentrant boundary changes and source batches', async () => {
  const list = ref(), items = tracked.Array([]), grouping = signal(false); let ends = 0;
  const app = renderTest(() => VirtualList({ each: items, by: x => NaN, size: 10, ref: list, get group() { return grouping.value ? x => x.kind : undefined; }, header: key => Button({ children: String(key) }), stickyHeaders: true, onEndReached: () => ends++, children: row }), { sizes });
  assert.equal(ends, 1); list.value.scrollToIndex(0);
  batch(() => { items.push(...data(4)); items.unshift({ id: 9, kind: 0 }); items.splice(2, 1); });
  assert.deepEqual(ids(app), [9, 0, 2]); assert.equal(list.value.scrollTop, 0); list.value.scrollToKey(NaN); assert.equal(list.value.scrollTop, 0); assert.deepEqual(ids(app), [9, 0, 2]);
  grouping.value = true; assert.equal(app.find('button').text, '0');
  items.clear(); assert.deepEqual(ids(app), []); await app.settle(); assert.equal(app.findAll('button').length, 0); app.dispose();
});

test('large source avoids variadic argument limits and only mounts the window', () => {
  const source = data(140000), list = ref(); let made = 0;
  const app = renderTest(() => VirtualList({ each: source, size: 10, ref: list, children: x => { made++; return row(x); } }), { sizes });
  assert.equal(made, 3); list.value.scrollToIndex(139999, { align: 'end' }); assert.deepEqual(ids(app), [139997, 139998, 139999]); assert.equal(made, 6); app.dispose();
});

test('list initialization is cancelled when an earlier attachment disposes its scope before mount commit', async () => {
  const list = ref(); let owner;
  const app = renderTest(() => [View({ use: () => { owner.dispose(); } }), jsx(() => {
    owner = Scope.current(); return VirtualList({ each: data(), size: 10, ref: list, children: row });
  }, {})], { sizes });
  assert.equal(list.value, undefined); assert.equal(app.findAll(Text).length, 0); await app.settle(); app.dispose();
});

test('boundary callback can redirect scroll during reconciliation without recursive mounting', () => {
  const list = ref(); let redirects = 0;
  const app = renderTest(() => VirtualList({ each: data(), size: 10, ref: list, onEndReached: () => { redirects++; list.value?.scrollToIndex(0); }, children: row }), { sizes });
  list.value.scrollToIndex(19); assert.equal(redirects, 1); assert.equal(list.value.scrollTop, 0); assert.deepEqual(ids(app), [0, 1, 2]); app.dispose();
});

test('same-key recycled data remeasures unchanged physical size and itemType changes select another pool', () => {
  const items = signal(data(10)), list = ref(); let created = 0;
  const app = renderTest(() => RecycleList({ get each() { return items.value; }, by: x => x.id, itemType: x => x.kind, estimateSize: 10, ref: list, children: x => { created++; return recycled(x); } }), { sizes });
  const node = app.find(Text, { text: '0' }).element, box = wrapper(app.find(Text, { text: '0' }));
  app.setSize(box, 200, 40); assert.deepEqual(ids(app), [0]);
  items.value = items.value.map(x => x.id === 0 ? { ...x } : x); app.flushResize();
  assert.equal(app.find(Text, { text: '0' }).element, node); assert.deepEqual(ids(app), [0]);
  node.focus(); items.value = items.value.map(x => x.id === 0 ? { ...x, kind: 2 } : x);
  assert.equal(app.find(Text, { text: '0' }).element, node); const count = created;
  node.blur(); assert.notEqual(app.find(Text, { text: '0' }).element, node); assert.equal(created, count + 1); app.dispose();
});

test('VirtualList removal reports async cleanup failure after physical removal', async () => {
  const items = tracked.Array(data(5));
  const app = renderTest(() => VirtualList({ each: items, size: 10, children: x => Text({ children: String(x.id), use: x.id === 0 ? exit(() => Promise.reject(Error('list exit'))) : undefined }) }), { sizes });
  const removed = app.find(Text, { text: '0' }).element; items.shift();
  await assert.rejects(app.settle(), /list exit/); assert.equal(removed.parent, null);
  await assert.rejects(app[Symbol.asyncDispose](), /list exit/); // Parent asyncDispose also collects the child's rejected cleanup.
});

test('responsive columns re-track signals when resizing selects another callback branch', () => {
  const small = signal(1), large = signal(2), list = ref();
  const app = renderTest(() => VirtualList({ each: data(20), size: 10, columns: width => width < 300 ? small.value : large.value, ref: list, children: row }), { sizes });
  assert.equal(ids(app).length, 3); app.setSize(list.value, 400, 30); assert.equal(ids(app).length, 6);
  large.value = 3; assert.equal(ids(app).length, 9); small.value = 2; assert.equal(ids(app).length, 9);
  app.setSize(list.value, 200, 30); assert.equal(ids(app).length, 6); small.value = 1; assert.equal(ids(app).length, 3); app.dispose();
});

test('TrackedArray.reconcile and reconcileBy keep VirtualList rows mounted across FFI snapshot updates', () => {
  const items = tracked.Array([{ id: 1, label: 'p1' }, { id: 2, label: 'p2' }, { id: 3, label: 'p3' }]);
  let mounts = 0;
  const app = renderTest(() => VirtualList({
    each: items, by: x => x.id, size: 10,
    children: x => { mounts++; return Text({ children: x.label }); },
  }), { sizes });
  const initialNodes = app.findAll(Text).map(n => n.element);
  assert.equal(mounts, 3);
  // Fresh FFI snapshot with identical contents: 0 remounts!
  items.reconcile([{ id: 1, label: 'p1' }, { id: 2, label: 'p2' }, { id: 3, label: 'p3' }], x => x.id);
  assert.equal(mounts, 3);
  assert.deepEqual(app.findAll(Text).map(n => n.element), initialNodes);
  // Fresh FFI snapshot changing only row 2: rows 1 and 3 keep exact DOM identity!
  items.reconcile([{ id: 1, label: 'p1' }, { id: 2, label: 'p2-edited' }, { id: 3, label: 'p3' }], x => x.id);
  assert.equal(mounts, 4);
  assert.equal(app.findAll(Text)[0].element, initialNodes[0]);
  assert.equal(app.findAll(Text)[2].element, initialNodes[2]);
  assert.equal(app.findAll(Text)[1].text, 'p2-edited');
  app.dispose();

  // reconcileBy with reactive item signals: updating row 2 triggers 0 row remounts!
  const models = tracked.Array();
  let modelMounts = 0;
  const mk = d => ({ id: d.id, label: signal(d.label) });
  models.reconcileBy([{ id: 1, label: 'm1' }, { id: 2, label: 'm2' }, { id: 3, label: 'm3' }], {
    key: m => m.id, sourceKey: d => d.id, create: mk, update: (m, d) => { m.label.value = d.label; },
  });
  const app2 = renderTest(() => VirtualList({
    each: models, by: m => m.id, size: 10,
    children: m => { modelMounts++; return Text({ children: Fragment({ get children() { return m.label.value; } }) }); },
  }), { sizes });
  const nodes2 = app2.findAll(Text).map(n => n.element);
  assert.equal(modelMounts, 3);
  models.reconcileBy([{ id: 1, label: 'm1' }, { id: 2, label: 'm2-live' }, { id: 3, label: 'm3' }], {
    key: m => m.id, sourceKey: d => d.id, create: mk, update: (m, d) => { m.label.value = d.label; },
  });
  assert.equal(modelMounts, 3);
  assert.deepEqual(app2.findAll(Text).map(n => n.element), nodes2);
  assert.equal(app2.findAll(Text)[1].text, 'm2-live');
  app2.dispose();
});

for (const List of [VirtualList, RecycleList]) test(List.name + ' mounts empty only when the data is empty', () => {
  const items = tracked.Array([]);
  const app = renderTest(() => List({ each: items, size: 20, empty: Text({ children: 'empty' }), children: () => Text({ children: 'row' }) }), { sizes });
  assert.equal(app.find(Text).text, 'empty');
  items.push(1);
  assert.deepEqual(app.findAll(Text).map(n => n.text), ['row']);
  items.clear();
  assert.equal(app.find(Text).text, 'empty');
  app.dispose();
});

test('150 pushes in one batch leave the list laying out', () => {
  const items = tracked.Array([]);
  const list = ref(), app = renderTest(() => VirtualList({ each: items, by: x => x.id, size: 10, ref: list, children: row }), { sizes });
  batch(() => { for (let id = 0; id < 150; id++) items.push({ id }); });
  assert.deepEqual(ids(app), [0, 1, 2]);
  app.setSize(list.value, 200, 50);
  assert.deepEqual(ids(app), [0, 1, 2, 3, 4]);
  app.dispose();
});

test('a list at its very start shows the rows inserted there', () => {
  const items = tracked.Array(data(10)), list = ref();
  const app = renderTest(() => VirtualList({ each: items, by: x => x.id, size: 10, ref: list, children: row }), { sizes });
  items.unshift({ id: 100 });
  assert.equal(list.value.scrollTop, 0);
  assert.deepEqual(ids(app), [100, 0, 1]);
  app.dispose();
});

test('the empty view stays mounted while the list stays empty', () => {
  const items = tracked.Array([]), list = ref();
  const app = renderTest(() => VirtualList({ each: items, size: 10, ref: list, empty: Text({ id: 'none', children: 'none' }), children: row }), { sizes });
  const shown = app.find(Text, { id: 'none' }).element;
  app.setSize(list.value, 200, 50);
  assert.equal(app.find(Text, { id: 'none' }).element, shown);
  app.dispose();
});

test('a NaN item is one item: its row is neither rebuilt nor reported stale', () => {
  for (const List of [VirtualList, RecycleList]) {
    const list = ref();
    const app = renderTest(() => List({ each: [1, NaN, 3], size: 10, ref: list, children: () => Text({ children: 'x' }) }), { sizes });
    const before = app.findAll(Text).map(n => n.element);
    app.setSize(list.value, 200, 60);
    assert.deepEqual(app.findAll(Text).map(n => n.element), before);
    app.dispose();
  }
});

test('a change that throws does not drop the ones after it, nor leave a half-made row', () => {
  let fail = true;
  const items = tracked.Array(data(2)), list = ref();
  const app = renderTest(() => VirtualList({ each: items, size: 10, ref: list,
    by: x => { if (x.id === 99 && fail) { fail = false; throw new Error('key'); } return x.id; }, children: row }), { sizes });
  app.setSize(list.value, 200, 60);
  assert.throws(() => items.push({ id: 99 }), /key/);
  items.push({ id: 100 });
  assert.deepEqual(ids(app), [0, 1, 99, 100]);
  app.dispose();
  const other = tracked.Array(data(2));
  const b = renderTest(() => VirtualList({ each: other, size: 10, children: x => { if (x.id === 7) throw new Error('row'); return row(x); } }), { sizes });
  const body = wrapper(b.find(Text, { text: '0' })).parent, rows = b.host.children(body).length;
  assert.throws(() => other.push({ id: 7 }), /row/);
  assert.equal(b.host.children(body).length, rows);
  b.dispose();
});

test('a removed row gives up the focus: keyboard focus goes to the row in its place, the one before, or the list', () => {
  for (const Component of [VirtualList, RecycleList]) {
    const items = tracked.Array(data(4)), list = ref(), focused = [];
    const app = renderTest(() => Component({ each: items, size: 10, by: x => x.id, ref: list, children: raw => {
      const x = () => Component === VirtualList ? raw : raw.value;
      return Button({ children: expression(() => String(x().id)), onFocus: () => focused.push(x().id) });
    } }), { sizes });
    list.value.addEventListener('focus', () => focused.push('list'));
    const row = id => app.findAll('button').find(b => b.text === String(id));
    row(1).element.focus();
    items.splice(1, 1);
    assert.equal(row(1), undefined);
    assert.deepEqual(focused, [1, 2]);
    row(3).element.focus();
    items.splice(2, 1);
    assert.deepEqual(focused, [1, 2, 3, 2]);
    items.splice(0, 2);
    assert.equal(focused.at(-1), 'list');
    // Focus a pointer put there is only dropped.
    items.push({ id: 7 }, { id: 8 }); focused.length = 0;
    row(7).element.focus({ focusVisible: false });
    items.splice(0, 1);
    assert.deepEqual(focused, [7]);
    app.dispose();
  }
});

test('VirtualList re-keys entries and updates scrollToKey when by or a signal inside by changes', () => {
  const mode = signal(false), prefix = signal('k:');
  const items = Array.from({ length: 10 }, (_, i) => ({ id: i, code: 'C' + i }));
  const list = ref();
  const app = renderTest(() => VirtualList({
    each: items,
    get by() { return mode.value ? (x => prefix.value + x.code) : (x => x.id); },
    size: 10,
    ref: list,
    children: row,
  }), { sizes });
  list.value.scrollToKey(5);
  assert.equal(list.value.scrollTop, 50);
  mode.value = true;
  list.value.scrollToKey('k:C8');
  assert.equal(list.value.scrollTop, 70);
  prefix.value = 'p:';
  list.value.scrollToKey('p:C2');
  assert.equal(list.value.scrollTop, 20);
  app.dispose();
});
