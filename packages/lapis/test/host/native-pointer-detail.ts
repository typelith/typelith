// A pen sample's pressure (0.65), contact size and type reach the PointerEvent end to end: the UiEvents row
// a contact Down carries ([pressure, radius, buttons, modifiers, pointer, device]) → the frame loop → PointerDown.
import { View } from '../../src/index.js';
import { renderNativeTest } from '../../src/host/testing/probe.js';
import type { PointerEvent } from '../../src/dom/dom-types.js';

function equal<T>(actual: T, expected: T, what: string): void {
  if (actual !== expected) throw new Error(what + ': expected ' + String(expected) + ', got ' + String(actual));
}

export function run(): void {
  const seen: PointerEvent[] = [];
  const moves: number[] = [];
  const app = renderNativeTest(() => View({
    style: { width: 200, height: 200 },
    onPointerDown: e => {
      seen.push(e);
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: e => { if (e.buttons) moves.push(e.pointerId); },
  }), { width: 200, height: 200 });
  app.frame(16);
  // A contact Down as T0 publishes it: kind 17, id = pointer 5, frame = the press, seq = 0x10000 | LithStylus (2) | primary
  // (256); the row's sample: pressure 0.65, radius 3, buttons 1, no modifiers, pointer 5, device 2.
  app.injectEvent(17, 50, 60, 5, 0x10000 | 2 | 256, 1, [0.65, 3, 1, 0, 5, 2]);
  app.frame(16);
  equal(seen.length, 1, 'PointerDown dispatched');
  equal(seen[0]!.pressure, 0.65, 'pressure');
  equal(seen[0]!.pointerType, 'pen', 'pointerType');
  equal(seen[0]!.pointerId, 5, 'pointerId');
  equal(seen[0]!.width, 6, 'contact diameter');
  // A secondary contact can outlive the primary even when its id is the mouse id.
  app.injectEvent(17, 40, 30, 1, 0x10001, 2, [0.5, 1, 1, 0, 1, 1]);
  app.frame(16);
  const target = seen[0]!.target!;
  equal(seen.length, 2, 'second PointerDown');
  equal(seen[1]!.isPrimary, false, 'secondary');
  equal(target.hasPointerCapture(5), true, 'pen captured');
  equal(target.hasPointerCapture(1), true, 'touch captured');
  equal(target.hasPointerCapture(6), false, 'unknown pointer');
  app.injectEvent(18, 50, 60, 5, 0x10102, 1);
  app.frame(16);
  equal(target.hasPointerCapture(5), false, 'pen released');
  equal(target.hasPointerCapture(1), true, 'touch still captured');
  app.injectEvent(16, 250, 250, 1, 0x10001, 2);
  app.injectEvent(18, 250, 250, 1, 0x10001, 2);
  app.frame(16);
  equal(moves.join(), '1', 'captured move outside');
  equal(target.hasPointerCapture(1), false, 'touch released');
  app.stop();
}
