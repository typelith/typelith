import test from 'node:test';
import assert from 'node:assert/strict';
import { View, Show, Input, Scroll, For, VirtualList } from '../../dist/index.js';
import { renderTest } from '../../dist/testing.js';
import { jsx } from '../../dist/jsx-runtime.js';
import { signalAt } from '../../dist/signals/core.js';
import { installRefresh } from '../../dist/runtime/runtime.js';
import { LocalState } from '../../dist/signals/refresh.js';

// Match the dev prelude. Explicit app.refresh() deliberately resets local state.
const hotReload = installRefresh(previous => new LocalState(previous));

test('keyed siblings keep cells across insertion and reorder, duplicates reset', async () => {
  let keys = ['a', 'b'], cells = [], initial = 1, type = 'number', reset = false;
  function Row() {
    cells.push(signalAt('count', type)(initial, {reset}));
    return View({});
  }
  const app = renderTest(() => {
    cells = [];
    return keys.map(key => jsx(Row, {key}, key, 'pkg:row#Row', true));
  });
  const [a, b] = cells;
  a.value = 4;
  b.value = 9;
  keys = ['other', 'b', 'a'];
  initial = 2;
  hotReload();
  await Promise.resolve();
  assert.equal(cells[1], b);
  assert.equal(cells[2], a);
  assert.deepEqual(cells.map(c => c.value), [2, 9, 4]);
  keys = ['a', 'a'];
  hotReload();
  await Promise.resolve();
  assert.deepEqual(cells.map(c => c.value), [2, 2]);
  assert.notEqual(cells[0], cells[1]);
  keys = ['b'];
  hotReload();
  await Promise.resolve();
  assert.notEqual(cells[0], b);
  type = 'string';
  initial = 'new';
  hotReload();
  await Promise.resolve();
  assert.equal(cells[0].value, 'new');
  cells[0].value = 'edited';
  reset = true;
  hotReload();
  await Promise.resolve();
  assert.equal(cells[0].value, 'new');
  app.dispose();
});

test('ambiguous unkeyed components cannot inherit another instance', async () => {
  let state;
  function Page() { state = signalAt('page', 'number')(0); return View({}); }
  const app = renderTest(() => jsx(Page, {}, undefined, 'pkg:page#Page', true));
  state.value = 3;
  hotReload();
  await Promise.resolve();
  assert.equal(state.value, 0);
  app.dispose();
});

test('retain tab, dialog, expansion and selection, let the app validate deleted data', async () => {
  let context, rows = ['a', 'b'];
  const app = renderTest(() => {
    context = signalAt('context', 'context-v1')({tab: 0, dialog: false, expanded: [], selected: 'a'});
    const state = context.value;
    if (!rows.includes(state.selected)) state.selected = rows[0];
    return View({});
  });
  context.value = {tab: 1, dialog: true, expanded: ['a'], selected: 'b'};
  hotReload();
  await Promise.resolve();
  assert.deepEqual(context.value, {tab: 1, dialog: true, expanded: ['a'], selected: 'b'});
  rows = ['a'];
  hotReload();
  await Promise.resolve();
  assert.equal(context.value.selected, 'a');
  app.dispose();
});

test('explicit refresh resets state even after a successful hot reload', async () => {
  let state;
  const app = renderTest(() => {
    state = signalAt('count', 'number')(0);
    return View({});
  });
  state.value = 7;
  hotReload();
  await Promise.resolve();
  assert.equal(state.value, 7);
  app.refresh();
  await Promise.resolve();
  assert.equal(state.value, 0);
  app.dispose();
});

test('restore after layout, clamp scroll and reject stale or duplicate controls', async () => {
  let id = 'draft', duplicate = false, layout;
  const app = renderTest(() => Scroll({id: 'list', children: [
    Input({id}), duplicate && Input({id}),
  ]}));
  const host = app.window.root.host;
  host.afterLayout = fn => { layout = fn; };
  host.scrollMax = () => 42;
  const field = app.find(Input).element;
  field.value = 'unfinished';
  field.setSelectionRange(2, 6, 'backward');
  field.focus();
  app.find(Scroll).scroll(80);
  app.refresh();
  await Promise.resolve();
  const next = app.find(Input).element;
  assert.equal(next.value, '');
  layout();
  assert.equal(app.find(Scroll).element.scrollTop, 42);
  assert.equal(host.focused(), next.id);
  assert.deepEqual([next.value, next.selectionStart, next.selectionEnd, next.selectionDirection], ['unfinished', 2, 6, 'backward']);
  duplicate = true;
  app.refresh();
  await Promise.resolve();
  layout();
  assert.deepEqual(app.findAll(Input).map(n => n.element.value), ['', '']);
  duplicate = false;
  id = 'different';
  app.refresh();
  await Promise.resolve();
  layout();
  assert.equal(app.find(Input).element.value, '');
  app.dispose();
});

