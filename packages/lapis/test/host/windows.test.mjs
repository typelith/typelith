// Two windows of one process: node, value and observer numbers are the same in both, and mean something in one only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadNative } from './load-native.mjs';
import { LapisCompositor, hotReloadCallback } from './native-double.mjs';

const log = [];
/** Whether somebody reads the accessibility tree. */
let read = true;
const record = name => function (...args) { log.push([this, name, ...args]); return name === 'a11yWanted' ? Number(read) : name === 'setPathData' || name === 'setClipPath' ? -1 : name === 'valueGet' ? NaN : 0; };
Object.setPrototypeOf(LapisCompositor.prototype, new Proxy({}, { get: (_, name) => typeof name === 'string' ? record(name) : undefined }));
/** What a window's compositor was asked, by name; the log is emptied. */
const taken = (session, ...names) => log.splice(0).filter(([host, name]) => host === session.compositor && names.includes(name)).map(([, ...call]) => call);

const { NativeWindowSession, getNativeHost, withSurface } = await loadNative();
const { bindWindowDriver, createSurfaceWindow, finishWindow, windowClosing } = await import('../../dist/window/owner.js');
const { NativeHost } = await import('../../dist/host/native/adapter.js');
const { scope } = await import('../../dist/signals/index.js');
const { motionValue } = await import('../../dist/motion.js');
const { motionState } = await import('../../dist/host/native/values-native.js');
const { setPathAttribute, forgetPath } = await import('../../dist/host/native/path-native.js');
const { a11yFrame } = await import('../../dist/host/native/native-a11y.js');
const { ResizeObserver, deliverResizeObservations } = await import('../../dist/host/window/resize.js');
const I = await import('../../dist/host/input/input.js');

const windows = () => {
  const list = [new NativeWindowSession(), new NativeWindowSession()];
  return [...list, () => { for (const session of list) if (!session.disposed) session.dispose(); }];
};

test('closing aborts once before the host stops, in the window that finished', () => {
  const [a, b, close] = windows();
  try {
    const order = [];
    a.compositor.stop = () => order.push('stop');
    bindWindowDriver(a.window, { close: () => a.dispose() });
    bindWindowDriver(b.window, { close: () => b.dispose() });
    const first = withSurface(a, () => windowClosing());
    const other = withSurface(b, () => windowClosing());
    assert.ok(first instanceof AbortSignal);
    assert.equal(first.aborted, false);
    first.addEventListener('abort', () => order.push('abort'));
    a.window.close();
    finishWindow(a.window);
    assert.deepEqual(order, ['abort', 'stop']);
    assert.equal(windowClosing(a.window), first);
    assert.equal(first.aborted, true);
    assert.equal(other.aborted, false);
    b.window.close();
    assert.equal(other.aborted, true);
  } finally { close(); }
});

test('closing first read after finish is already aborted', () => {
  const window = createSurfaceWindow();
  finishWindow(window);
  assert.equal(windowClosing(window)?.aborted, true);
});

test('a value works in the window it was made in, and says so in another', async () => {
  const [a, b, close] = windows();
  const [x, y] = [a, b].map((session, i) => withSurface(session, () => motionValue(i + 1)));
  assert.equal(withSurface(a, () => x.vid), withSurface(b, () => y.vid));
  await withSurface(a, async () => { await Promise.resolve(); assert.equal(motionState().values.size, 1); });
  log.length = 0;
  for (const use of [() => x.get(), () => x.set(5), () => x.velocity, () => x.vid, () => x.stop(), () => x.subscribe(() => {}), () => x.dispose(), () => x.animateTo(3)])
    assert.throws(() => withSurface(b, use), /only in the window it was made in/);
  assert.deepEqual(log, []);
  assert.equal(b.motion.values.size, 1);
  withSurface(a, () => x.set(5));
  assert.deepEqual(taken(a, 'valueSet').map(call => call[2]), [5]);
  const sub = withSurface(a, () => x.subscribe(() => {}));
  for (const use of [() => x.subscribe(() => {}), () => sub.unsubscribe()])
    assert.throws(() => withSurface(b, use), /only in the window it was made in/);
  withSurface(a, () => sub.unsubscribe());
  assert.deepEqual(taken(a, 'valueSubscribe').map(call => call[2]), [true, false]);
  // a window that closes ends what runs in it, in it only
  const ends = [];
  void withSurface(a, () => x.animateTo(9)).then(done => ends.push(['a', done]));
  void withSurface(b, () => y.animateTo(9)).then(done => ends.push(['b', done]));
  a.dispose(); await new Promise(resolve => setTimeout(resolve, 1));
  assert.deepEqual(ends, [['a', false]]);
  assert.equal(b.motion.values.size, 1);
  assert.equal(x.get(), 5);
  log.length = 0;
  withSurface(b, () => y.dispose());
  assert.equal(taken(b, 'valueRelease').length, 1);
  assert.equal(b.motion.values.size, 0);
  await new Promise(resolve => setTimeout(resolve, 1));
  assert.deepEqual(ends.at(-1), ['b', false]);
  close();
  const [home, other, finish] = windows(), owner = scope();
  const owned = withSurface(home, () => owner.run(() => motionValue(0)));
  assert.throws(() => withSurface(other, () => owned.dispose()), /only in the window/);
  withSurface(home, () => owner.dispose());
  assert.equal(home.motion.values.size, 0);
  assert.equal(taken(home, 'valueRelease').length, 1);
  finish();
});

