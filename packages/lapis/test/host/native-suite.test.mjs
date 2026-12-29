import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nativeSuite } from './native-suite.mjs';

const run = nativeSuite('native-suite.ts', [
  'VirtualList sticky headers are pinned and pushed by the Rust compositor; sections pass hits to rows',
  'VirtualList anchor="end" asks the Rust host to pin the scroll end; other lists keep TS anchoring only',
  'RecycleList measures recycled rows on NativeHost even when a reused slot keeps its border-box size',
  'Rows forwards its render function to Show and the mounted text follows the row signal',
  'Popover: Rust anchors the content below the trigger, it is hit, Escape and an outside press close it, focus returns',
  'Popover near the window edge: Rust flips above and shifts inside the padding',
  'modal Dialog: content below is not hit, presses on it do not close, Tab cycles inside, the Overlay press closes',
  'a modal open in the first frame blocks the page: Tab, Enter and the accessibility tree; closing it gives the page back',
  'Form: Enter submits from a single-line field, activates a focused button and breaks a line in a TextArea',
  'destructured props follow the caller: defaults, aliases, rest, handlers, one mount',
  'Menu: keyboard open, arrow roving and Enter select on the native input path; the list is anchored below the trigger',
  'tooltip: shown on hover to the right of its trigger, hit-through, hidden on leave',
  'native Element listeners, contains() and imperative portal() handles',
  'native event forwarding exposes pointer, keyboard, focus and wheel fields; duplicate handlers and exit suppression',
  "a pen sample's pressure, size, pointer id and type reach the native PointerEvent",
  'native context anchors and headless menu refusal through the managed binding',
  'an editor takes a press whose handler rendered its text again',
  'an editor taller than the window takes the focus without a scroll',
  'an element that a value moves is measured, hit and hovered where it is shown',
  'a touch that is taken away is heard to end, though what it pressed was rendered again',
  'a drag goes on when the element under its press is rendered again',
  'attribute predicates: PRED_BY_ATTR rows by attribute id, incremental per-attribute updates',
  'the platform tree: a span with a handler is a node of its own',
  'the platform tree: reading it between two frames takes nothing from the platform',
  'the platform tree: a name goes with the element it is taken from',
  'the platform tree: a paragraph that changes and goes in one frame leaves nothing behind',
  'a hidden parent hides its children from the keyboard and the platform tree',
  'the root of a window may become several elements when it is refreshed',
  'native type sends one key per Unicode code point, including ZWJ sequences',
  'a word longer than its line breaks in a TextArea: a placeholder and what is typed',
  'native Window follows run metrics; Portal layers stack in Rust order and modal blocks hits and focus',
  'a page that is back has its focus again; a text field only after a key',
  'content that is taken away by the one who hears that it lost the focus is gone at once',
  'a listener of the window keys and a timer of interaction() are in the window',
  'component mount/unmount pressure returns session handles and Rust nodes to baseline',
  'renderNativeTest drives production layout, hit testing, input and disposal',
  'a finger selects static text: long press, handles, bar, edge scroll, and who wins a press',
  'native editable root batches, IME and intents',
  'one text of 1000 short lines is drawn to its last line, and the window goes on',
  'a window at rest that is woken lays out, though nothing in the interface has changed',
  'a frame that finds the queue full waits and is sent once there is room',
  'a window closes while a frame waits for room in the queue',
  'a wheel listener does not keep the scroller held once the fingers are lifted',
  'native Input and TextArea retain selection and history across typing frames',
]);

test('only a program that opens a window asks the desktop whether it is dark', { skip: process.platform !== 'linux' && 'Linux only' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'lapis-bus-')), path = join(dir, 'bus');
  let asked = 0;
  const bus = createServer(socket => { asked++; socket.on('error', () => {}); socket.destroy(); });
  await new Promise(done => bus.listen(path, done));
  // A display that is named and does not exist: a program that wants a window goes on without one.
  const desktop = { DBUS_SESSION_BUS_ADDRESS: 'unix:path=' + path, LITH_LINUX_DISPLAY: 'x11', DISPLAY: 'unix/' + join(dir, 'none') + ':0', WAYLAND_DISPLAY: undefined };
  const connections = async (name, env) => {
    asked = 0;
    assert.equal((await run([name], { ...desktop, ...env })).stdout, 'passed ' + name + '\n');
    return asked;
  };
  try {
    const vsync = 'a window at rest that is woken lays out, though nothing in the interface has changed';
    assert.equal(await connections('renderNativeTest drives production layout, hit testing, input and disposal', { LITH_UI_WINDOW: undefined }), 0);
    assert.equal(await connections(vsync, { LITH_UI_WINDOW: '0' }), 0);
    assert.equal(await connections(vsync, { LITH_UI_WINDOW: undefined }), 1);
  } finally {
    bus.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
