import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadNative } from './load-native.mjs';
import { created } from './native-double.mjs';

const { NativeWindowSession, getNativeSession, disposeNativeSession } = await loadNative();
const { NativeHost } = await import("../../dist/host/native/adapter.js");
const { ImageBook } = await import('../../dist/host/resources/image.js');
const { newEvent, eventType } = await import("../../dist/host/protocol/dispatch.js");
const D = await import('../../dist/host/native/session.js');
const I = await import('../../dist/host/input/input.js');

function liveHandles(session) {
  return [session.elementsBySlot, session.listenersBySlot,
    session.attrsBySlot, session.textFieldsBySlot, session.imageSourcesBySlot].reduce((n, table) => n + table.filter(Boolean).length, 0);
}

test('session subtree unmount under allocation pressure releases every live handle and reuses dense slots', () => {
  const session = getNativeSession(), baseline = liveHandles(session), native = session.compositor;
  const handlers = session.listenersBySlot, elements = session.elementsBySlot;
  for (let round = 0; round < 512; round++) {
    const root = D.createElement(1), child = D.createElement(3), slot = child & 0xffffff;
    D.insert(root, child, 0);
    const payload = Array.from({ length: 2048 }, (_, i) => ({ i, round }));
    const host = new NativeHost(root);
    host.listen(child, "click", () => payload.length);
    D.setAttribute(child, 'data-payload', String(round));
    assert.equal(session.elementsBySlot[slot].node, child);
    assert.equal(session.listenersBySlot[slot].mask, 1);
    const unsubscribe = I.registerTextField(child, { key: () => true, pointer: () => true, ime() {} });
    const state = I.inputState(); state.focus = child; I.pointerTrack(1).capture = child;
    state.layer = child; state.upper = root;
    assert.equal(liveHandles(session), baseline + 4);
    D.remove(root);
    unsubscribe(); host.dispose();
    assert.equal(liveHandles(session), baseline);
    assert.equal(native.liveCount(), 0);
    assert.equal(state.focus, 0); assert.equal(I.pointerTrack(1).capture, 0); assert.equal(state.layer, 0); assert.equal(state.upper, 0); assert.equal('layers' in state, false);
    assert.equal(session.listenersBySlot, handlers); assert.equal(session.elementsBySlot, elements);
    assert.ok(handlers.length <= 3);
  }
  session.classes.set('x', 1); session.imageCache.set('x', 1);
  const stop = I.watchFocus(() => {});
  disposeNativeSession();
  assert.equal(liveHandles(session), 0); assert.equal(session.classes.size + session.imageCache.size, 0);
  assert.equal(session.focusObservers.size, 0); assert.equal(handlers.length + elements.length, 0);
  assert.throws(() => session.compositor, /disposed/);
  const next = getNativeSession(), cb = () => {};
  next.focusObservers.add(cb); stop(); assert.equal(next.focusObservers.size, 1);
  disposeNativeSession();
});

test('TS bubbling supports replacement, stopPropagation, preventDefault and removal during dispatch', () => {
  const root = D.createElement(1), child = D.createElement(3), calls = [];
  D.insert(root, child, 0);
  const host = new NativeHost(root);
  const old = D.createElement(1), stale = host.element(old);
  D.remove(old);
  const fresh = D.createElement(1), handler = () => calls.push('fresh');
  assert.equal(old & 0xffffff, fresh & 0xffffff);
  host.listen(fresh, 'click', handler);
  stale.removeEventListener('click', handler);
  stale.addEventListener('click', () => assert.fail('stale listener'));
  I.dispatchEvent(0, newEvent(0, fresh, 0, 0), false);
  assert.deepEqual(calls.splice(0), ['fresh']);
  D.remove(fresh);
  host.listen(root, 'click', e => calls.push(['root', e.currentTarget.node]));
  const replaced = () => assert.fail('replaced handler');
  host.listen(child, 'click', replaced);
  host.unlisten(child, 'click', replaced);
  const prevent = e => { calls.push(['child', e.currentTarget.node]); e.preventDefault(); };
  host.listen(child, 'click', prevent);
  assert.equal(I.dispatchEvent(0, newEvent(0, child, 0, 0), false), false);
  assert.deepEqual(calls, [['child', child], ['root', root]]);
  calls.length = 0;
  host.unlisten(child, 'click', prevent);
  const stop = e => e.stopPropagation();
  host.listen(child, 'click', stop);
  I.dispatchEvent(0, newEvent(0, child, 0, 0), false); assert.deepEqual(calls, []);
  host.unlisten(child, 'click', stop);
  host.listen(child, 'click', () => D.remove(root));
  I.dispatchEvent(0, newEvent(0, child, 0, 0), false); assert.deepEqual(calls, []);
  assert.equal(liveHandles(getNativeSession()), 0);
  disposeNativeSession();
});