test('the attributes of a vector node are those of its window', () => {
  const [a, b, close] = windows();
  const [m, n] = [a, b].map(session => withSurface(session, () => getNativeHost().createElement(10)));
  assert.equal(m, n);
  withSurface(b, () => setPathAttribute(n, 'strokeWidth', '2'));
  log.length = 0;
  withSurface(b, () => setPathAttribute(n, 'hitSlop', '1'));
  const [[, , alone]] = taken(b, 'setPathAttrs');
  withSurface(a, () => { setPathAttribute(m, 'strokeWidth', '7'); setPathAttribute(m, 'fill', 'none'); forgetPath(m); });
  log.length = 0;
  withSurface(b, () => setPathAttribute(n, 'hitSlop', '1'));
  assert.deepEqual(taken(b, 'setPathAttrs')[0][2], alone);
  close();
});

test('the frame of a window sends its own accessibility tree', () => {
  const [a, b, close] = windows();
  const hosts = [a, b].map(session => withSurface(session, () => {
    const root = getNativeHost().createElement(1); I.inputState().root = root;
    return new NativeHost(root);
  }));
  withSurface(b, a11yFrame);
  assert.deepEqual(hosts.map(host => host.a11y.semantics !== undefined), [false, true]);
  assert.equal(taken(b, 'a11yCommit').length, 1);
  withSurface(a, a11yFrame);
  assert.deepEqual(hosts.map(host => host.a11y.semantics !== undefined), [true, true]);
  // an announcement goes out in the window it was made in
  withSurface(b, () => { const { announcer } = hosts[1].a11y.semantics.live; announcer.queue(1, 'saved', 'assertive'); announcer.commit(); });
  assert.deepEqual(taken(b, 'a11yAnnounce'), [['a11yAnnounce', 'saved', true]]);
  withSurface(b, () => {
    let fire;
    hosts[1].timer = fn => { fire = fn; return 1; };
    hosts[1].a11y.semantics.live.announcer.queue(1, 'later', 'polite');
    hosts[1].a11y.records();
    fire();
  });
  assert.deepEqual(taken(b, 'a11yAnnounce'), [['a11yAnnounce', 'later', false]]);
  a.dispose(); log.length = 0;
  withSurface(b, a11yFrame);
  assert.equal(taken(b, 'a11yCommit').length, 1);
  close();
});

test('the accessibility tree goes with its last reader and comes back whole', t => {
  const [a, , close] = windows();
  t.after(() => { read = true; close(); });
  withSurface(a, () => {
    const root = getNativeHost().createElement(1); I.inputState().root = root;
    const { a11y } = new NativeHost(root);
    const frame = now => { log.length = 0; a11yFrame(now); return log.map(([, name, , , full]) => name === 'beginSemantics' ? full : name); };
    read = false;
    assert.deepEqual([frame(1), a11y.semantics], [['a11yWanted'], undefined]);
    read = true;
    frame(2);
    const first = a11y.semantics;
    assert.ok(first);
    frame(3);
    assert.equal(a11y.semantics, first, 'kept from frame to frame');
    read = false;
    assert.deepEqual([frame(4), a11y.semantics], [['a11yWanted'], undefined]);
    read = true;
    frame(5);
    assert.ok(a11y.semantics !== undefined && a11y.semantics !== first);
  });
});

test('a window keeps a resize observer only while it observes', () => {
  const [a, , close] = windows();
  withSurface(a, () => {
    const node = getNativeHost().createElement(1), order = [];
    const all = Array.from({ length: 100 }, (_, i) => new ResizeObserver(() => { order.push(i); }));
    for (const observer of all) { observer.observe(node); observer.disconnect(); }
    assert.equal([...a.observers].length, 0);
    all[1].observe(node); all[0].observe(node);
    assert.equal([...a.observers].length, 2);
    a.compositor.resizeEntries = () => [node, 0, 0, 0, 0, 0, 0];
    deliverResizeObservations();
    assert.deepEqual(order, [0, 1]);
  });
  close();
});

test('registerRefresh publishes hot-reload tables to every live NativeWindowSession', async () => {
  const { registerRefresh } = await import('../../dist/host/native/adapter.js');
  const [a, b, close] = windows();
  try {
    let current = { words: ['p-4'], exact: [], names: ['one'], ids: [1], icons: 'p0000t' };
    a.readTables = () => JSON.stringify(current);
    b.readTables = () => JSON.stringify(current);
    registerRefresh('boot');
    assert.equal(typeof hotReloadCallback, 'function');
    hotReloadCallback();
    assert.equal(a.words.has('p-4'), true);
    assert.equal(b.words.has('p-4'), true);
    current = { words: ['p-8'], exact: [], names: ['two'], ids: [1], icons: 'p1111t' };
    a.dispose();
    hotReloadCallback();
    assert.equal(b.words.has('p-8'), true);
    assert.equal(a.words.has('p-8'), false);
  } finally {
    close();
  }
});
