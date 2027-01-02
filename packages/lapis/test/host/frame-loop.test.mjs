// The frame loop of a window (host/app.ts) over a compositor that ends a frame only when something asks for one, as at rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadNative } from './load-native.mjs';
import { LapisCompositor } from './native-double.mjs';

// What a frame calls and this test does not look at.
Object.setPrototypeOf(LapisCompositor.prototype, new Proxy({}, { get: (_, name) => typeof name === 'string' ? () => 0 : undefined }));
let done = 0, asked = 0, ended;
Object.assign(LapisCompositor.prototype, {
  startNotified(...args) { ended = args.at(-1); },
  framesDone() { return done; },
  requestFrame() { asked++; },
});

const { getNativeSession } = await loadNative();
const { run } = await import('../../dist/host/native/app.js');
const { requestAnimationFrame, cancelAnimationFrame } = await import('../../dist/host/window/raf.js');

test('an animation frame asked for in the callback of another comes in a window at rest; then the clock stands still', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const app = run(() => 0, { width: 100, height: 100, clearColor: 0, mode: 'vsync', checksum: false });
  const begin = () => {
    const turn = app.frameAsync();
    t.mock.timers.tick(1); // frameAsync yields once before beginning the frame
    return turn;
  };
  let turn = begin();
  await Promise.resolve();
  assert.deepEqual([asked, app.frames], [0, 0]);
  let count = 0, canceled = 0;
  const step = () => {
    count++;
    const other = requestAnimationFrame(() => { canceled++; });
    if (count < 10) requestAnimationFrame(step);
    cancelAnimationFrame(other);
  };
  requestAnimationFrame(step);
  for (let i = 1; i <= 10; i++) {
    assert.equal(asked, i);
    done++;
    ended();
    await turn;
    turn = begin();
    await Promise.resolve();
    assert.deepEqual([app.frames, count, canceled], [i, i, 0]);
  }
  assert.ok(app.state.wait, 'the idle frame is still waiting');
  assert.equal(asked, 10, 'no further completion requested');
  app.stop();
  await assert.rejects(turn, /lapis: the app is stopped/);
});

test('metrics of the window ask for no frame, in one or outside: whoever published them has', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const bytes = readFileSync(new URL('../sab/window-metrics.bin', import.meta.url)), page = new SharedArrayBuffer(bytes.length);
  new Uint8Array(page).set(bytes);
  const proto = LapisCompositor.prototype;
  Object.assign(proto, { surfaceMetrics: () => true, windowMetricsBuffer: () => page, setWindowState: () => 1 });
  try {
    const app = run(() => 0, { width: 100, height: 100, clearColor: 0, mode: 'vsync', checksum: false }), before = asked;
    for (let i = 1; i <= 5; i++) {
      const turn = app.frameAsync();
      t.mock.timers.tick(1);
      await Promise.resolve();
      assert.ok(app.state.wait, 'the frame is with the compositor');
      app.state.vw = 0;
      await getNativeSession().window.setState('maximized');
      assert.equal(app.state.vw, 1280, 'the metrics were read');
      assert.equal(asked, before, `frame ${i}`);
      done++;
      ended();
      await turn;
    }
    app.stop();
  } finally {
    for (const name of ['surfaceMetrics', 'windowMetricsBuffer', 'setWindowState']) delete proto[name];
  }
});

test('what nothing caught is taken while a window is open, and no longer after the last one', () => {
  const taken = () => process.listenerCount('uncaughtException');
  const before = taken(), open = () => run(() => 0, { width: 100, height: 100, clearColor: 0, mode: 'vsync', checksum: false });
  const first = open(), second = open();
  assert.equal(taken(), before + 1);
  first.stop();
  assert.equal(taken(), before + 1);
  second.stop();
  assert.equal(taken(), before);
});

test('stopping the app inside requestAnimationFrame halts remaining callbacks and skips post-rAF layout on a new session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let layouts = 0, scenes = 0, secondRan = false;
  const origLayout = LapisCompositor.prototype.layout;
  const origGenerate = LapisCompositor.prototype.generateScene;
  LapisCompositor.prototype.layout = () => { layouts++; return 0; };
  LapisCompositor.prototype.generateScene = () => { scenes++; return 0; };
  try {
    const { surfaceOwners } = await import('../../dist/window/owner.js');
    const app = run(() => 0, { width: 100, height: 100, clearColor: 0, mode: 'step', checksum: false });
    requestAnimationFrame(() => { app.stop(); });
    requestAnimationFrame(() => { secondRan = true; });
    const turn = app.frameAsync();
    t.mock.timers.tick(1);
    await assert.rejects(turn, /lapis: the app is stopped/);
    assert.equal(secondRan, false, 'subsequent rAF callbacks of the stopped session must not run');
    assert.equal(layouts, 0, 'layout must not run after app.stop()');
    assert.equal(scenes, 0, 'generateScene must not run after app.stop()');
    assert.equal(surfaceOwners.primary, undefined, 'post-rAF cleanup must not lazily create a new primary session');
  } finally {
    if (origLayout === undefined) delete LapisCompositor.prototype.layout;
    else LapisCompositor.prototype.layout = origLayout;
    if (origGenerate === undefined) delete LapisCompositor.prototype.generateScene;
    else LapisCompositor.prototype.generateScene = origGenerate;
  }
});
