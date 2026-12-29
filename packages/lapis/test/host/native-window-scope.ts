import { View, Window, focusWithin, ref } from '../../src/index.js';
import { Button } from '@lapisui/primitives';
import type { ButtonElement } from '../../src/dom/dom-types.js';
import { interaction } from '../../src/bridge.js';
import { defer } from '../../src/signals/index.js';
import { subscribeWindowKeys } from '../../src/window-runtime.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';

function ok(value: boolean, what: string): void { if (!value) throw new Error(what); }

export async function run(): Promise<void> {
  let keyWidth = 0;
  const keys = renderNativeTest(() => {
    defer(subscribeWindowKeys(event => {
      keyWidth = Window.innerWidth;
      event.preventDefault();
      ok(event.defaultPrevented, 'the window key event reflects preventDefault()');
    }));
    return View({});
  }, { width: 300, height: 200 });
  try {
    keys.frame(16);
    keys.press('a');
    ok(keyWidth === 300, 'the key listener sees its window width');
  } finally {
    keys.dispose();
  }

  let timerWidth = 0;
  const timer = renderNativeTest(() => {
    interaction().timer(() => { timerWidth = Window.innerWidth; }, 10);
    return View({});
  }, { width: 420, height: 240 });
  try {
    timer.frame(16);
    await new Promise<void>(resolve => { setTimeout(resolve, 100); });
    ok(timerWidth === 420, 'the timer sees its window width');
  } finally {
    timer.dispose();
  }

  const first = ref<ButtonElement>(), other = ref<ButtonElement>();
  const calls: string[] = [];
  const app = renderNativeTest(() => {
    const host = interaction();
    let pending: ReturnType<typeof setTimeout> | undefined;
    return View({
      use: [
        focusWithin({ onFocusOut: event => {
          calls.push('focusout');
          const element = event.currentTarget;
          pending = setTimeout(() => element.contains(element), 0);
        } }),
        () => {
          defer(() => {
            other.value!.focus();
            if (host.focused() === other.value) calls.push('restored');
          });
          defer(() => { calls.push('cleanup'); clearTimeout(pending); });
        },
      ],
      children: [
        Button({ ref: first, onBlur: () => { calls.push('blur'); }, children: 'first' }),
        Button({ ref: other, onFocus: () => { calls.push('late focus'); }, onBlur: () => { calls.push('late blur'); }, children: 'other' }),
      ],
    });
  }, { width: 300, height: 200 });
  try {
    app.frame(16);
    first.value!.focus();
  } finally {
    app.dispose();
  }
  await new Promise<void>(resolve => { setTimeout(resolve, 100); });
  ok(calls.join() === 'blur,focusout,cleanup,restored', 'focus events during disposal: ' + calls.join());
}