test('interrupted IME never replays a marked edit', async () => {
  let events = 0;
  const app = renderTest(() => Input({id: 'field', onInput: () => events++}));
  const host = app.window.root.host, field = app.find(Input).element;
  field.focus();
  field.value = 'text';
  field.setSelectionRange(4, 4);
  host.compose(field.id, 'pin');
  assert.equal(field.value, 'textpin');
  app.refresh();
  await Promise.resolve();
  assert.equal(app.find(Input).element.value, 'text');
  assert.equal(events, 1);
  app.dispose();
});

for (const List of [For, VirtualList]) {
  test(List.name + ' scopes repeated component declarations by stable row key on refresh', async () => {
    const cells = new Map();
    let rows = [{id: 1}, {id: '1'}];
    function Row({id}) {
      cells.set(id, signalAt('draft', 'string')(''));
      return View({});
    }
    const app = renderTest(() => jsx(List, {
      each: rows, size: 20, by: row => row.id,
      children: row => jsx(Row, List === For ? row.value : row, undefined, 'pkg:item#Row', false)
    }, undefined, 'pkg:table#List', false), {sizes: {scroll: {width: 200, height: 100}}});
    try {
      cells.get(1).value = '渡口';
      cells.get('1').value = '城南';
      cells.clear();
      rows = [{id: '1'}, {id: 1}];
      hotReload();
      await Promise.resolve();
      assert.equal(cells.get(1).value, '渡口');
      assert.equal(cells.get('1').value, '城南');
    } finally { app.dispose(); }
  });
}

test('one declaration taken twice keeps two states, in order', () => {
  const first = new LocalState(); first.take('p', 'n', 't', false, () => 1); first.take('p', 'n', 't', false, () => 2);
  const next = new LocalState(first);
  assert.deepEqual([next.take('p', 'n', 't', false, () => 0), next.take('p', 'n', 't', false, () => 0)], [1, 2]);
});

test('LocalState.release removes unmounted slots while preserving mounted slots across hotReload', async () => {
  const tree = new LocalState();
  tree.claim('row');
  tree.take('row', 'value', 'number', false, () => 42);
  tree.release('row');
  assert.equal(tree.slots.size, 0);
  const next = new LocalState(tree);
  assert.equal(next.take('row', 'value', 'number', false, () => 0), 0);

  const show = { value: true };
  let cell, kept;
  function Temp() { cell = signalAt('v', 'number')(0); return View({}); }
  function Kept() { kept = signalAt('k', 'number')(1); return View({}); }
  let renderFn = () => [
    show.value ? jsx(Temp, {}, undefined, 'pkg:temp#Temp', false) : null,
    jsx(Kept, {}, undefined, 'pkg:kept#Kept', false),
  ];
  const app = renderTest(() => renderFn());
  cell.value = 99;
  kept.value = 77;
  show.value = false;
  app.refresh();
  await Promise.resolve();
  // Now mount both again and run a preserving hotReload after unmounting Temp via Show:
  const visible = signalAt('vis', 'boolean')(true);
  const app2 = renderTest(() => [
    Show({ get when() { return visible.value; }, children: () => jsx(Temp, {}, undefined, 'pkg:temp2#Temp', false) }),
    jsx(Kept, {}, undefined, 'pkg:kept2#Kept', false),
  ]);
  cell.value = 55;
  kept.value = 88;
  visible.value = false;
  visible.value = true;
  assert.equal(cell.value, 0, 'unmounted component starts fresh on normal remount');
  hotReload();
  await Promise.resolve();
  assert.equal(kept.value, 88, 'mounted component keeps its slot across hotReload');
  app.dispose();
  app2.dispose();
});
