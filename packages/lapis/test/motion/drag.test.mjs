// TS side of gesture binding.
// - The release target (releasePlan) and the drag constraint (constrain) use the same formulas as Binding::plan / constrain in crates/lapis/src/gesture.rs (same vectors);
// - GestureFlag matches wire.rs; dragFlags / dragParams encode the drag* props of motion.* into BindGesture parameters;
// - Hosts without a compositor (Web, test host) fall back to GestureHub recognition in gestures.ts: threshold, axis, elastic constraint, release snap, onStart / onEnd, two-finger pinch writing scale / rotate;
// - Hosts with a compositor: bindDrag sends BindGesture once; afterwards TS receives only GestureStart / GestureEnd (dispatchGestureEvent feeds the common DragState).
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as wire from '../../../../tools/lapis/ui-wire.mjs';
import {View} from '../../dist/index.js';
import {drag, pinch} from '../../dist/interaction/gestures.js';
import {motionValue} from '../../dist/motion/values.js';
import {renderTest} from '../../dist/testing.js';
import {GestureFlag, releasePlan, constrain, dragFlags, dragParams, decayRest, bindDrag, bindPinch, dispatchGestureEvent, nativeGestureNodes} from '../../dist/interaction/drag.js';
const MOUSE = {id: 1, type: 'mouse'};

test('GestureFlag matches crates/lapis/src/wire.rs', () => {
  const flags = wire.members('GestureFlag');
  assert.deepEqual({...GestureFlag}, flags);
});

test('release plans match gesture.rs (snap by projected inertia, origin, edges, momentum)', () => {
  const F = GestureFlag, f = 0.135;
  // drawer: [100, 500], snap points 100 / 300 / 500
  assert.deepEqual(releasePlan(F.Momentum, 100, 500, [100, 300, 500], f, 380, 0), {kind: 1, target: 300, velocity: 0});
  assert.deepEqual(releasePlan(F.Momentum, 100, 500, [100, 300, 500], f, 420, 0), {kind: 1, target: 500, velocity: 0});
  assert.deepEqual(releasePlan(F.Momentum, 100, 500, [100, 300, 500], f, 380, -1500), {kind: 1, target: 100, velocity: -1500});
  assert.deepEqual(releasePlan(F.SnapToOrigin | F.Momentum, NaN, NaN, [], f, 42, 900), {kind: 1, target: 0, velocity: 900});
  assert.deepEqual(releasePlan(F.Momentum, -240, 0, [], f, 12, 300), {kind: 1, target: 0, velocity: 300});
  assert.equal(releasePlan(F.Momentum, -240, 0, [], f, -100, -100).kind, 2);
  assert.deepEqual(releasePlan(F.Momentum, -240, 0, [], f, -100, -2000), {kind: 1, target: -240, velocity: -2000});
  assert.equal(releasePlan(0, NaN, NaN, [], f, 5, 800).kind, 0);
  assert.equal(releasePlan(F.Momentum, -240, 0, [], f, -100, 4).kind, 0);
  assert.equal(decayRest(0, 1000, f, 5), (5 - 1000) / Math.log(f));
  assert.equal(constrain(140, 0, 100, 0.5), 120);
  assert.equal(constrain(-40, 0, 100, 0.5), -20);
  assert.equal(constrain(140, 0, 100, 0), 100);
  assert.equal(constrain(-1e6, NaN, NaN, 0), -1e6);
});

test('drag props encode into BindGesture parameters', () => {
  const F = GestureFlag;
  assert.equal(dragFlags({}), F.Momentum | F.Elastic);
  assert.equal(dragFlags({axis: 'x', momentum: false, elastic: false, directionLock: true, snapToOrigin: true, listener: false}), F.AxisX | F.DirectionLock | F.SnapToOrigin | F.Disarmed);
  const p = dragParams({constraints: {left: -240, right: 0}, elastic: 0.2, threshold: 4, transition: {stiffness: 300, damping: 30, timeConstant: 500}});
  assert.deepEqual(p.slice(0, 4), [4, 0.2, -240, 0]);
  assert.ok(Number.isNaN(p[4]) && Number.isNaN(p[5]) && Number.isNaN(p[6]));
  assert.equal(p[8], Math.exp(-2));
  assert.deepEqual(p.slice(9), [300, 30, 1]);
  const d = dragParams({});
  assert.deepEqual([d[0], d[1], d[8], d[9], d[10], d[11]], [8, 0.5, 0, 400, 40, 1]);
});

