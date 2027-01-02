// The WindowMetrics seqlock page (lith::sab mirror) read by the generated TS reader. The page bytes are what
// the Rust writer produces (crates/lapis bindings/managed/compositor.rs pins test/sab/window-metrics.bin).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WINDOW_METRICS_BYTES, WINDOW_METRICS_VERSION, WindowMetricsReader } from '../../src/protocol/window-metrics.gen.ts';

function page() {
  const bytes = readFileSync(new URL('window-metrics.bin', import.meta.url));
  assert.equal(bytes.length, WINDOW_METRICS_BYTES);
  const buffer = new SharedArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

test('the reader returns the Rust publication field by field', () => {
  const out = {};
  assert.equal(new WindowMetricsReader(page()).read(out), true);
  assert.deepEqual(out, {
    innerWidth: 1280, innerHeight: 720.5, devicePixelRatio: 2, maxFps: 120,
    safeAreaTop: 47, safeAreaRight: 0, safeAreaBottom: 34, safeAreaLeft: 0,
    keyboardHeight: 291, keyboardDurationMs: 250, keyboardCurve: 7, fontScale: 1.25,
    dark: true, highContrast: false, reducedMotion: true, active: true, primaryPointer: 1, canHover: false, state: 1,
    titleBarLeft: 72, titleBarHeight: 28,
  });
});

test('a write in progress is not read and a page of another schema version is refused', () => {
  const buffer = page();
  const words = new Uint32Array(buffer);
  Atomics.store(words, 0, 5);
  const out = { innerWidth: -1 };
  assert.equal(new WindowMetricsReader(buffer).read(out), false);
  assert.equal(out.innerWidth, -1, 'nothing is copied out of a torn attempt');
  Atomics.store(words, 1, WINDOW_METRICS_VERSION ^ 1);
  assert.throws(() => new WindowMetricsReader(buffer), RangeError);
});