test('a mount reaches the compositor in one packet, whatever its size', () => {
  const root = D.createElement(1), host = new NativeHost(root), native = getNativeSession().handleHost, flush = native.flushChunk;
  let packets = 0;
  native.flushChunk = function (...args) { packets++; return flush.apply(this, args); };
  const end = host.createMarker(), rows = [];
  host.insert(root, end, null);
  for (let i = 0; i < 100; i++) {
    const row = host.createElement('view'), label = host.createText('row');
    host.setAttribute(row, 'disabled', '');
    host.setStyleValue(row, 'width', i);
    host.insert(row, label, null);
    native.expectedAnchors.push(undefined, end);
    host.insert(root, row, end);
    assert.equal(host.connected(label), true); // reads see what still waits
    rows.push(row);
  }
  native.expectedAnchors.unshift(undefined);
  assert.equal(packets, 0);
  assert.deepEqual(host.children(root), [...rows, end]);
  assert.equal(packets, 1);
  // A call about a node that waits sends it first: what is written later wins.
  host.setStyleValue(rows[0], 'width', 7);
  host.setAttribute(rows[1], 'disabled', null);
  assert.equal(packets, 1);
  host.setAttribute(rows[0], 'disabled', null);
  assert.equal(packets, 2);
  D.remove(root); host.dispose(); disposeNativeSession();
});

test('each rectangle reads both axes of a single presentation', () => {
  const root = D.createElement(1), host = new NativeHost(root), native = getNativeSession().handleHost;
  let frame = 0;
  native.inlineRects = () => [];
  native.nodeBox = () => 10;
  native.anchoredAt = () => ++frame;
  native.anchoredPosition = () => [++frame, frame];
  const box = host.measure(root);
  assert.deepEqual([box.x, box.y], [1, 1]);
  native.inlineRects = () => [2, 3, 10, 12];
  const [span] = host.clientRects(root);
  assert.deepEqual([span.x, span.y], [4, 5]);
  D.remove(root); host.dispose(); disposeNativeSession();
});

test('separate sessions never share a node slot or cached references', () => {
  const a = new NativeWindowSession(), b = new NativeWindowSession();
  a.listenersBySlot[1] = [() => {}]; a.classes.set('a', 1);
  assert.equal(liveHandles(b), 0); assert.equal(b.classes.size, 0);
  a.dispose(); b.dispose(); assert.equal(liveHandles(a) + liveHandles(b), 0);
});

test('focus transitions bubble in TS and removing the last handler clears its mask', () => {
  const root = D.createElement(1), a = D.createElement(3), b = D.createElement(3), calls = [];
  D.insert(root, a, 0); D.insert(root, b, 0);
  const host = new NativeHost(root);
  const enter = e => calls.push(['in', e.target.node]), leave = e => calls.push(['out', e.target.node]);
  host.listen(root, 'focusin', enter);
  host.listen(root, 'focusout', leave);
  I.focusNode(a, true); I.focusNode(b, false);
  assert.deepEqual(calls, [['in', a], ['out', a], ['in', b]]);
  assert.equal(I.activeElement(), b);
  assert.equal(getNativeSession().compositor.row(root).mask, (1 << 13) | (1 << 14));
  host.unlisten(root, 'focusin', enter); host.unlisten(root, 'focusout', leave);
  assert.equal(I.hasHandler(root, 13), false);
  assert.equal(getNativeSession().compositor.row(root).mask, 0);
  assert.equal(getNativeSession().listenersBySlot[root & 0xffffff], undefined);
  D.remove(root); assert.equal(I.activeElement(), 0);
  disposeNativeSession();
});