test('script hosts recognize the drag on pointer events: threshold, axis, elastic edge, snap on release', () => {
  const log = [];
  let x;
  // create the value after renderTest has set the virtual clock (a script value fixes its clock at creation)
  const t = renderTest(() => (x = motionValue(0), View({use: drag({x, axis: 'x', constraints: {left: -240, right: 0}, elastic: 0.5, snapTo: [0, -80], momentum: false,
    onStart: s => log.push(['start', s.dx]), onEnd: s => log.push(['end', Math.round(s.dx)])})})), {motion: 'clock'});
  const n = t.find('view');
  n.pointer('pointerdown', 100, 10);
  n.pointer('pointermove', 95, 10);
  assert.equal(x.get(), 0, 'under the threshold');
  n.pointer('pointermove', 100, 40);
  assert.equal(x.get(), 0, 'vertical: a horizontal drag gives up');
  n.pointer('pointerup', 100, 40);
  n.pointer('pointerdown', 100, 10);
  n.pointer('pointermove', 40, 12);
  assert.equal(x.get(), -60);
  assert.equal(n.element.hasPointerCapture(1), true);
  n.pointer('pointermove', 20, 12);
  assert.equal(x.get(), -80);
  // past the right edge: elasticity 0.5
  n.pointer('pointermove', 140, 12);
  assert.equal(x.get(), 20);
  n.pointer('pointermove', 30, 12);
  n.pointer('pointerup', 30, 12);
  assert.equal(n.element.hasPointerCapture(1), false);
  t.advance(2000);
  assert.equal(x.get(), -80, 'snapped to the nearest snap point');
  assert.deepEqual(log, [['start', -60], ['end', -70]]);
  t.dispose();
});

test('script pinch writes scale and rotate from two pointers', () => {
  const s = motionValue(1), r = motionValue(0);
  const t = renderTest(() => View({use: pinch({scale: s, rotate: r, min: 0.5, max: 3})}));
  const n = t.find('view');
  n.pointer('pointerdown', 0, 0, 1);
  n.pointer('pointerdown', 10, 0, 2);
  n.pointer('pointermove', 0, 20, 2);
  assert.equal(s.get(), 2);
  assert.ok(Math.abs(r.get() - 90) < 1e-9);
  n.pointer('pointermove', 0, 100, 2);
  assert.equal(s.get(), 3);
  n.pointer('pointerup', 0, 100, 2);
  n.pointer('pointerup', 0, 0, 1);
  t.dispose();
});

test('a compositor host gets one BindGesture and then only start / end events', () => {
  const binds = [], listened = [];
  const x = motionValue(0), y = motionValue(0);
  // fake compositor value: bindDrag only checks whether vid is 0
  Object.defineProperty(x, 'vid', {value: 0x1000001});
  Object.defineProperty(y, 'vid', {value: 0x1000002});
  const log = [];
  const ops = {bind: (...a) => { binds.push(a); return true; }, local: (px, py) => ({x: px - 10, y: py - 20}), node: 7};
  const off = bindDrag({x, y, snapToOrigin: true, onStart: s => log.push(['start', s.dx, s.dy, s.offsetX, s.first]), onEnd: s => log.push(['end', s.dx, Math.round(s.vx * 1000), s.clientX, s.last, s.canceled])}, ops);
  assert.equal(binds.length, 1);
  assert.deepEqual(binds[0].slice(0, 4), [1, GestureFlag.Momentum | GestureFlag.Elastic | GestureFlag.SnapToOrigin, 0x1000001, 0x1000002]);
  assert.deepEqual(listened, [], 'no script listeners when the compositor recognizes it');
  assert.deepEqual(nativeGestureNodes(), [7]);
  x.set(12);
  dispatchGestureEvent(7, 8, 1, 0, 0, 50, 60, MOUSE);
  x.set(30);
  dispatchGestureEvent(7, 9, 1, 900, 0, 80, 60, MOUSE);
  // cancel / veto (frame | 256) carries canceled: true
  dispatchGestureEvent(7, 9, 1 | 256, 500, 0, 80, 60, MOUSE);
  // pinch events (frame = 2) do not reach the drag callbacks
  dispatchGestureEvent(7, 9, 2, 1, 0, 80, 60, MOUSE);
  assert.deepEqual(log, [['start', 12, 0, 40, true], ['end', 30, 900, 80, true, false], ['end', 30, 0, 80, true, true]]);
  off();
  assert.deepEqual(binds[1].slice(0, 4), [1, binds[0][1], 0, 0]);
  assert.deepEqual(nativeGestureNodes(), []);

  // The state carries the pointer that drives the compositor gesture, not a fixed mouse.
  const seen = [];
  const offTouch = bindDrag({x, onStart: s => seen.push([s.pointerId, s.pointerType]), onEnd: s => seen.push([s.pointerId, s.pointerType])}, {...ops, node: 8});
  dispatchGestureEvent(8, 8, 1, 0, 0, 50, 60, {id: 42, type: 'touch'});
  dispatchGestureEvent(8, 9, 1, 0, 0, 50, 60, {id: 42, type: 'touch'});
  assert.deepEqual(seen, [[42, 'touch'], [42, 'touch']]);
  offTouch();

  assert.throws(() => drag({}), /MotionValue/);
  const ro = Object.create(x, {readonly: {value: true}});
  assert.throws(() => drag({x: ro}), /read-only/);
  assert.equal(bindDrag({x: motionValue(0)}, ops), null, 'script vid=0 returns null');

  assert.throws(() => pinch({}), /MotionValue/);
  assert.equal(bindPinch({scale: motionValue(1)}, ops), null);
  const s = motionValue(1), r = motionValue(0);
  Object.defineProperty(s, 'vid', {value: 0x1000003});
  Object.defineProperty(r, 'vid', {value: 0x1000004});
  assert.equal(bindPinch({scale: s}, {bind: () => false, node: 9}), null);
  const offPinch = bindPinch({scale: s, rotate: r, min: 0.5, max: 3}, ops);
  assert.equal(typeof offPinch, 'function');
  assert.deepEqual(nativeGestureNodes(), [7]);
  offPinch();
  assert.deepEqual(nativeGestureNodes(), []);
});

