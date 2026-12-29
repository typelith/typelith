import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadNative } from './load-native.mjs';
import { Document } from '../ui/dom-fixture.mjs';

const { NativeWindowSession, getNativeSession, disposeNativeSession, withSurface } = await loadNative();
const { NativeHost } = await import("../../dist/host/native/adapter.js");
const D = await import('../../dist/host/native/session.js');
const I = await import('../../dist/host/input/input.js');
const { subscribeWindowKeys, currentWindowKeys } = await import('../../dist/window-runtime.js');
const { WebHost } = await import('../../dist/host/web/web.js');

test('native keyEvent delivers window key events with modifiers, repeat, IME, text input, and preventDefault', () => {
  const root = D.createElement(1);
  const button = D.createElement(3);
  const field = D.createElement(7);
  D.insert(root, button, 0);
  D.insert(root, field, 0);
  const unregisterField = I.registerTextField(field, { key: () => false, pointer: () => false, ime() {} });

  const seen = [];
  const clicks = [];
  const host = new NativeHost(root);
  host.listen(button, "click", () => clicks.push('click'));
  const off = subscribeWindowKeys((event) => {
    seen.push({
      type: event.type,
      key: event.key,
      code: event.code,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      repeat: event.repeat,
      isComposing: event.isComposing,
      inTextInput: event.inTextInput,
      defaultPrevented: event.defaultPrevented,
    });
    if (event.type === 'keydown' && event.key === 'Enter' && !event.defaultPrevented) event.preventDefault();
  });

  try {
    // Button focused: Ctrl+Alt+k down, repeat, up
    I.focusNode(button, true);
    I.keyEvent(root, true, 'k', 2 | 4, 0, 0, true);
    I.keyEvent(root, true, 'k', 2 | 4, 0, 0, true);
    I.keyEvent(root, false, 'k', 2 | 4, 0, 0, true);
    assert.deepEqual(seen.slice(0, 3), [
      { type: 'keydown', key: 'k', code: 'KeyK', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, repeat: false, isComposing: false, inTextInput: false, defaultPrevented: false },
      { type: 'keydown', key: 'k', code: 'KeyK', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, repeat: true, isComposing: false, inTextInput: false, defaultPrevented: false },
      { type: 'keyup', key: 'k', code: 'KeyK', ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, repeat: false, isComposing: false, inTextInput: false, defaultPrevented: false },
    ]);

    // Shift+K down -> Shift up -> lowercase k up clears held state so next Shift+K is not marked repeat
    seen.length = 0;
    I.keyEvent(root, true, 'K', 1 | 2, 0, 0, true);
    I.keyEvent(root, false, 'k', 2, 0, 0, true);
    I.keyEvent(root, true, 'K', 1 | 2, 0, 0, true);
    I.keyEvent(root, false, 'K', 1 | 2, 0, 0, true);
    assert.equal(seen[0].repeat, false);
    assert.equal(seen[2].repeat, false);

    // The host names the physical key: Shift+1 reads '!' and its code is still the 1 key's.
    seen.length = 0;
    I.keyEvent(root, true, '!', 1, 0, 0, true, 'Digit1');
    I.keyEvent(root, false, '!', 1, 0, 0, true, 'Digit1');
    assert.deepEqual(seen.map(e => [e.key, e.code]), [['!', 'Digit1'], ['!', 'Digit1']]);

    // preventDefault on window key cancels default button activation on Enter
    seen.length = 0;
    I.keyEvent(root, true, 'Enter', 0, 0, 0, true);
    I.keyEvent(root, false, 'Enter', 0, 0, 0, true);
    assert.equal(clicks.length, 0);

    // Component onKeyDown preventDefault is visible to window key subscribers (ListenerMaskBit.KeyDown = 9)
    seen.length = 0;
    const prevent = e => e.preventDefault();
    host.listen(button, "keydown", prevent);
    I.keyEvent(root, true, 'j', 2, 0, 0, true);
    I.keyEvent(root, false, 'j', 2, 0, 0, true);
    host.unlisten(button, "keydown", prevent);
    assert.equal(seen[0].defaultPrevented, true);

    // Focused text field sets inTextInput=true; KEY_COMPOSING sets isComposing=true; KEY_ASK replies handled=defaultPrevented
    seen.length = 0;
    const replies = [];
    I.setKeyReply((token, handled) => replies.push([token, handled]));
    D.setAttribute(field, 'tabindex', '0');
    I.focusNode(field, true);
    I.keyEvent(root, true, 'k', 2, I.KEY_ASK | I.KEY_COMPOSING, 7, true);
    I.keyEvent(root, false, 'k', 2, 0, 0, true);
    I.keyEvent(root, true, 'Enter', 0, I.KEY_ASK, 8, true);
    I.keyEvent(root, false, 'Enter', 0, 0, 0, true);
    // KEY_DEFAULT_ONLY must not re-fire window key listeners
    I.keyEvent(root, true, 'k', 2, I.KEY_DEFAULT_ONLY, 0, true);
    I.setKeyReply(null);
    assert.equal(seen[0].inTextInput, true);
    assert.equal(seen[0].isComposing, true);
    assert.deepEqual(replies, [[7, false], [8, true]]);
    assert.equal(seen.length, 4);

    // Space held on a button while the window loses the keyboard is let go without a click
    D.setAttribute(button, 'role', 'button');
    I.focusNode(button, true);
    clicks.length = 0;
    I.keyEvent(root, true, ' ', 0, 0, 0, true);
    I.keyEvent(root, false, ' ', 0, I.KEY_LET_GO, 0, true);
    assert.equal(clicks.length, 0);
    I.keyEvent(root, true, ' ', 0, 0, 0, true);
    I.keyEvent(root, false, ' ', 0, 0, 0, true);
    assert.equal(clicks.length, 1);

    // clearHeldKeys resets held keys on window blur so next press is not a repeat
    seen.length = 0;
    I.keyEvent(root, true, 'x', 2, 0, 0, true);
    I.clearHeldKeys();
    I.keyEvent(root, true, 'x', 0, 0, 0, true);
    I.keyEvent(root, false, 'x', 0, 0, 0, true);
    assert.equal(seen[0].repeat, false);
    assert.equal(seen[1].repeat, false);
    assert.equal(seen[1].ctrlKey, false);
  } finally {
    off();
    unregisterField();
    D.remove(root);
    disposeNativeSession();
  }
});

