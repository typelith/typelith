// @lith-internals
// Control-flow identity and cleanup (Switch in place, Await mounts once, ErrorBoundary sync cleanup, For by item identity).
import test from 'node:test';
import assert from 'node:assert/strict';
import { signal, effect, defer, batch, scope } from '../../dist/signals/index.js';
import { guard } from '../../dist/runtime/callbacks.js';
import { tracked } from '../../dist/signals/tracked.js';
import * as UI from '../../dist/index.js';
import { jsx } from '../../dist/jsx-runtime.js';
import { renderTest } from '../../dist/testing.js';
import { expression } from '../../dist/runtime/runtime.js';
const { Switch, Match, For, Await, Suspense, ErrorBoundary, Text, Input, onMount } = UI;
const tick = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const task = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

test('Switch: a new truthy value of the same Match keeps plain children mounted (node identity and state)', () => {
  const n = signal(1); let builds = 0;
  const Child = () => { builds++; return jsx('text', { children: 'one' }); };
  const t = renderTest(() => Switch({ children: [Match({ get when() { return n.value; }, children: jsx(Child, {}) })] }));
  const first = t.find('text').element;
  n.value = 2; n.value = 3;
  assert.equal(t.find('text').element, first);
  assert.equal(builds, 1);
  n.value = 0; assert.equal(t.findAll('text').length, 0);
  n.value = 4; assert.equal(builds, 2);
  t.dispose();
});

for (const kind of ['Show', 'Match']) for (const keyed of [false, true]) {
  test(kind + ' truthy changes update the narrowed signal, remounting only when keyed=' + keyed, () => {
    const n = signal(1), seen = [], cells = [];
    const props = { keyed, get when() { return n.value; }, children: item => {
      cells.push(item);
      effect(() => seen.push(item.value));
      return Text({ children: expression(() => String(item.value)) });
    } };
    const t = renderTest(() => kind === 'Show' ? UI.Show(props) : Switch({ children: Match(props) }));
    const first = t.find(Text).element;
    n.value = 2;
    assert.deepEqual(seen, [1, 2]);
    assert.equal(t.find(Text).text, '2');
    assert.equal(t.find(Text).element === first, !keyed);
    assert.equal(cells.length, keyed ? 2 : 1);
    n.value = 0;
    assert.equal(cells.at(-1).value, 2);
    assert.equal(t.findAll(Text).length, 0);
    t.dispose();
  });
}

test('Await: children mount once; a refresh updates the value signal in place and keeps the nodes', async () => {
  const a = task(), b = task(), source = signal(a.promise); let builds = 0, value;
  const t = renderTest(() => Await({ get of() { return source.value; }, children: v => { builds++; value = v; return Input({ get value() { return v.value; } }); } }));
  a.resolve('first'); await tick();
  const field = t.find('input').element;
  assert.equal(value.value, 'first');
  source.value = b.promise; b.resolve('second'); await tick();
  assert.equal(builds, 1);
  assert.equal(t.find('input').element, field);
  assert.equal(value.value, 'second');
  t.dispose();
});

test('Await: an error replaces the children; the next value mounts them again', async () => {
  const a = task(), b = task(), c = task(), source = signal(a.promise); let builds = 0;
  const t = renderTest(() => Await({ get of() { return source.value; }, catch: e => Text({ children: 'error ' + String(e) }), children: v => { builds++; return Text({ children: expression(() => v.value) }); } }));
  a.resolve('a'); await tick();
  source.value = b.promise; b.reject('bad'); await tick();
  assert.equal(t.find('text').text, 'error bad');
  source.value = c.promise; c.resolve('c'); await tick();
  assert.equal(t.find('text').text, 'c');
  assert.equal(builds, 2);
  t.dispose();
});

test('Await: a pending prop that is present but undefined still joins the nearest Suspense', async () => {
  const a = task();
  const t = renderTest(() => Suspense({ fallback: Text({ children: 'fallback' }), children: Await({ of: a.promise, pending: undefined, children: v => Text({ children: expression(() => v.value) }) }) }));
  assert.equal(t.find('text').text, 'fallback');
  a.resolve('ready'); await tick();
  assert.equal(t.find('text').text, 'ready');
  t.dispose();
});