test('removal releases image bookkeeping and invalid handles do not allocate slots', () => {
  const session = getNativeSession(), root = D.createElement(1), node = D.createElement(1);
  D.insert(root, node, 0); D.setAttribute(node, 'src', 'asset.png');
  session.images = new ImageBook();
  session.images.users.set('asset.png', new Set([node]));
  session.images.shown.set('asset.png', 'asset@2x.png');
  session.images.revisions.set('asset.png', '1');
  session.imageCache.set('asset@2x.png', 42);
  session.imageSourcesBySlot[node & 0xffffff] = 'asset.png';
  D.setAttribute(node, 'src', 'not-loaded-yet.png');
  D.remove(root);
  assert.equal(session.images.users.size + session.images.shown.size + session.images.revisions.size + session.imageCache.size, 0);
  const size = session.listenersBySlot.length;
  session.clearNode(-1); assert.equal(session.listenersBySlot.length, size);
  disposeNativeSession();
});


test('disposing from a focus handler ends dispatch without recreating a compositor', () => {
  const session = getNativeSession(), root = D.createElement(1), node = D.createElement(3);
  D.insert(root, node, 0);
  const host = new NativeHost(root);
  host.listen(node, 'focus', () => disposeNativeSession());
  host.listen(root, 'focusin', () => assert.fail('dispatch continued after disposal'));
  const before = created.length;
  I.focusNode(node, true);
  assert.equal(session.disposed, true); assert.equal(session.focusDepth, 0);
  assert.equal(created.length, before); assert.equal(liveHandles(session), 0);
});

test('node and event tables allocate dense slots before indexed access', () => {
  const session = getNativeSession(), node = D.createElement(1);
  const tables = [session.elementsBySlot, session.listenersBySlot,
    session.attrsBySlot, session.textFieldsBySlot, session.imageSourcesBySlot];
  for (const table of tables) {
    assert.equal(table.length, (node & 0xffffff) + 1);
    for (let i = 0; i < table.length; i++) assert.equal(Object.hasOwn(table, i), true);
  }
  const host = new NativeHost(node);
  host.listen(node, 'error', () => {});
  const handlers = session.listenersBySlot[node & 0xffffff];
  host.listen(node, 'pointercancel', () => {}); // PointerCancel follows Error.
  assert.equal(handlers.size, 2);
  assert.equal(session.compositor.row(node).mask, (1 << 17) | (1 << 18));
  for (let i = 0; i < 19; i++) assert.equal(handlers.get(eventType(i))?.length ?? 0, i >= 17 ? 1 : 0);
  D.remove(node);
  assert.equal(liveHandles(session), 0);
  disposeNativeSession();
});

test('an overflowing scroll is a Tab stop when its only button is hidden or blocked', t => {
  const root = D.createElement(1), host = new NativeHost(root), native = getNativeSession().compositor;
  t.after(() => { host.dispose(); disposeNativeSession(); });
  const scroll = D.createElement(1), hidden = D.createElement(1), visible = D.createElement(1);
  D.insert(root, scroll, 0); D.insert(scroll, hidden, 0);
  D.setAttribute(hidden, 'tabindex', '0');
  native.inlineClipped = () => false;
  native.styleField = (n, k) => Number((n === scroll && k === 30) || (n === hidden && k === 128));
  native.scrollLimit = (n, axis) => n === scroll && axis === 1 ? 100 : 0;
  assert.deepEqual(I.tabOrder(root), [scroll]);
  D.insert(hidden, visible, 0);
  D.setAttribute(visible, 'tabindex', '0');
  assert.deepEqual(I.tabOrder(root), [visible], 'a descendant restored visibility');
  host.setInert(visible, true);
  assert.deepEqual(I.tabOrder(root), [scroll]);
});

