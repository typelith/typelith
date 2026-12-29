// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveObjectURL } from 'node:buffer';
import { Image, RecycleList, ref, render } from '../../dist/index.js';
import { batch, signal } from '../../dist/signals/index.js';
import { Document } from './dom-fixture.mjs';

function clock() {
  const doc = new Document(), frames = [];
  doc.defaultView.requestAnimationFrame = fn => frames.push(fn);
  const frame = async () => {
    for (const fn of frames.splice(0)) fn(16);
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };
  return { doc, frame };
}

test('one frame is too short, six newest requests run, dropping queued and running users frees the right slots', async t => {
  const { doc, frame } = clock(), started = [], calls = new Map();
  const sources = Array.from({ length: 10 }, (_, id) => signal({
    key: String(id),
    load(signal) {
      started.push(id);
      return new Promise((resolve, reject) => {
        calls.set(id, { signal, resolve });
        signal.addEventListener('abort', () => reject(signal.reason));
      });
    },
  }));
  const app = render(() => sources.map(src => Image({ get src() { return src.value; } })), doc.body);
  t.after(() => app.dispose());
  await frame();
  assert.deepEqual(started, []);
  sources[9].value = undefined;
  await frame();
  assert.deepEqual(started, [8, 7, 6, 5, 4, 3]);
  sources[2].value = undefined;
  sources[8].value = undefined;
  await frame();
  assert.equal(calls.get(8).signal.aborted, true);
  assert.deepEqual(started, [8, 7, 6, 5, 4, 3, 1]);
  calls.get(7).resolve(new Blob(['seven']));
  await frame();
  assert.deepEqual(started, [8, 7, 6, 5, 4, 3, 1, 0]);
});

test('asking for a queued key again promotes it without starting two loads', async t => {
  const { doc, frame } = clock(), order = [];
  const app = render(() => ['x', 'y', 'z', 'x'].map(key => Image({
    src: { key, async load() { order.push(key); return new Blob([key]); } },
  })), doc.body);
  t.after(() => app.dispose());
  await frame(); await frame();
  assert.deepEqual(order, ['x', 'z', 'y']);
});

test('a loader replaces the displayed URL only when ready, clears on failure and releases immediately on undefined', async t => {
  const { doc, frame } = clock(), src = signal(new Blob(['thumb'])), image = ref();
  const app = render(() => Image({ ref: image, get src() { return src.value; } }), doc.body);
  t.after(() => app.dispose());
  const node = image.value, url = () => node.getAttribute('src'), old = url();
  node.dispatchEvent = event => node.fire(event.type, event);
  let finish;
  src.value = { key: 'original', load: () => new Promise(resolve => { finish = resolve; }) };
  await frame(); await frame();
  assert.equal(url(), old);
  assert.equal(await resolveObjectURL(old).text(), 'thumb');
  finish(new Blob(['original']));
  await frame();
  const original = url();
  assert.equal(await resolveObjectURL(original).text(), 'original');
  assert.equal(resolveObjectURL(old), undefined);
  src.value = { key: 'offline', async load() { throw new Error('offline'); } };
  assert.equal(url(), original);
  await frame(); await frame();
  assert.equal(url(), null);
  src.value = 'thumb.png';
  src.value = { key: 'next', async load() { return new Blob(['late']); } };
  assert.equal(url(), 'thumb.png');
  src.value = undefined;
  assert.equal(url(), null);
  await frame(); await frame();
  assert.equal(url(), null);
});

test('a reused RecycleList cell clears the previous src even inside one batch', async t => {
  const { doc, frame } = clock(), list = ref(), image = ref();
  const app = render(() => RecycleList({
    each: [0, 1], size: 4, ref: list,
    children: item => Image({ ref: image, get src() {
      return item.value === 0 ? 'first.png' : { key: 'second', async load() { return new Blob(['second']); } };
    } }),
  }), doc.body);
  t.after(() => app.dispose());
  const node = image.value;
  assert.equal(node.getAttribute('src'), 'first.png');
  batch(() => list.value.scrollToIndex(1));
  assert.equal(image.value, node);
  assert.equal(node.getAttribute('src'), null);
  await frame(); await frame();
  assert.equal(await resolveObjectURL(node.getAttribute('src')).text(), 'second');
});