// Regression guard (Region.show clears the failed part before it builds the fallback).
test('ErrorBoundary: a synchronous throw cleans up what mounted before it before the fallback is built', () => {
  const s = signal(0); let runs = 0, cleaned = 0, mounted = 0, cleanedAtFallback = -1;
  const Before = () => { effect(() => { s.value; runs++; }); defer(() => cleaned++); onMount(() => mounted++); return Text({ children: 'before' }); };
  const Bad = () => { throw new Error('boom'); };
  const t = renderTest(() => ErrorBoundary({ fallback: e => { cleanedAtFallback = cleaned; return Text({ children: String(e.message) }); }, children: [jsx(Before, {}), jsx(Bad, {})] }));
  assert.equal(cleanedAtFallback, 1);
  assert.equal(mounted, 0);
  assert.deepEqual(t.findAll('text').map(n => n.text), ['boom']);
  const before = runs; s.value = 1;
  assert.equal(runs, before);
  t.dispose();
});

test('For without key: rows are matched by item identity', () => {
  const a = { id: 1 }, b = { id: 2 }, list = signal([a, b]); let builds = 0;
  const t = renderTest(() => For({ get each() { return list.value; }, children: item => { builds++; return Text({ children: String(item.id) }); } }));
  const [na, nb] = t.findAll('text').map(n => n.element);
  list.value = [b, a];
  assert.deepEqual(t.findAll('text').map(n => n.element), [nb, na]);
  list.value = [b, { id: 1 }];
  assert.equal(builds, 3);
  assert.equal(t.findAll('text')[0].element, nb);
  t.dispose();
});

test('Else: the last child of Show / Switch is the otherwise branch (JSX runtime and direct calls); elsewhere it throws', () => {
  const { Show, Else } = UI;
  const on = signal(false), n = signal(0);
  const t = renderTest(() => [
    jsx(Show, { get when() { return on.value; }, children: [jsx('text', { children: 'on' }), jsx(Else, { children: jsx('text', { children: 'off' }) })] }),
    Show({ get when() { return n.value || undefined; }, children: [v => Text({ children: 'n=' + v.value }), Else({ children: Text({ children: 'none' }) })] }),
    Switch({ children: [Match({ get when() { return n.value === 1; }, children: Text({ children: 'one' }) }), Else({ children: Text({ children: 'other' }) })] }),
  ]);
  assert.deepEqual(t.findAll('text').map(x => x.text), ['off', 'none', 'other']);
  on.value = true; n.value = 1;
  assert.deepEqual(t.findAll('text').map(x => x.text), ['on', 'n=1', 'one']);
  t.dispose();
  assert.throws(() => renderTest(() => jsx('view', { children: Else({ children: 'x' }) })), /Else must be the last child of Show or Switch/);
});

test('For streams where before by, compacts indices and updates retained rows in place', () => {
  const data = signal(null), min = signal(2), keys = [], built = [];
  const t = renderTest(() => For({
    get each() { return data.value; },
    where: x => x.id >= min.value,
    by: x => { keys.push(x.id); return x.id; },
    children: (item, index) => {
      built.push(item);
      return Text({ children: expression(() => index.value + ':' + item.value.name) });
    },
  }));
  data.value = [{id: 1, name: 'a'}, {id: 2, name: 'b'}];
  const first = t.find(Text).element;
  assert.deepEqual(keys, [2]);
  min.value = 1;
  assert.deepEqual(t.findAll(Text).map(n => n.text), ['0:a', '1:b']);
  data.value = [{id: 2, name: 'new'}];
  assert.equal(t.find(Text).element, first);
  assert.equal(t.find(Text).text, '0:new');
  assert.equal(built.length, 2);
  for (const empty of [false, undefined, null]) {
    data.value = empty;
    assert.equal(t.findAll(Text).length, 0);
  }
  t.dispose();
});

for (const exitMode of [undefined, 'wait']) test('For: a batch that leaves and re-selects the same tracked list keeps the changes made to it, exitMode=' + exitMode, async () => {
  const xs = tracked.Array(['A']), show = signal(true);
  const t = renderTest(() => For({ get each() { return show.value ? xs : undefined; }, exitMode,
    children: (item, index) => Input({ id: item, get value() { return item + index.value; } }) }));
  const rows = () => t.findAll('input').map(row => row.element.value);
  const first = t.find('input').element;
  first.focus();
  batch(() => { show.value = false; xs.unshift('B'); show.value = true; });
  await t.settle();
  assert.deepEqual(rows(), ['B0', 'A1']);
  assert.equal(t.find('input', { id: 'A' }).element, first);
  assert.equal(t.host.active, first.id);
  xs.push('C'); xs.splice(0, 1);
  await t.settle();
  assert.deepEqual(rows(), ['A0', 'C1']);
  t.dispose();
});

const texts = t => t.findAll(UI.Text).map(n => n.text);