test('compositor offload path in drag() and pinch() attachments binds and disposes cleanly', () => {
  const x = motionValue(0), s = motionValue(1);
  Object.defineProperty(x, 'vid', {value: 0x1000011});
  Object.defineProperty(s, 'vid', {value: 0x1000012});
  const starts = [];
  const t = renderTest(() => View({
    use: [
      drag({x, onStart: st => starts.push([st.offsetX, st.offsetY])}),
      pinch({scale: s, trackpad: false}),
    ],
  }));
  const n = t.find('view');
  t.dispose();
  // Now enable host.bindGesture so compositorOps binds directly on the host
  let bound = [];
  const u = renderTest(() => View({
    ref: el => { el.host.bindGesture = (...args) => { bound.push(args); return true; }; },
    use: [
      drag({x, onStart: st => starts.push([st.offsetX, st.offsetY])}),
      pinch({scale: s, trackpad: false}),
    ],
  }));
  const m = u.find('view');
  u.setSize(m.element, 50, 50);
  assert.equal(bound.length, 2);
  x.set(5);
  dispatchGestureEvent(m.id, 8, 1, 0, 0, 25, 35, MOUSE);
  assert.deepEqual(starts, [[25, 35]]);
  u.dispose();
  assert.equal(bound.length, 4);
});

test('drag attachment drives explicitly bound translate values', () => {
  let x, ends = 0;
  const t = renderTest(() => (x = motionValue(0), View({style:{translateX:x},use:drag({x,axis:'x',snapToOrigin:true,onEnd:()=>ends++})})), {motion: 'clock'});
  const n = t.find('view');
  n.pointer('pointerdown', 0, 0);
  n.pointer('pointermove', 30, 4);
  assert.equal(x.get(), 30);
  n.pointer('pointerup', 30, 4);
  t.advance(2000);
  assert.equal(x.get(), 0, 'back to the origin');
  assert.equal(ends, 1);
  t.dispose();
  assert.throws(()=>drag({}),/MotionValue/);
  const u = renderTest(() => {
    const x=motionValue(0),y=motionValue(0);
    return View({style:{translateX:x,translateY:y},use:drag({x,y,momentum:false})});
  });
  const m = u.find('view');
  m.pointer('pointerdown', 0, 0);
  m.pointer('pointermove', 20, 10);
  m.pointer('pointerup', 20, 10);
  const styles = m.host.nodes[m.id].styles;
  assert.equal(styles.translateX, 20);
  assert.equal(styles.translateY, 10);
  u.dispose();
});

test('taking the pointer from a descendant does not end the gesture that takes it', () => {
  let x;
  const t = renderTest(() => (x = motionValue(0), View({'aria-label': 'outer', use: drag({x, axis: 'x', momentum: false}), children: View({'aria-label': 'inner'})})), {motion: 'clock'});
  const outer = t.getByLabelText('outer'), inner = t.getByLabelText('inner');
  // A native host takes the capture away from whoever holds it by sending it `pointercancel`, synchronously and bubbling.
  const element = outer.element, take = element.setPointerCapture.bind(element);
  let held = true;
  element.setPointerCapture = id => {
    if (held) { held = false; inner.pointer('pointercancel', 60, 10); }
    take(id);
  };
  outer.pointer('pointerdown', 100, 10);
  outer.pointer('pointermove', 60, 10);
  assert.equal(x.get(), -40);
  outer.pointer('pointermove', 30, 10);
  assert.equal(x.get(), -70, 'the drag goes on');
  outer.pointer('pointerup', 30, 10);
});
