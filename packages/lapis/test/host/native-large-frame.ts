// Frames larger than the queue to the compositor (4 MiB): one text whose glyphs alone are more than any record used to be allowed,
// and a frame that finds the one before it still waiting.
import { View, Text, Host, nativeNode, signal } from './native-components-fixture.js';
import type { Element } from '../../src/dom/dom-types.js';
import { renderNativeTest } from '../../src/testing.js';
import { mountSurface } from '../../src/native.js';
import { motionValue } from '../../src/motion/values.js';
import { hostTurn } from '../../src/host/native/app.js';
import { getNativeHost, getNativeSession } from '../../src/host/native/native.js';
import * as assert from './native-assert.js';
import type { Cases } from './native-cases.js';

const LINES = 1000;
/** `LINES` lines of 100 letters: 100,000 glyphs, 1.2 MB. */
function lines(letter: string): string {
  const line = letter.repeat(100), all: string[] = [];
  for (let i = 0; i < LINES; i++) all.push(line);
  return all.join('\n');
}
function dark(x0: number, y0: number, x1: number, y1: number): boolean {
  const host = getNativeHost();
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if ((host.pixel(x, y) >>> 24) < 128) return true;
  return false;
}

function manyLines(): void {
  const text = lines('x'), color = signal('#ff0000ff');
  const app = renderNativeTest(() => View({ style: { width: 300, height: 100 }, children: [
    // The last lines are the ones in the window.
    Text({ style: { position: 'absolute', left: 0, bottom: 20, fontSize: 10, lineHeight: 10, whiteSpace: 'pre', color: '#000000ff' }, children: text }),
    View({ get style() { return { position: 'absolute' as const, left: 200, top: 80, width: 20, height: 20, backgroundColor: color.value }; } }),
  ] }), { width: 300, height: 100 });
  app.frame();
  assert.ok(dark(0, 70, 60, 80));
  assert.ok(!dark(0, 82, 60, 98));
  color.value = '#0000ffff';
  app.frame();
  assert.equal(getNativeHost().pixel(210, 90), 0x0000ffff);
  assert.ok(dark(0, 70, 60, 80));
  app.dispose();
}

/** A square in a window driven as a real one is, and frames larger than the whole queue at will. */
async function crowded(use: (color: (value: string) => void, app: ReturnType<typeof mountSurface>) => Promise<void>): Promise<void> {
  const color = signal('#ff0000ff');
  const app = mountSurface(() => View({ get style() { return { width: 40, height: 40, backgroundColor: color.value }; } }), { width: 40, height: 40 }, false, false, () => {});
  try { await use(c => { color.value = c; }, app); } finally { app.stop(); }
}
/** A frame that follows a large one so closely that it has to wait for it; its promise. T0 may take the large one in between: again. */
async function waiting(color: (value: string) => void, app: ReturnType<typeof mountSurface>): Promise<{ frame: Promise<void> }> {
  await app.frameAsync();
  const value = motionValue(0);
  for (let i = 0; i < 60; i++) {
    for (let n = 0; n < 250_000; n++) value.set(n);
    color(i % 2 ? '#ff0000ff' : '#0000ffff');
    getNativeSession().barriers.push(i + 1);
    getNativeHost().commit();
    value.set(-1);
    const at = app.frames, frame = app.frameAsync();
    while (app.state.wait === null && app.frames === at) await hostTurn(0);
    if (app.state.wait?.sent === false) return { frame };
    await frame;
  }
  throw new Error('no frame had to wait for the queue');
}

/** What changes below this side, as the system's fonts do, wakes the window: its next frame lays out, though nothing here has changed. */
async function atRest(): Promise<void> {
  let box: Element | undefined;
  const app = mountSurface(() => View({ ref: el => { box = el; }, style: { width: '2rem', height: 10 } }), { width: 200, height: 40 }, false, false, () => {});
  try {
    for (let i = 0; i < 10; i++) await app.frameAsync();
    const width = (): number => Host.nodeW(nativeNode(box!));
    assert.equal(width(), 32);
    const frame = app.frameAsync();
    while (app.state.wait === null) await hostTurn(0);
    getNativeHost().setFontScale(2);
    getNativeHost().requestFrame();
    await frame;
    assert.equal(width(), 32, 'no layout yet');
    await app.frameAsync();
    assert.equal(width(), 64);
  } finally { app.stop(); }
}

async function crowdedFrames(): Promise<void> {
  await crowded(async (color, app) => {
    const { frame } = await waiting(color, app);
    assert.equal(getNativeSession().barriers.length, 1, 'held keys wait until the layout they are for is sent;');
    color('#00ff00ff');
    await frame;
    assert.equal(getNativeSession().barriers.length, 0);
    await app.frameAsync();
    await app.frameAsync();
    assert.equal(getNativeHost().pixel(10, 10), 0x00ff00ff);
  });
}

async function closedWhileWaiting(): Promise<void> {
  await crowded(async (color, app) => {
    const { frame } = await waiting(color, app);
    let reason = '';
    const ended = frame.catch((error: unknown) => { reason = String(error); });
    app.stop();
    await ended;
    assert.ok(reason.includes('the app is stopped'));
    assert.ok(app.stopped);
  });
}

export const largeFrames: Cases = {
  'a window at rest that is woken lays out, though nothing in the interface has changed': atRest,
  'one text of 1000 short lines is drawn to its last line, and the window goes on': manyLines,
  'a frame that finds the queue full waits and is sent once there is room': crowdedFrames,
  'a window closes while a frame waits for room in the queue': closedWhileWaiting,
};