test('a ref that throws does not lose the other commits of the same change', () => {
  const show = signal(false), seen = [];
  const t = renderTest(() => UI.Show({ get when() { return show.value; }, children: () => [
    UI.View({ ref: () => { throw new Error('first ref'); } }), UI.View({ ref: el => { if (el) seen.push('second'); } }),
  ] }));
  assert.throws(() => { show.value = true; }, /first ref/);
  assert.deepEqual(seen, ['second']);
  t.dispose();
});

test('For: a row that throws leaves no half-made rows, and a tracked change reaches the boundary', () => {
  const list = signal([1]), render = n => { if (n === 3) throw new Error('row'); return UI.Text({ children: String(n) }); };
  const t = renderTest(() => UI.For({ get each() { return list.value; }, children: render }));
  assert.throws(() => { list.value = [1, 2, 3]; }, /row/);
  list.value = [1, 2];
  assert.deepEqual(texts(t), ['1', '2']);
  t.dispose();
  const items = tracked.Array([1]);
  const b = renderTest(() => UI.ErrorBoundary({ fallback: e => UI.Text({ children: 'failed ' + e.message }), children: UI.For({ each: items, children: render }) }));
  batch(() => { items.push(3); });
  assert.deepEqual(texts(b), ['failed row']);
  b.dispose();
});

test('onExited is not tracked by the control flow that calls it', () => {
  const list = signal([1, 2]), other = signal(0); let filtered = 0, exited = 0;
  const t = renderTest(() => UI.For({ get each() { return list.value; }, where: () => { filtered++; return true; },
    onExited: () => { exited++; other.value; }, children: n => UI.Text({ children: String(n) }) }));
  list.value = [1];
  const before = filtered;
  other.value = 1;
  assert.deepEqual([exited, filtered], [1, before]);
  t.dispose();
});

test('an app callback that throws stops nothing else: onError or the caller of the step takes it, never an ErrorBoundary', t0 => {
  const log = [], caught = [];
  const bad = name => () => { log.push(name); throw new Error(name); };
  const tree = () => ErrorBoundary({ fallback: () => Text({ children: 'fallback' }), children: expression(() =>
    jsx('view', { onClick: () => log.push('outer'), children: jsx('view', { id: 'box', onClick: bad('inner') }) })) });
  // A step-driven host throws to the caller once the other listeners have run; the next click is like the first.
  const t = renderTest(tree);
  for (let i = 0; i < 2; i++) assert.throws(() => t.find('view', { id: 'box' }).click(), /inner/);
  assert.deepEqual(log, ['inner', 'outer', 'inner', 'outer']);
  assert.equal(t.findAll('text').length, 0);
  t.dispose();
  log.length = 0;
  // A listener added inside a scope that has an onError is that scope's.
  const scoped = renderTest(() => {
    const own = scope({ onError: e => caught.push(e.message) });
    return jsx('view', { onClick: () => log.push('outer'), children: jsx('view', { id: 'box', ref: el => el && own.run(() => el.addEventListener('click', bad('inner'))) }) });
  });
  scoped.find('view', { id: 'box' }).click();
  assert.deepEqual([log, caught], [['inner', 'outer'], ['inner']]);
  scoped.dispose();
  // With no step to throw to, it is printed: once, then at the 10th time with the count.
  const report = t0.mock.method(console, 'error', () => {}), error = new Error('frame');
  for (let i = 0; i < 12; i++) guard(() => { throw error; });
  assert.equal(report.mock.callCount(), 2);
  assert.match(report.mock.calls[1].arguments[1], /10 times/);
  // The same message at another place is another failure.
  guard(() => { throw new Error('frame'); });
  assert.equal(report.mock.callCount(), 3);
});

test('For: TrackedArray mutation and reactive re-subscription in the same batch keep every item without remounting unchanged NaN rows', () => {
  const rows = tracked.Array([1]), pulse = signal(0);
  const t = renderTest(() => UI.For({
    get each() { void pulse.value; return rows; },
    children: item => UI.Text({ children: String(item) }),
  }));
  assert.deepEqual(texts(t), ['1']);
  batch(() => {
    rows.push(2);
    pulse.value++;
  });
  assert.deepEqual(texts(t), ['1', '2']);
  t.dispose();

  const nanRows = tracked.Array([NaN]);
  let mounts = 0;
  const t2 = renderTest(() => UI.For({
    get each() { void pulse.value; return nanRows; },
    children: item => { mounts++; return UI.Text({ children: String(item) }); },
  }));
  assert.equal(mounts, 1);
  pulse.value++;
  assert.equal(mounts, 1, 're-subscribing to an unmutated TrackedArray skips full reconciliation');
  t2.dispose();
});
