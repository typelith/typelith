import { View, Text, portal, ref } from '../../src/index.js';
import { Button } from '@lapisui/primitives';
import { renderNative, nativeNode } from '../../src/native.js';
import type { ViewElement, ButtonElement, Event } from '../../src/dom/dom-types.js';
import type { PortalHandle } from '../../src/runtime/portal.js';
import * as Host from '../../src/host/testing/probe.js';
import * as InputHost from '../../src/host/input/input.js';
import { newEvent } from "../../src/host/protocol/dispatch.js";
import { disposeNativeSession } from '../../src/host/native/native.js';

function equal<T>(actual: T, expected: T): void {
  if (actual !== expected) throw new Error('expected ' + String(expected) + ', got ' + String(actual));
}
export function run(): void {
  const root = Host.createElement(1), state = InputHost.resetInput(); state.root = root;
  const log: boolean[] = [], box = ref<ViewElement>(), inner = ref<ButtonElement>();
  const handles: PortalHandle[] = [];
  const app = renderNative(() => View({ref: box, children: Button({ref: inner, onClick: () => {
    if (handles.length === 0) handles.push(portal(() => Text({children: 'late'})));
  }})}), root);
  const listener = (e: Event): void => { log.push(e.currentTarget === box.value); };
  const bubble = (): void => { InputHost.dispatchEvent(0, newEvent(0, nativeNode(inner.value!), 0, 0), false); };
  box.value!.addEventListener('click', listener); bubble();
  box.value!.removeEventListener('click', listener); box.value!.removeEventListener('keydown', listener); bubble();
  equal(log.length, 1); equal(log[0], true);
  equal(box.value!.contains(inner.value!), true); equal(inner.value!.contains(box.value!), false); equal(box.value!.contains(null), false);
  const hierarchy = InputHost.topLayer();
  equal(Host.textOf(Host.firstChildOf(Host.firstChildOf(Host.firstChildOf(hierarchy)))), 'late');
  handles[0]!.dispose(); handles[0]!.dispose(); equal(Host.firstChildOf(hierarchy), 0);
  app.dispose(); Host.remove(root); InputHost.resetInput(); disposeNativeSession();
}
