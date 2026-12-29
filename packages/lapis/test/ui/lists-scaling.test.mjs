// @lith-internals
// deterministic layout / draw counts of <VirtualList>. A data splice or a container resize is laid out and drawn once
// (its own update; the effect that re-tracks the callbacks re-lays out only when something it reads changed), a scroll draws
// without a layout, and a splice patches the box order in place instead of copying it for the scroll anchor.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VirtualList, RecycleList, Text } from '../../dist/index.js';
import { renderTest } from '../../dist/testing.js';
import { expression } from '../../dist/runtime/runtime.js';
import { ListLayout } from '../../dist/collections/list-layout.js';
import { signal } from '../../dist/signals/index.js';
import { tracked } from '../../dist/signals/tracked.js';

const sizes = { scroll: { width: 200, height: 30 } };
const data = n => Array.from({ length: n }, (_, id) => ({ id }));
const row = item => Text({ children: String(item.id) });
const ids = app => app.findAll(Text).map(n => Number(n.text));
/** Host writes since `from`: `layouts` = content extent writes (one per update), `draws` = row zIndex writes (one per drawn row). */
function counter(app) {
  const first = app.findAll(Text)[0], node = first.element.host.element(first.element.parent), content = node.parent;
  let mark = app.log().length;
  return () => {
    const lines = app.log().slice(mark); mark = app.log().length;
    return {
      layouts: lines.filter(l => l.startsWith('setStyleValue ' + content + ' height ')).length,
      draws: lines.filter(l => l.startsWith('setStyleValue ') && l.split(' ')[2] === 'zIndex').length,
    };
  };
}

test('a tracked splice is laid out and drawn once', () => {
  for (const n of [100, 10000]) {
    const items = tracked.Array(data(n)), list = { value: undefined };
    const app = renderTest(() => VirtualList({ each: items, by: x => x.id, size: 10, ref: list, children: row }), { sizes });
    const count = counter(app);
    items.push({ id: n });
    assert.deepEqual(count(), { layouts: 1, draws: 3 });
    items.splice(1, 1);
    assert.deepEqual(count(), { layouts: 1, draws: 3 });
    assert.deepEqual(ids(app), [0, 2, 3]);
    list.value.scrollToIndex(50);
    assert.deepEqual(count(), { layouts: 0, draws: 3 }, 'a scroll draws without a layout');
    app.dispose();
  }
});

test('a plain array source, a resize and a recycled list update once per change', () => {
  const source = signal(data(50)), list = { value: undefined };
  const app = renderTest(() => VirtualList({ get each() { return source.value; }, by: x => x.id, size: 10, ref: list, children: row }), { sizes });
  const count = counter(app);
  source.value = data(60);
  assert.deepEqual(count(), { layouts: 1, draws: 3 });
  app.setSize(list.value, 200, 50);
  assert.deepEqual(count(), { layouts: 1, draws: 5 });
  app.dispose();
  const items = tracked.Array(data(50));
  const recycled = renderTest(() => RecycleList({ each: items, by: x => x.id, size: 10, children: item => Text({ children: expression(() => String(item.value.id)) }) }), { sizes });
  const again = counter(recycled);
  items.unshift({ id: -1 });
  assert.deepEqual(again(), { layouts: 1, draws: 3 });
  assert.deepEqual(ids(recycled), [-1, 0, 1], 'at the very start an inserted row shows');
  recycled.dispose();
});

test('a changed prop or callback answer still re-lays out, once', () => {
  const overscan = signal(0), unit = signal(10), list = { value: undefined };
  const app = renderTest(() => VirtualList({ each: data(50), by: x => x.id, get overscan() { return overscan.value; }, size: () => unit.value, ref: list, children: row }), { sizes });
  const count = counter(app);
  overscan.value = 10;
  assert.deepEqual(count(), { layouts: 1, draws: 4 });
  assert.deepEqual(ids(app), [0, 1, 2, 3]);
  unit.value = 5;
  assert.equal(count().layouts, 1);
  assert.deepEqual(ids(app), [0, 1, 2, 3, 4, 5, 6, 7]);
  app.dispose();
});

test('a splice patches the box order in place; the anchor is settled before it changes', () => {
  const model = new ListLayout(), options = { estimateSize: 10, columns: 1, headers: false };
  model.splice(0, 0, data(5000), x => x.id); model.layout(options);
  const order = model.order;
  for (let k = 0; k < 50; k++) {
    const anchor = model.anchor(2500);
    model.splice(2400 + k, 1, [], x => x.id); model.splice(0, 0, [{ id: 10000 + k }], x => x.id); model.layout(options);
    assert.equal(model.restore(anchor, -1), 2510, 'the anchor entry stays in view: one row was inserted above it');
  }
  assert.equal(model.order, order, 'no copy of the order per splice');
  assert.equal(model.rebuilds, 1); assert.equal(model.patches, 50);
  model.verify();
});