test('Tab traversal checks ancestors once regardless of the size of the leaving branch', t => {
  const root = D.createElement(1), host = new NativeHost(root), native = getNativeSession().compositor;
  t.after(() => { host.dispose(); disposeNativeSession(); });
  native.inlineClipped = () => false;
  native.styleField = () => 0;
  native.setHitMode = () => {};
  const staying = [];
  for (let i = 0; i < 80; i++) {
    const leaving = D.createElement(1), live = D.createElement(1);
    D.insert(root, leaving, 0); D.insert(root, live, 0);
    D.setAttribute(leaving, 'tabindex', '0'); D.setAttribute(live, 'tabindex', '0');
    host.startExit(leaving, 'sync');
    staying.push(live);
  }
  let checks = 0;
  const valid = native.valid.bind(native);
  native.valid = n => { checks++; return valid(n); };
  assert.deepEqual(I.tabOrder(root), staying);
  assert.ok(checks < 50 * staying.length, 'handle checks: ' + checks);
});

test('mounted markers share the native sibling chain and stay out of visual children', t => {
  const root = D.createElement(D.VIEW), host = new NativeHost(root);
  t.after(() => { host.dispose(); disposeNativeSession(); });
  const a = D.createElement(D.VIEW), b = D.createElement(D.VIEW), marker = host.createMarker();
  assert.ok(marker > 0 && D.isValid(marker));
  assert.equal(D.kindOf(marker), D.MARKER);
  host.insert(root, marker, null);
  const tree = getNativeSession().compositor;
  tree.expectedAnchors.push(marker, marker, a, marker);
  host.insert(root, a, marker);
  host.insert(root, b, marker);
  assert.equal(D.parentOf(marker), root);
  assert.equal(host.next(b), marker);
  assert.equal(D.nextSiblingOf(b), 0);
  host.insert(root, marker, a);
  assert.deepEqual(host.children(root), [marker, a, b]);
  assert.deepEqual(host.semanticChildren(root), [a, b]);
  assert.equal(D.firstChildOf(root), a);
  host.insert(root, b, marker);
  assert.deepEqual(host.children(root), [b, marker, a]);
  assert.equal(D.nextSiblingOf(b), a);
  assert.deepEqual(tree.expectedAnchors, []);
  assert.throws(() => host.insert(marker, a, null), /cannot contain children/);
  host.remove(root);
  assert.equal(D.isValid(marker), false);
  assert.equal(liveHandles(getNativeSession()), 0);
});

test('an initially empty Show keeps its mount container as the surface root', async t => {
  const { rootNode } = await import('../../dist/native.js');
  const { Show } = await import('../../dist/runtime/control.js');
  t.after(() => disposeNativeSession());
  const root = rootNode(() => Show({ when: false, children: 'later' }));
  assert.equal(D.kindOf(root), D.VIEW);
  assert.equal(D.firstChildOf(root), 0);
  const marker = getNativeSession().compositor.firstChild(root);
  assert.equal(D.kindOf(marker), D.MARKER);
  assert.equal(D.parentOf(marker), root);
});

