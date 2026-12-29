// @lith-internals
import test from 'node:test';
import assert from 'node:assert/strict';
import { View, Scroll, drag, swipe, pinch, press } from '../../dist/index.js';
import { motionValue } from '../../dist/motion.js';
import { renderTest } from '../../dist/testing.js';
import { scope } from '../../dist/signals/index.js';
import { hubOf, dragDecision } from '../../dist/interaction/gestures.js';
import { readFileSync } from 'node:fs';

test('click, double press, long press, motion and cancellation arbitration (press())', () => {
  const log = [];
  const t = renderTest(() => View({ onClick: () => log.push('tap'), use: [press({ onDoublePress: () => log.push('double'), onLongPress: () => log.push('long') })] }));
  const n = t.find('view');
  n.click(); t.advance(200); n.click(); n.element.host.fire(n.element.id, 'dblclick');
  assert.deepEqual(log, ['tap', 'tap', 'double']);
  n.pointer('pointerdown', 0, 0); t.advance(500); n.pointer('pointerup', 0, 0);
  assert.equal(log.at(-1), 'long');
  assert.equal(hubOf(n.element).longPointer, undefined);
  n.pointer('pointerdown', 0, 0); n.pointer('pointermove', 20, 0); t.advance(500); n.pointer('pointerup', 20, 0);
  assert.equal(log.length, 4);
  n.pointer('pointerdown', 0, 0); n.pointer('pointercancel', 0, 0); t.advance(1000);
  assert.equal(log.length, 4);
  t.dispose();
});

test('unified drag threshold, axis, local offsetX/Y, pointerTypes filter, capture, and hybrid MotionValue + onMove', () => {
  const log = [], states = [];
  const mx = motionValue(0);
  const t = renderTest(() => Scroll({
    onPointerMove: () => log.push('scroll'),
    children: View({
      id: 'box',
      use: [
        drag({
          x: mx,
          axis: 'x',
          threshold: 10,
          pointerTypes: ['mouse', 'pen'],
          onStart: s => states.push(s),
          onMove: s => states.push(s),
          onEnd: s => states.push(s),
        }),
        swipe({ pointerTypes: ['mouse', 'pen'], onSwipe: () => assert.fail('drag won') }),
      ],
    }),
  }));
  const n = t.find('view', { id: 'box' });
  t.setSize(n.element, 100, 50);
  // Ignored device type ('touch' filtered out by pointerTypes)
  n.pointer('pointerdown', 0, 0, 2, 'touch');
  n.pointer('pointermove', 30, 0, 2, 'touch');
  n.pointer('pointerup', 30, 0, 2, 'touch');
  assert.equal(states.length, 0);
  log.length = 0;

  n.pointer('pointermove', 5, 5);
  n.pointer('pointerdown', 0, 0);
  n.pointer('pointerdown', 0, 0);
  n.pointer('pointermove', 0, 20);
  assert.deepEqual(log, ['scroll', 'scroll']);
  // (the compositor's rule, test/fixtures/gesture-cases.json): vertical travel past the threshold first means this
  // press is not an x drag, even if it turns horizontal later
  n.pointer('pointermove', 25, 15);
  assert.equal(states.length, 0);
  n.pointer('pointerup', 25, 15);
  log.length = 0;
  n.pointer('pointerdown', 0, 0);
  n.pointer('pointermove', 0, 5);
  assert.deepEqual(log, ['scroll']);
  t.advance(20);
  n.pointer('pointermove', 20, 5);
  assert.equal(n.element.hasPointerCapture(1), true);
  assert.equal(states[0].first, true);
  assert.equal(states[1].vx, 1);
  assert.equal(states[1].offsetX, 20);
  assert.equal(states[1].deltaX, 20);
  assert.equal(mx.get(), 20);
  n.pointer('pointerup', 40, 5);
  assert.equal(states.at(-1).last, true);
  assert.equal(n.element.hasPointerCapture(1), false);
  assert.equal(log.length, 1);
  t.dispose();
});

