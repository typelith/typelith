import { NativeHost } from '../../src/native.js';
import type { PointerEvent, KeyboardEvent, WheelEvent, InputEvent, FocusEvent } from '../../src/dom/dom-types.js';
import * as Host from '../../src/host/testing/probe.js';
import * as InputHost from '../../src/host/input/input.js';
import { disposeNativeSession } from '../../src/host/native/native.js';

function equal<T>(actual: T, expected: T): void {
  if (actual !== expected) throw new Error('expected ' + String(expected) + ', got ' + String(actual));
}
export function run(): void {
  const root = Host.createElement(1), host = new NativeHost(root), node = host.createElement('view');
  host.insert(root, node, null); let calls = 0;
  host.listen(node, 'keydown', e => {
    const event = e as PointerEvent & KeyboardEvent & WheelEvent & InputEvent & FocusEvent;
    equal(event.type, 'keydown'); equal(event.target, host.element(node)); equal(event.currentTarget, host.element(node)); equal(event.relatedTarget, null);
    equal(typeof event.timeStamp, 'number'); equal(typeof event.detail, 'number'); equal(typeof event.bubbles, 'boolean'); equal(event.cancelable, true);
    for (const value of [event.clientX, event.clientY, event.button, event.buttons, event.pointerId, event.pressure,
      event.width, event.height, event.deltaX, event.deltaY, event.deltaZ, event.deltaMode]) equal(typeof value, 'number');
    for (const value of [event.isPrimary, event.shiftKey, event.ctrlKey, event.altKey, event.metaKey, event.repeat, event.isComposing]) equal(typeof value, 'boolean');
    for (const value of [event.pointerType, event.key, event.code, event.inputType]) equal(typeof value, 'string'); equal(event.data, null);
    event.preventDefault(); equal(event.defaultPrevented, true); event.stopPropagation(); calls++;
  });
  host.listen(node, 'keydown', () => { calls++; }); host.element(node).focus();
  InputHost.keyEvent(root, true, 'q', 0); InputHost.keyEvent(root, false, 'q', 0); equal(calls, 2);
  host.listen(node, 'focus', event => { equal((event as FocusEvent).relatedTarget, host.element(node)); });
  InputHost.pointerTrack(1).buttons = 1; host.element(node).setPointerCapture(1); equal(host.element(node).hasPointerCapture(1), true);
  host.element(node).releasePointerCapture(1); equal(host.element(node).hasPointerCapture(1), false);
  host.startExit(node, 'popLayout'); equal(InputHost.activeElement(), 0); host.element(node).focus(); equal(InputHost.activeElement(), 0);
  Host.dispatch(node, 9); equal(calls, 2); InputHost.pointerTrack(1).buttons = 0;
  host.remove(node); host.dispose(); Host.remove(root); disposeNativeSession();
}
