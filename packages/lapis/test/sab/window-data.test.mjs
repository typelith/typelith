// Window.* comes from one WindowMetrics row (the lith::sab mirror page, read by the generated reader) and reads it
// without calling the host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WindowMetricsReader } from '../../dist/protocol/window-metrics.gen.js';
import { windowDataOf } from '../../dist/window/window.js';
import { Window, View } from '../../dist/index.js';
import { renderTest } from '../../dist/testing.js';

function page() {
  const bytes = readFileSync(new URL('window-metrics.bin', import.meta.url));
  const buffer = new SharedArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

test('the Rust publication becomes the window data Window.* reads', () => {
  const row = {};
  assert.equal(new WindowMetricsReader(page()).read(row), true);
  const seen = [];
  const app = renderTest(() => {
    seen.push([Window.innerWidth, Window.innerHeight, Window.devicePixelRatio, Window.maxFps, Window.safeArea, Window.keyboard,
      Window.fontScale, Window.systemColorScheme, Window.highContrast, Window.reducedMotion, Window.active, Window.pointer,
      Window.state, Window.titleBarArea]);
    return View({});
  }, { window: windowDataOf(row) });
  assert.deepEqual(seen[0], [1280, 720.5, 2, 120, { top: 47, right: 0, bottom: 34, left: 0 }, { height: 291, visible: true, durationMs: 250, curve: 7 },
    1.25, 'dark', false, true, true, { kind: 'coarse', coarse: true, hover: false }, 'maximized', { left: 72, right: 0, height: 28 }]);
  app.dispose();
});

test('Window.innerWidth reads make no host calls (counter: the testing host operation log)', () => {
  const t = renderTest(() => View({}), { window: { innerWidth: 640 } });
  const before = t.log().length;
  let sum = 0;
  for (let i = 0; i < 1000; i++) sum += t.window.innerWidth;
  assert.equal(sum, 640000);
  assert.equal(t.log().length, before, 'no host operation for 1000 innerWidth reads');
  t.dispose();
});