// The table the compositor runs too (crates/lapis/src/gesture_tests.rs drag_recognition_matches_the_shared_table).
const gestureCases = JSON.parse(readFileSync(new URL('../fixtures/gesture-cases.json', import.meta.url), 'utf8')).cases;
test('drag recognition matches the shared T0 / TS table', () => {
  assert.ok(gestureCases.length >= 40);
  for (const [k, c] of gestureCases.entries()) {
    const axis = c.axis === 'both' ? undefined : c.axis;
    assert.equal(dragDecision(axis, c.threshold, c.dx, c.dy), c.expect, `case ${k} (the pure rule)`);
    // The script recognizer itself: one move decides, a later dominant move tells waiting from rejected.
    let started = 0;
    const t = renderTest(() => View({ use: drag({ axis, threshold: c.threshold, directionLock: c.directionLock, onStart: () => started++ }) }));
    const n = t.find('view');
    n.pointer('pointerdown', 0, 0);
    n.pointer('pointermove', c.dx, c.dy);
    let got = started > 0 ? 'accept' : undefined;
    if (got === undefined) {
      n.pointer('pointermove', axis === 'y' ? c.dx : 200, axis === 'y' ? 200 : c.dy);
      got = started > 0 ? 'wait' : 'reject';
    }
    n.pointer('pointerup', 0, 0);
    assert.equal(got, c.expect, `case ${k}: ${JSON.stringify(c)}`);
    t.dispose();
  }
});

test('a cancelled pinch puts scale and rotation back where it started (as on the compositor)', () => {
  const scale = motionValue(1.5), rotate = motionValue(10);
  const t = renderTest(() => View({ use: [pinch({ scale, rotate })] }));
  const n = t.find('view');
  n.pointer('pointerdown', 0, 0, 1, 'touch');
  n.pointer('pointerdown', 10, 0, 2, 'touch');
  n.pointer('pointermove', 0, 20, 2, 'touch');
  assert.equal(scale.get(), 3);
  assert.equal(Math.round(rotate.get()), 100);
  n.pointer('pointercancel', 0, 20, 2, 'touch');
  assert.deepEqual([scale.get(), rotate.get()], [1.5, 10]);
  t.dispose();
});

test('swipe direction filter, velocity check, cancel, defaults and independent y drag', () => {
  const calls = [];
  const t = renderTest(() => [
    View({ id: 'a', use: swipe({ direction: 'left', onSwipe: s => calls.push(s.dx) }) }),
    View({ id: 'b', use: drag({ axis: 'y', onMove: s => calls.push(s.dy) }) }),
    View({ id: 'c', use: swipe({ onSwipe: s => calls.push(s.dy) }) }),
  ]);
  const a = t.find('view', { id: 'a' });
  for (const [x, y, cancel] of [[40, 0, false], [-40, 0, true], [-40, 0, false], [0, 40, false]]) {
    a.pointer('pointerdown', 0, 0);
    a.pointer('pointermove', x, y);
    a.pointer(cancel ? 'pointercancel' : 'pointerup', x, y);
  }
  // A swipe held stationary past STALE_MS before release is rejected as a slow hold, not a swipe
  a.pointer('pointerdown', 0, 0);
  a.pointer('pointermove', -50, 0);
  t.advance(250);
  a.pointer('pointerup', -50, 0);
  assert.deepEqual(calls, [-40]);

  const b = t.find('view', { id: 'b' });
  b.pointer('pointerdown', 0, 0);
  b.pointer('pointermove', 0, -20);
  b.pointer('pointerup', 0, -20);
  const c = t.find('view', { id: 'c' });
  c.pointer('pointerdown', 0, 0);
  c.pointer('pointermove', 0, -40);
  c.pointer('pointerup', 0, -40);
  assert.deepEqual(calls, [-40, -20, -40]);
  t.dispose();
});