test('static selection excludes EditableSurfaceSession / TextField subtrees and clears when a field gains focus', async t => {
  const S = await import('../../dist/host/input/selection.js');
  const root = D.createElement(D.VIEW), host = new NativeHost(root), native = getNativeSession().compositor;
  t.after(() => { host.dispose(); disposeNativeSession(); });
  native.userSelectOf = () => 0;
  native.textRuns = () => [];
  native.textParagraph = () => 'hello world';
  I.inputState().root = root;

  const para = D.createElement(2), staticLeaf = D.createElement(4);
  D.insert(root, para, 0); D.insert(para, staticLeaf, 0);

  const surfaceRoot = D.createElement(D.VIEW), surfacePara = D.createElement(2), surfaceLeaf = D.createElement(4);
  const island = D.createElement(D.VIEW), islandPara = D.createElement(2), islandLeaf = D.createElement(4);
  D.setAttribute(surfaceRoot, 'tabindex', '0');
  D.insert(root, surfaceRoot, 0);
  D.insert(surfaceRoot, surfacePara, 0); D.insert(surfacePara, surfaceLeaf, 0);
  D.insert(surfaceRoot, island, 0); D.insert(island, islandPara, 0); D.insert(islandPara, islandLeaf, 0);

  const stopField = I.registerTextField(surfaceRoot, { key: () => false, pointer: () => true, ime() {} });
  const stopIsland = I.registerInteractive(island);
  native.styleField = () => 0;
  native.inlineClipped = () => false;

  assert.equal(S.selectable(staticLeaf), true);
  assert.equal(S.leafOf(para), staticLeaf);
  assert.equal(S.selectable(surfaceLeaf), false, 'EditableSurfaceSession leaf is excluded from static selection');
  assert.equal(S.leafOf(surfacePara), 0);
  assert.equal(S.selectable(islandLeaf), false, 'interactive island inside EditableSurfaceSession is excluded from static selection');

  S.selectRange(staticLeaf, 0, staticLeaf, 5);
  assert.equal(S.getSelection().isCollapsed, false);
  I.focusNode(surfaceRoot, false);
  assert.equal(S.getSelection().isCollapsed, true, 'focusing a EditableSurfaceSession clears static selection');

  stopIsland(); stopField();
});

