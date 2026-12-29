// The pure part of @lapisui/sensors on Android (android.ts; unit-tested without a device).
import type * as Contract from "../contract.d.ts";

/**
 * `Display.getRotation()` (Surface.ROTATION_0 / 90 / 180 / 270 = 0..3: the rotation of the drawn content against the device's natural
 * orientation, counter-clockwise) → the contract's orientation, as the W3C Screen Orientation names it. A portrait-natural device:
 * 0 portrait-primary, 1 landscape-primary, 2 portrait-secondary, 3 landscape-secondary; a landscape-natural one is one name further on
 * (as Chromium names it). Anything else: null (not an orientation).
 */
export function orientationOf(rotation: number, landscapeNatural = false): Contract.Orientation | null {
  if (rotation < 0 || rotation > 3) return null;
  switch (landscapeNatural ? (rotation + 1) % 4 : rotation) {
    case 0: return "portrait-primary";
    case 1: return "landscape-primary";
    case 2: return "portrait-secondary";
    case 3: return "landscape-secondary";
    default: return null;
  }
}
