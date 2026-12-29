// What the compositor thread reports back: its event kinds and the presented state of a group.
import { getNativeSession } from "../native/native.js";

export const EVENT_FRAME = 1;
export const EVENT_ANIMATION_END = 2;
export const EVENT_SCROLL = 3;
export const EVENT_REMOVED = 4;
/** Screen scale changed: a = new device pixels per point, b = old. */
export const EVENT_DEVICE_SCALE = 5;
/** A subscribed value changed this frame: id = value id, a = value, b = velocity (seq is the generation; ones older than TS's last write are already dropped). */
export const EVENT_VALUE_CHANGE = 6;
/** One animation of a value ended: a = final value, b = reason. */
export const EVENT_VALUE_END = 7;
/** The compositor recognized a gesture (id = group, a / b = the two values at start, frame = GestureKind). */
export const EVENT_GESTURE_START = 8;
/** Gesture ended (a / b = release velocity; frame = GestureKind, plus 256 when vetoed or cancelled). */
export const EVENT_GESTURE_END = 9;
/** A derive program produced NaN (id = value id, a = instruction position), or a program / derive command was rejected (a = -1, b = 1 program, 2 derive). */
export const EVENT_VALUE_FAULT = 10;
/** An anchored overlay (id) is on another side of its target: a = 0 below, 1 above, 2 right, 3 left (wire.rs AnchorSide). */
export const EVENT_ANCHOR_SIDE = 13;

export interface PresentedState {
  /** Painted in the last frame. It is false for what is not under the root. Nothing is painted in an element without opacity, so what is in it has false here, and the other numbers
   *  are of an older frame, or 0: take the layout then (`getBoundingClientRect`). The element itself has its row. */
  visible: boolean;
  x: number;
  y: number;
  w: number;
  h: number;
  scaleX: number;
  scaleY: number;
  opacity: number;
  scrollX: number;
  scrollY: number;
}

/** Current on-screen state of id (seqlock read; hit testing uses logical layout plus this table); null if there is no such id. */
export function presented(id: number): PresentedState | null {
  const session = getNativeSession(), p = session.presentedWindow;
  if (!session.segments.readPresented(id, p)) return null;
  return {
    visible: (p[0]! & 1) !== 0, x: p[1]!, y: p[2]!, w: p[3]!, h: p[4]!,
    scaleX: p[5]!, scaleY: p[6]!, opacity: p[7]!, scrollX: p[8]!, scrollY: p[9]!,
  };
}
