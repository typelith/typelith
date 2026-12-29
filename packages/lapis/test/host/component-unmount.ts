import { View, Input, ref } from '../../src/index.js';
import { Button } from '@lapisui/primitives';
import { signal } from '../../src/signals/index.js';
import { renderNative } from '../../src/native.js';
import type { InputElement } from '../../src/dom/dom-types.js';
import { createElement, liveNodeCount, remove } from '../../src/host/native/session.js';
import { getNativeSession, disposeNativeSession } from '../../src/host/native/native.js';

function occupied<T>(slots: (T | undefined)[]): number {
  let count = 0;
  for (const entry of slots) if (entry !== undefined) count++;
  return count;
}

export function run(): void {
  const session = getNativeSession();
  function handles(): number[] {
    return [occupied(session.elementsBySlot),
      occupied(session.listenersBySlot), occupied(session.attrsBySlot),
      occupied(session.textFieldsBySlot), occupied(session.imageSourcesBySlot)];
  }
  const root = createElement(1);
  const baseline = handles(), nodes = liveNodeCount();
  for (let round = 0; round < 256; round++) {
    const field = ref<InputElement>(), value = signal('controlled ' + round);
    const payload = Array.from({length: 1024}, (_, i) => ({ i, round }));
    const app = renderNative(() => View({children: [
      Input({ref: field, get value() { return value.value; }, onInput: () => payload.length}),
      Button({onClick: () => payload.length}),
    ]}), root);
    if (field.value?.value !== value.value) throw new Error('initial controlled value');
    value.value = 'updated ' + round;
    if (field.value.value !== value.value) throw new Error('updated controlled value');
    field.value.focus();
    app.dispose();
    if (field.value !== undefined || liveNodeCount() !== nodes) throw new Error('retained component');
    const current = handles();
    for (let i = 0; i < baseline.length; i++) {
      if (current[i] !== baseline[i]) throw new Error('retained session handles in table ' + i);
    }
  }
  remove(root);
  if (liveNodeCount() !== 0) throw new Error('retained native nodes');
  disposeNativeSession();
  if (!session.disposed || handles().some(count => count !== 0) ||
      session.focusObservers.size + session.captureObservers.size + session.editHosts.size !== 0) {
    throw new Error('retained disposed session');
  }
}
