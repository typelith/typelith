import { ref } from '@lapisui/core';
import { Button } from '@lapisui/primitives';
import { renderNativeTest } from '../../src/testing.js';
import type { ButtonElement } from '../../src/dom/dom-types.js';
import * as assert from './native-assert.js';
import { run as device } from './native-device.js';

export function run(): void {
  const button = ref<ButtonElement>();
  let clicks = 0;
  const app = renderNativeTest(() => Button({
    ref: button,
    children: 'Click',
    onClick: () => { clicks++; },
  }), { width: 320, height: 200 });
  const sceneRoot = app.root;
  assert.ok(sceneRoot > 0);
  assert.equal(app.frames, 0);
  app.frame();
  assert.equal(app.frames, 1);
  const element = button.value!;
  const rect = app.bounds(element);
  assert.ok(rect.width > 0 && rect.height > 0);
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  assert.ok(app.hitTest(x, y) !== null);
  assert.ok(app.hits(element, x, y));
  assert.ok(!app.hits(element, -1, -1));
  app.click(x, y);
  app.advance(32);
  assert.equal(app.frames, 3);
  assert.equal(app.root, sceneRoot);
  assert.equal(clicks, 1);
  assert.ok(app.presented(element) !== null);
  app.dispose();
  app.dispose();
  assert.ok(button.value === undefined);
  let stale = false;
  try { app.bounds(element); } catch (error) { stale = error instanceof TypeError; }
  assert.ok(stale);
  device();
}