test('window keys return to the surviving render when a nested render closes', async t => {
  const { renderHost } = await import('../../dist/runtime/runtime.js');
  const { currentRoot } = await import('../../dist/window/window.js');
  const root = D.createElement(1), child = D.createElement(1), seen = [];
  D.insert(root, child, 0);
  const outer = new NativeHost(root), app = renderHost(() => null, outer, root);
  const inner = new NativeHost(child), nested = renderHost(() => null, inner, child);
  const off = subscribeWindowKeys(event => { seen.push(currentRoot()); event.preventDefault(); });
  t.after(() => { off(); nested.dispose(); app.dispose(); disposeNativeSession(); });
  I.keyEvent(root, true, 'a', 0);
  nested.dispose();
  I.keyEvent(root, false, 'a', 0);
  // Not assert.equal: a failure would print the whole render.
  assert.ok(seen[0] === inner.context, 'the nested render');
  assert.ok(seen[1] === outer.context, 'the one that is left');
});

test('window key subscriptions isolate secondary surfaces and survive primary session re-creation', async () => {
  const preEvents = [];
  const offPre = subscribeWindowKeys((e) => preEvents.push(e.key));
  const a = new NativeWindowSession();
  const b = new NativeWindowSession();
  const aEvents = [];
  const bEvents = [];
  try {
    withSurface(a, () => {
      subscribeWindowKeys((e) => aEvents.push(e.key));
      const root = D.createElement(1);
      I.keyEvent(root, true, 'a', 2, 0, 0, true);
      D.remove(root);
    });
    withSurface(b, () => {
      subscribeWindowKeys((e) => bEvents.push(e.key));
      const root = D.createElement(1);
      I.keyEvent(root, true, 'b', 2, 0, 0, true);
      D.remove(root);
    });
    assert.deepEqual(aEvents, ['a']);
    assert.deepEqual(bEvents, ['b']);
    assert.deepEqual(preEvents, []);

    // Primary session receives events for listeners registered before the session existed
    const root = D.createElement(1);
    I.keyEvent(root, true, 'p', 2, 0, 0, true);
    D.remove(root);
    assert.deepEqual(preEvents, ['p']);
    assert.equal(currentWindowKeys().size, 1);
  } finally {
    a.dispose();
    b.dispose();
    assert.equal(a.keys.size, 0);
    assert.equal(b.keys.size, 0);
    offPre();
    assert.equal(currentWindowKeys().size, 0);
    disposeNativeSession();
  }
});

test('WebHost feeds window key subscribers from root keydown/keyup including text input and preventDefault', () => {
  const doc = new Document();
  const host = new WebHost(doc.body);
  const box = host.createElement('view');
  const input = host.createElement('input');
  host.insert(doc.body, box, null);
  host.insert(doc.body, input, null);

  const seen = [];
  const off = subscribeWindowKeys((event) => {
    seen.push({
      type: event.type,
      key: event.key,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      repeat: event.repeat,
      isComposing: event.isComposing,
      inTextInput: event.inTextInput,
      defaultPrevented: event.defaultPrevented,
    });
    if (event.type === 'keydown' && event.key === 'k' && event.ctrlKey && !event.inTextInput && !event.isComposing && !event.repeat) {
      event.preventDefault();
    }
  });

  const fireKey = (target, type, init) => {
    const ev = Object.assign(new Event(type, { bubbles: true, cancelable: true }), init);
    return target.fire(type, ev);
  };

  try {
    const e1 = fireKey(box, 'keydown', { key: 'k', code: 'KeyK', ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, repeat: false, isComposing: false });
    assert.equal(e1.defaultPrevented, true);
    const e2 = fireKey(box, 'keydown', { key: 'k', code: 'KeyK', ctrlKey: true, repeat: true, isComposing: false });
    assert.equal(e2.defaultPrevented, false);
    const e3 = fireKey(box, 'keydown', { key: 'k', code: 'KeyK', ctrlKey: true, repeat: false, isComposing: true });
    assert.equal(e3.defaultPrevented, false);
    const e4 = fireKey(input, 'keydown', { key: 'k', code: 'KeyK', ctrlKey: true, repeat: false, isComposing: false });
    assert.equal(e4.defaultPrevented, false);
    fireKey(box, 'keyup', { key: 'k', code: 'KeyK', ctrlKey: true });

    assert.equal(seen.length, 5);
    assert.equal(seen[0].inTextInput, false);
    assert.equal(seen[1].repeat, true);
    assert.equal(seen[2].isComposing, true);
    assert.equal(seen[3].inTextInput, true);
    assert.equal(seen[4].type, 'keyup');

    // Disposing WebHost stops forwarding events
    host.dispose();
    seen.length = 0;
    fireKey(box, 'keydown', { key: 'k', code: 'KeyK', ctrlKey: true });
    assert.equal(seen.length, 0);
  } finally {
    off();
  }
});