test('unified pinch: two-finger touch + desktop trackpad wheel-pinch with focal point and MotionValues', () => {
  const pinchLog = [];
  const scaleMv = motionValue(1);
  const t = renderTest(() => View({
    onClick: () => assert.fail('multi pointer swallows click'),
    use: [
      drag({ onMove: () => assert.fail('pinch wins over single drag') }),
      pinch({
        scale: scaleMv,
        min: 0.5,
        max: 4,
        onStart: s => pinchLog.push(['start', s.source, s.scale, s.originX, s.originY]),
        onMove: s => pinchLog.push(['move', s.source, Math.round(s.scale * 100) / 100, Math.round(s.angle), s.originX, s.originY]),
        onEnd: s => pinchLog.push(['end', s.source, s.last]),
      }),
    ],
  }));
  const n = t.find('view');
  // 1. Two-finger touch pinch & rotate
  n.pointer('pointerdown', 0, 0, 1, 'touch');
  n.pointer('pointerdown', 10, 0, 2, 'touch');
  n.pointer('pointermove', 0, 20, 2, 'touch');
  assert.deepEqual(pinchLog[0], ['start', 'touch', 1, 5, 0]);
  assert.deepEqual(pinchLog[1], ['move', 'touch', 2, 90, 0, 10]);
  assert.equal(scaleMv.get(), 2);
  // Lifting finger 2 finishes pinch and ignores lingering finger 1 move (no jump!)
  n.pointer('pointerup', 0, 20, 2, 'touch');
  n.pointer('pointermove', 50, 50, 1, 'touch');
  n.pointer('pointerup', 50, 50, 1, 'touch');
  assert.deepEqual(pinchLog[2], ['end', 'touch', true]);
  assert.equal(pinchLog.length, 3);

  // 2. Desktop trackpad pinch via wheel + ctrlKey (idle timeout end)
  pinchLog.length = 0;
  n.wheel(0, -50, { ctrlKey: true, clientX: 30, clientY: 40, precise: true, phase: 'begin' });
  assert.equal(pinchLog[0][0], 'start');
  assert.equal(pinchLog[0][1], 'trackpad');
  assert.equal(pinchLog[1][0], 'move');
  assert.equal(pinchLog[1][4], 30);
  assert.equal(pinchLog[1][5], 40);
  assert.ok(scaleMv.get() > 2, 'trackpad pinch zoomed in MotionValue');
  t.advance(150);
  assert.deepEqual(pinchLog.at(-1), ['end', 'trackpad', true]);

  // 3. Explicit trackpad phase 'end' closes immediately
  pinchLog.length = 0;
  n.wheel(0, 20, { ctrlKey: true, clientX: 10, clientY: 10, precise: true, phase: 'begin' });
  n.wheel(0, 0, { ctrlKey: true, clientX: 10, clientY: 10, precise: true, phase: 'end' });
  assert.equal(pinchLog.at(-1)[0], 'end');
  t.dispose();

  const multi = renderTest(() => View({ use: [press({ onLongPress: () => assert.fail('multi long') })] }));
  const m = multi.find('view');
  m.pointer('pointerdown', 0, 0, 1); m.pointer('pointerdown', 0, 0, 2);
  multi.advance(600);
  m.pointer('pointerup', 0, 0, 2); m.pointer('pointerup', 0, 0, 1);
  multi.dispose();
});

test('event offsetX/offsetY and WheelEvent precise/phase pass through cleanly; teardown & validation', () => {
  const seen = [];
  const t = renderTest(() => View({
    onPointerDown: e => seen.push(['ptr', e.offsetX, e.offsetY, e.pointerType, e.pressure]),
    onWheel: e => seen.push(['wheel', e.offsetX, e.offsetY, e.precise, e.phase]),
  }));
  const n = t.find('view');
  n.pointer('pointerdown', 12, 34, 1, 'pen', { pressure: 0.75 });
  n.wheel(4, -8, { clientX: 15, clientY: 25, precise: true, phase: 'update' });
  assert.deepEqual(seen, [['ptr', 12, 34, 'pen', 0.75], ['wheel', 15, 25, true, 'update']]);
  t.dispose();

  const t2 = renderTest(() => View({ use: [press({ onLongPress: () => assert.fail() }), drag({ onMove: () => {} })] }));
  const n2 = t2.find('view');
  n2.pointer('pointerdown', 0, 0); n2.pointer('pointermove', 30, 0);
  assert.equal(n2.element.hasPointerCapture(1), true);
  t2.dispose();
  assert.equal(n2.element.hasPointerCapture(1), false);
  t2.advance(900);

  assert.throws(() => drag({}), /drag requires/);
  assert.throws(() => pinch({}), /pinch requires/);
  using s = scope();
  assert.throws(() => s.run(() => drag({ onMove: () => {} })({})), /mounted UI/);
});

