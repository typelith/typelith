// The window's device scale, image decoding and the icon mask query.
import { View } from '../../src/index.js';
import { nativeNode } from '../../src/native.js';
import * as Host from '../../src/host/testing/probe.js';
import { EVENT_DEVICE_SCALE } from '../../src/host/protocol/presented.js';
import * as assert from './native-assert.js';

export function run(): void {
  let line: Host.Node | undefined;
  const app = Host.renderNativeTest(() => <View ref={el => { line = nativeNode(el); }} class="h-[1dpx] w-full"/>, { width: 100, height: 50 });
  app.frame();
  assert.equal(Host.screenScale(), 1);
  assert.equal(Host.nodeH(line!), 1);
  app.injectEvent(EVENT_DEVICE_SCALE, 2, 1);
  app.frame();
  assert.equal(Host.screenScale(), 2);
  assert.equal(Host.nodeH(line!), 0.5);
  app.injectEvent(EVENT_DEVICE_SCALE, 1, 2);
  app.frame();
  assert.equal(Host.nodeH(line!), 1);

  const dot = Host.decodeImage('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
  assert.ok(dot !== 0);
  assert.equal(Host.imageSize(dot, 0), 1);
  assert.equal(Host.decodeImage('data:image/png;base64,AAAA'), 0);
  assert.equal(Host.imageError(), 1);

  const icon = Host.iconOf('search');
  assert.ok(Host.iconMaskChecksum(icon, 16) !== 0);
  assert.ok(Host.iconMaskChecksum(icon, 16) !== Host.iconMaskChecksum(icon, 24));
  app.dispose();
}