test('TouchSelection drives editable TextField long-press word selection, handle drag, and Cut/Copy/Paste/SelectAll bar', async t => {
  const S = await import('../../dist/host/input/selection.js');
  const { TouchSelection } = await import('../../dist/host/input/touch-selection.js');
  const root = D.createElement(D.VIEW), host = new NativeHost(root), native = getNativeSession().compositor;
  t.after(() => { host.dispose(); disposeNativeSession(); });

  const styles = new Map();
  const widths = new Map(), xs = new Map();
  const origFlush = native.flushChunk.bind(native);
  const { calls } = await import('./native-double.mjs');
  native.flushChunk = (id, index, last) => {
    const from = calls.length;
    origFlush(id, index, last);
    for (let i = from; i < calls.length; i++) {
      const row = calls[i];
      if (row[0] === 'style') {
        let m = styles.get(row[1]);
        if (!m) styles.set(row[1], m = new Map());
        m.set(row[2], row[4]);
      }
    }
  };
  const syncStyles = () => { void getNativeSession().compositor; };
  native.userSelectOf = () => 0;
  native.systemLanguage = () => 'en-US';
  native.setHitMode = () => {};
  native.themeColor = () => 0x112233ff;
  native.isDark = () => false;
  native.inlineClipped = () => false;
  native.scrollTarget = () => 0;
  native.gestureCtl = () => {};
  native.uxCapabilities = () => 0;
  native.styleField = (node, field) => {
    syncStyles();
    return field === 1 ? (styles.get(node)?.get(27) ?? 0) : 0;
  };
  native.nodeBox = (node, k) => k === 0 ? (xs.get(node) ?? 0) : k === 2 ? (widths.get(node) ?? 200) : k === 3 ? 48 : 0;
  native.anchoredPosition = node => [xs.get(node) ?? 0, 100];

  const ins = I.inputState();
  ins.root = root; ins.width = 360; ins.height = 640;

  const field = D.createElement(D.VIEW), leaf = D.createElement(4);
  D.setAttribute(field, 'tabindex', '0');
  D.insert(root, field, 0); D.insert(field, leaf, 0);

  const events = [];
  let sel = [0, 0], readOnly = false;
  const unregister = I.registerTextField(field, {
    key: () => false,
    pointer: (kind, _x, _y, detail) => {
      events.push(['pointer', kind, detail]);
      if (kind === 0 && detail === 2) sel = [6, 10];
      return true;
    },
    ime() {},
    touch: {
      state: () => ({
        key: `${sel[0]}:${sel[1]}:${readOnly}`,
        collapsed: sel[0] === sel[1],
        readOnly,
        password: false,
        all: sel[0] === 0 && sel[1] === 16,
        start: { x: 40 + sel[0] * 8, y: 120, height: 20 },
        end: { x: 40 + sel[1] * 8, y: 120, height: 20 },
        startNode: leaf,
        endNode: leaf,
      }),
      beginWord: () => { events.push(['beginWord']); },
      beginHandle: part => { events.push(['beginHandle', part]); },
      dragTo: (x, _y, word) => {
        events.push(['dragTo', Math.round(x), word]);
        sel = [sel[0], Math.max(sel[0] + 1, Math.min(16, Math.round((x - 40) / 8)))];
      },
      action: kind => {
        events.push(['action', kind]);
        if (kind === 'all') sel = [0, 16];
        else if (kind === 'cut' || kind === 'paste') sel = [6, 6];
      },
    },
  });

  const touch = S.selection().touch = new TouchSelection();
  let canceled = false;
  assert.equal(touch.down(1, 95, 130, true), false);
  touch.arm(1, 7, field, 95, 130, () => { canceled = true; });
  await new Promise(r => setTimeout(r, 540));
  assert.equal(canceled, false, 'the frame after the timer may still bring a move');
  getNativeSession().inputAsked();
  getNativeSession().inputRead();

  assert.equal(canceled, true, 'raw press canceled on long press');
  assert.equal(I.activeElement(), field, 'field focused on long press');
  assert.deepEqual(sel, [6, 10], 'word selected via granularity 2');
  assert.deepEqual(events, [['pointer', 0, 2], ['pointer', 2, 0], ['beginWord']]);
  touch.end(1, false);

  // Lay out the overlay (2 passes so phase 1 -> phase 2).
  assert.equal(touch.update(), true);
  const overlayRoot = D.firstChildOf(I.upperLayer());
  const startBox = D.firstChildOf(overlayRoot), endBox = D.nextSiblingOf(startBox), barBox = D.nextSiblingOf(endBox);
  const barButtons = () => {
    const out = [];
    let x = 0;
    for (let c = D.firstChildOf(barBox); c !== 0; c = D.nextSiblingOf(c)) {
      const visible = native.styleField(c, 1) !== 2;
      if (D.getAttribute(c, 'role') === 'button' && visible) {
        xs.set(c, x); widths.set(c, 60); x += 60;
        out.push(c);
      } else if (visible) {
        xs.set(c, x); widths.set(c, 1); x += 1;
      }
    }
    widths.set(barBox, x);
    return out;
  };
  assert.equal(barButtons().length, 4, 'Cut, Copy, Paste, Select all are all shown');
  touch.update();

  // Read-only hides Cut and Paste, leaving Copy and Select all.
  readOnly = true;
  touch.update();
  assert.equal(barButtons().length, 2, 'readOnly shows only Copy and Select all');
  readOnly = false;
  touch.update();
  assert.equal(barButtons().length, 4);
  touch.update();

  // Drag the end teardrop handle.
  events.length = 0;
  const endX = 40 + 10 * 8 + 11, endY = 120 + 20 + 11;
  assert.equal(touch.down(2, endX, endY, true), true);
  touch.move(2, endX + 32, endY);
  touch.end(2, false);
  assert.equal(events[0][0], 'beginHandle');
  assert.equal(events[0][1], 'end');
  assert.equal(events[1][0], 'dragTo');
  assert.equal(sel[1] > 10, true, 'end handle extended selection');

  // Tap Select all (last button in bar), then Cut (first button in bar).
  touch.update(); barButtons(); touch.update(); syncStyles();
  const barX = styles.get(barBox).get(2), barY = styles.get(barBox).get(3);
  assert.equal(touch.down(3, barX + widths.get(barBox) - 10, barY + 20, true), true);
  touch.end(3, false);
  assert.deepEqual(sel, [0, 16], 'Select all selected whole field');
  touch.update();
  assert.equal(barButtons().length, 3, 'Select all hidden once everything is selected');
  touch.update(); syncStyles();

  const barX2 = styles.get(barBox).get(2), barY2 = styles.get(barBox).get(3);
  assert.equal(touch.down(4, barX2 + 10, barY2 + 20, true), true);
  touch.end(4, false);
  assert.deepEqual(sel, [6, 6], 'Cut collapsed selection');
  touch.update();
  assert.equal(native.styleField(startBox, 1), 2, 'handles hidden once selection collapses');

  unregister();
});
