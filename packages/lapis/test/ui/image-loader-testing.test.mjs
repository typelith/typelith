// @lith-internals
// An ImageLoader under renderTest: the testing host runs it through the shared queue and decodes nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Image, For, RecycleList, VirtualList, ref } from '../../dist/index.js';
import { signal } from '../../dist/signals/index.js';
import { renderTest } from '../../dist/testing.js';

const sizes = { scroll: { width: 200, height: 30 } };
const srcs = app => app.findAll('image').map(image => image.element.attributes.get('src'));
// Lets the queue's ticks run without waiting, as settle() does, for a load to end.
const ticks = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
/** A loader that ends when the test says so. */
function manual(key) {
  const calls = [];
  return { calls, key, load: signal => new Promise((resolve, reject) => calls.push({ signal, resolve, reject })) };
}

test('one load per key, src and onLoad for each image, and for a later one from the cache', async t => {
  let calls = 0, loads = 0;
  const loader = { key: 'a', async load() { calls++; return new Blob(['a']); } };
  const late = signal(undefined);
  const app = renderTest(() => [
    Image({ src: loader, onLoad() { loads++; } }),
    Image({ src: loader, onLoad() { loads++; } }),
    Image({ get src() { return late.value; }, onLoad() { loads++; } }),
  ]);
  t.after(() => app.dispose());
  await app.settle();
  assert.equal(calls, 1);
  assert.equal(loads, 2);
  assert.deepEqual(srcs(app), ['blob:lapis/load/a', 'blob:lapis/load/a', undefined]);
  late.value = loader;
  await app.settle();
  assert.equal(calls, 1);
  assert.equal(loads, 3);
  assert.equal(srcs(app)[2], 'blob:lapis/load/a');
});

test('a string and a Blob set src at once and fire no event', async t => {
  const blob = new Blob(['b']);
  let events = 0;
  const app = renderTest(() => ['x.png', blob, blob].map(src => Image({ src, onLoad() { events++; }, onError() { events++; } })));
  t.after(() => app.dispose());
  assert.deepEqual(srcs(app), ['x.png', 'blob:lapis/1', 'blob:lapis/1']);
  await app.settle();
  assert.equal(events, 0);
});

test('a failed load fires onError once, has no src and is no uncaught error', async () => {
  let errors = 0;
  const app = renderTest(() => Image({ src: { key: 'x', async load() { throw new Error('offline'); } }, onError() { errors++; } }));
  await app.settle();
  assert.equal(errors, 1);
  assert.deepEqual(srcs(app), [undefined]);
  await app[Symbol.asyncDispose]();
});

test('a replaced or removed source aborts its load, ignores a late result and lets settle() end', async t => {
  const replaced = manual('replaced'), removed = manual('removed');
  const src = signal(replaced), list = signal([1]);
  let events = 0;
  const app = renderTest(() => [
    Image({ get src() { return src.value; }, onLoad() { events++; }, onError() { events++; } }),
    For({ get each() { return list.value; }, children: () => Image({ src: removed, onLoad() { events++; } }) }),
  ]);
  t.after(() => app.dispose());
  await ticks();
  assert.equal(replaced.calls.length, 1);
  assert.equal(removed.calls.length, 1);
  const settled = app.settle();
  src.value = 'thumb.png';
  list.value = [];
  assert.equal(replaced.calls[0].signal.aborted, true);
  assert.equal(removed.calls[0].signal.aborted, true);
  await settled; // Neither load has ended.
  replaced.calls[0].resolve(new Blob(['late']));
  await ticks();
  await app.settle();
  assert.deepEqual(srcs(app), ['thumb.png']);
  assert.equal(events, 0);
});

test('another key keeps the shown src until the new one is ready', async t => {
  const next = manual('next');
  const src = signal({ key: 'first', async load() { return new Blob(['first']); } });
  const app = renderTest(() => Image({ get src() { return src.value; } }));
  t.after(() => app.dispose());
  await app.settle();
  src.value = next;
  await ticks();
  assert.equal(next.calls.length, 1);
  assert.deepEqual(srcs(app), ['blob:lapis/load/first']);
  next.calls[0].resolve(new Blob(['next']));
  await app.settle();
  assert.deepEqual(srcs(app), ['blob:lapis/load/next']);
  src.value = undefined;
  assert.deepEqual(srcs(app), [undefined]);
});

test("with motion 'clock' a load waits for advance()", async t => {
  let calls = 0;
  const app = renderTest(() => Image({ src: { key: 'c', async load() { calls++; return new Blob(['c']); } } }), { motion: 'clock' });
  t.after(() => app.dispose());
  await ticks();
  assert.equal(calls, 0);
  app.advance(16);
  app.advance(16);
  assert.equal(calls, 1);
  await app.settle();
  assert.deepEqual(srcs(app), ['blob:lapis/load/c']);
});

for (const [name, List, idOf] of [['RecycleList', RecycleList, item => item.value], ['VirtualList', VirtualList, item => item]]) {
  test(`${name} rows scrolled away before their load started never call load`, async t => {
    const list = ref(), calls = [];
    const app = renderTest(() => List({
      each: Array.from({ length: 100 }, (_, id) => id), size: 10, ref: list,
      children: item => Image({ get src() {
        const id = idOf(item);
        return { key: String(id), async load() { calls.push(id); return new Blob(['row']); } };
      } }),
    }), { sizes });
    t.after(() => app.dispose());
    list.value.scrollToIndex(50);
    await app.settle();
    assert.ok(calls.length > 0);
    assert.deepEqual(calls.filter(id => id < 40), []);
  });
}

test('disposing the application aborts what runs', async () => {
  const running = manual('running');
  const app = renderTest(() => Image({ src: running }));
  await ticks();
  assert.equal(running.calls.length, 1);
  await app[Symbol.asyncDispose]();
  assert.equal(running.calls[0].signal.aborted, true);
});

test('a picture behind a modal layer still tells how its load ended', async t => {
  const seen = [];
  const app = renderTest(() => [
    Image({ src: { key: 'good', async load() { return new Blob(['good']); } }, onLoad() { seen.push('load'); } }),
    Image({ src: { key: 'bad', async load() { throw new Error('offline'); } }, onError() { seen.push('error'); } }),
  ]);
  t.after(() => app.dispose());
  app.host.setContentInert(true);
  await app.settle();
  assert.deepEqual(seen.sort(), ['error', 'load']);
});