test('a parked RecycleList row stops its request and ignores a late result after reuse', async t => {
  const { doc, frame } = clock(), list = ref(), calls = [];
  let errors = 0;
  // The fixture viewport is four pixels tall. Distinct types park the old slot.
  const app = render(() => RecycleList({
    each: [0, 1, 2], size: 4, ref: list, itemType: id => id,
    children: item => Image({
      get src() {
        const id = item.value;
        return { key: String(id), load: signal => new Promise(resolve => calls.push({ id, signal, resolve })) };
      },
      onError() { errors++; },
    }),
  }), doc.body);
  t.after(() => app.dispose());
  await frame(); await frame();
  list.value.scrollToIndex(1);
  await frame();
  assert.equal(calls[0].signal.aborted, true);
  list.value.scrollToIndex(0);
  await frame(); await frame();
  assert.deepEqual(calls.map(c => c.id), [0, 0]);
  calls[0].resolve(new Blob(['old']));
  await frame();
  assert.equal(calls[1].signal.aborted, false);
  calls[1].resolve(new Blob(['new']));
  await frame();
  const img = list.value.childNodes[0].childNodes[0].childNodes[0];
  assert.equal(await resolveObjectURL(img.getAttribute('src')).text(), 'new');
  assert.equal(errors, 0);
});

test('two renders share a key in one window and only the last release cancels it', async () => {
  const { doc, frame } = clock(), signals = [];
  const root = () => {
    const parent = doc.createElement('main');
    doc.body.insertBefore(parent, null);
    return render(() => Image({ src: {
      key: 'shared', load(signal) {
        signals.push(signal);
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      },
    } }), parent);
  };
  const a = root(), b = root();
  await frame(); await frame();
  assert.equal(signals.length, 1);
  a.dispose();
  assert.equal(signals[0].aborted, false);
  b.dispose();
  assert.equal(signals[0].aborted, true);
});

test('64 MiB LRU reuses object URLs, revokes on eviction and closes with the window', async () => {
  const { doc, frame } = clock(), src = signal(undefined), img = ref(), calls = [];
  const app = render(() => Image({ ref: img, get src() { return src.value; } }), doc.body);
  const chunk = new Blob([new Uint8Array(1024 * 1024)]);
  const large = new Blob(Array(32).fill(chunk));
  async function show(key) {
    src.value = { key, async load() { calls.push(key); return key === 'c' ? new Blob(['c']) : large; } };
    await frame(); await frame();
    return img.value.getAttribute('src');
  }
  const a = await show('a'), b = await show('b');
  assert.equal(await show('a'), a);
  const c = await show('c');
  assert.deepEqual(calls, ['a', 'b', 'c']);
  assert.equal(resolveObjectURL(a).size, large.size);
  assert.equal(resolveObjectURL(b), undefined);
  assert.notEqual(await show('b'), b);
  assert.deepEqual(calls, ['a', 'b', 'c', 'b']);
  app.dispose();
  assert.equal(resolveObjectURL(c), undefined);
});

test('a failed shared load reports an error per element and a new request retries', async t => {
  const { doc, frame } = clock(), src = signal(undefined), errors = [];
  const cells = [ref(), ref()];
  const app = render(() => cells.map((cell, id) => Image({
    ref: cell, get src() { return src.value; }, onError(event) { errors.push([id, event.type]); },
  })), doc.body);
  t.after(() => app.dispose());
  for (const cell of cells) cell.value.dispatchEvent = event => cell.value.fire(event.type, event);
  let calls = 0;
  const loader = () => ({ key: 'retry', async load() {
    if (++calls === 1) throw new Error('offline');
    return new Blob(['ok']);
  } });
  src.value = loader();
  await frame(); await frame();
  assert.equal(calls, 1);
  assert.deepEqual(errors, [[0, 'error'], [1, 'error']]);
  src.value = loader();
  await frame(); await frame();
  assert.equal(calls, 2);
  const urls = cells.map(cell => cell.value.getAttribute('src'));
  assert.equal(urls[0], urls[1]);
  assert.equal(await resolveObjectURL(urls[0]).text(), 'ok');
});