test('hybrid drag directionLock, momentum decay, cancel rollback, readonly rejection, and press pointerTypes', () => {
  let x, y;
  const events = [];
  const t = renderTest(() => (x = motionValue(0), y = motionValue(0), View({
    use: [
      drag({
        x, y,
        directionLock: true,
        constraints: { left: -100, right: 100, top: -50, bottom: 50 },
        onStart: s => events.push(['dragStart', s.dx]),
        onEnd: s => events.push(['dragEnd', Math.round(s.dx)]),
        onMove: () => {},
      }),
      press({
        pointerTypes: ['pen'],
        onDoublePress: () => events.push(['dbl']),
        onLongPress: () => events.push(['long']),
      }),
    ],
  })), { motion: 'clock' });
  const n = t.find('view');
  // directionLock locks to X when |dx| >= |dy| and decays on release
  n.pointer('pointerdown', 0, 0);
  t.advance(10);
  n.pointer('pointermove', 30, 4);
  assert.equal(x.get(), 30);
  assert.equal(y.get(), 0);
  n.pointer('pointerup', 30, 4);
  assert.equal(events[0][0], 'dragStart');
  assert.equal(events[1][0], 'dragEnd');
  t.advance(1000);
  assert.ok(x.get() > 30 && x.get() <= 100);

  // pointercancel jumps back to origin
  const originX = x.get();
  n.pointer('pointerdown', 0, 0);
  n.pointer('pointermove', 20, 0);
  assert.notEqual(x.get(), originX);
  n.pointer('pointercancel', 20, 0);
  assert.equal(x.get(), originX);

  // press({ pointerTypes: ['pen'] }) ignores mouse dblclick, accepts pen
  n.element.host.fire(n.element.id, 'dblclick');
  assert.equal(events.some(e => e[0] === 'dbl'), false);
  t.dispose();

  const ro = Object.create(x, { readonly: { value: true } });
  assert.throws(() => drag({ x: ro, onMove: () => {} }), /read-only/);
});

// The two-finger pinch / rotation table the compositor runs too (gesture_tests.rs pinch_rotation_matches_the_shared_table).
const pinchCases = JSON.parse(readFileSync(new URL('../fixtures/gesture-cases.json', import.meta.url), 'utf8')).pinch;
test('two-finger pinch and rotation match the shared T0 / TS table (±180° unwrapping, cancel rolls back)', () => {
  assert.ok(pinchCases.length >= 10);
  for (const c of pinchCases) {
    const scale = motionValue(1), rotate = motionValue(0);
    const t = renderTest(() => View({ use: [pinch({ scale, rotate, min: 0.01, max: 100 })] }));
    const n = t.find('view');
    n.pointer('pointerdown', c.a[0], c.a[1], 1, 'touch');
    n.pointer('pointerdown', c.b[0], c.b[1], 2, 'touch');
    let last = c.b;
    for (const m of c.moves) { last = m; n.pointer('pointermove', m[0], m[1], 2, 'touch'); }
    n.pointer(c.cancel ? 'pointercancel' : 'pointerup', last[0], last[1], 2, 'touch');
    assert.ok(Math.abs(scale.get() - c.scale) < 1e-6, `${c.name}: scale ${scale.get()}`);
    assert.ok(Math.abs(rotate.get() - c.angle) < 1e-6, `${c.name}: angle ${rotate.get()}`);
    t.dispose();
  }
});

// A trackpad pinch arrives as WebKit GestureEvents (Safari, and the native host for macOS magnify / rotate and
// Wayland pinch): cumulative scale and clockwise rotation drive pinch({ scale, rotate }); +15°, +30°, -10° end at +35°.
test('trackpad GestureEvents drive scale and rotate; a cancelled gesture rolls both back', () => {
  const scale = motionValue(1), rotate = motionValue(0), log = [];
  const t = renderTest(() => View({ use: [pinch({ scale, rotate, onMove: s => log.push([Math.round(s.scale * 100) / 100, s.angle, s.source]) })] }));
  const n = t.find('view'), host = n.element.host, id = n.element.id;
  host.gesture(id, 'gesturestart', 1, 0, { clientX: 5, clientY: 5 });
  host.gesture(id, 'gesturechange', 1.2, 15);
  host.gesture(id, 'gesturechange', 1.2, 45);
  host.gesture(id, 'gesturechange', 1.5, 35);
  assert.deepEqual([scale.get(), rotate.get()], [1.5, 35]);
  assert.deepEqual(log.at(-1), [1.5, 35, 'trackpad']);
  // Safari may send the ctrl-wheel of the same pinch: ignored while the GestureEvent pinch runs.
  n.wheel(0, -50, { ctrlKey: true, precise: true, phase: 'update' });
  assert.equal(scale.get(), 1.5);
  host.gesture(id, 'gestureend', 1.5, 35);
  assert.deepEqual([scale.get(), rotate.get()], [1.5, 35]);
  host.gesture(id, 'gesturestart', 1, 0);
  host.gesture(id, 'gesturechange', 2, 90);
  host.gesture(id, 'gestureend', 2, 90, { canceled: true });
  assert.deepEqual([scale.get(), rotate.get()], [1.5, 35], 'back to where the cancelled gesture started');
  t.dispose();
});

test('a release outside before the threshold leaves no stale point or long press', () => {
  const log = [];
  const t = renderTest(() => [
    View({ id: 'box', use: [drag({ onStart: () => log.push('start'), onEnd: () => log.push('end') }), press({ onLongPress: () => log.push('long') })] }),
    View({ id: 'other' }),
  ]);
  const box = t.find('view', { id: 'box' }), other = t.find('view', { id: 'other' });
  // Released elsewhere: the box never hears the pointerup, and a later button-less move starts nothing.
  box.pointer('pointerdown', 0, 0); box.pointer('pointerleave', 0, 0); other.pointer('pointerup', 0, 0);
  t.advance(1000);
  box.pointer('pointermove', 40, 0);
  assert.deepEqual(log, []);
  // Released elsewhere again, then pressed once more: the second press is a fresh one.
  box.pointer('pointerdown', 0, 0); other.pointer('pointerup', 0, 0);
  box.pointer('pointerdown', 100, 0); box.pointer('pointermove', 101, 0);
  assert.deepEqual(log, []);
  box.pointer('pointermove', 140, 0); box.pointer('pointerup', 140, 0);
  assert.deepEqual(log, ['start', 'end']);
  t.dispose();
});

test('a second finger ends the drag where the first one is; a wheel notch is a step', () => {
  const ends = [], scales = [];
  const t = renderTest(() => View({ use: [drag({ onEnd: s => ends.push([s.pointerId, s.clientX, s.canceled]) }),
    pinch({ onMove: s => scales.push(s.scale), onEnd: () => {} })] }));
  const n = t.find('view');
  n.pointer('pointerdown', 0, 0, 1, 'touch'); n.pointer('pointermove', 30, 0, 1, 'touch'); n.pointer('pointerdown', 90, 0, 2, 'touch');
  assert.deepEqual(ends, [[1, 30, true]]);
  n.pointer('pointerup', 30, 0, 1, 'touch'); n.pointer('pointerup', 90, 0, 2, 'touch');
  scales.length = 0;
  n.element.host.wheel(n.element.id, 0, 100, { ctrlKey: true });
  assert.ok(Math.abs(scales[0] - Math.exp(-0.2)) < 1e-9, String(scales));
  t.dispose();
});
