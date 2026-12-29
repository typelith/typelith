// lapis/compositor — the test entry onto the compositor thread. Not in the package exports: the probes, the trace
// examples and tools/inspector/probe-project.mjs map the name to this file. An app reaches the compositor through the scene only.
import { getNativeHost } from "./host/native/native.js";

export { EVENT_FRAME, EVENT_DEVICE_SCALE, presented, type PresentedState } from "./host/protocol/presented.js";

/**
 * Reduced motion (like the Motion library's reducedMotion): when on, animations of position, size, translate, scale, rotate and scroll are
 * immediate and opacity and color transitions stay. Infinite transform loops are not sent; finite keyframes finish in one frame.
 */
export function setReducedMotion(on: boolean): void {
  getNativeHost().setReducedMotion(on);
}

/** Framebuffer pixel at (x, y) in the last frame (premultiplied 0xRRGGBBAA; in step mode, read after step). */
export function pixel(x: number, y: number): number {
  return getNativeHost().pixel(x, y);
}

/**
 * Paint state of a group (in step mode, read after step). k 0..5: colors used for painting (background, border, glyphs, shadow, ring,
 * ring offset). 100 + j / 200 + j: value / velocity of paint transition channel j (color g has components 4g .. 4g + 3, premultiplied OKLab); NaN when not in transition.
 */
export function paintState(id: number, k: number): number {
  return getNativeHost().paintState(id, k);
}

/** Creates a value in the compositor's value table; returns its value id. */
export function valueCreate(value: number, flags: number = 0): number {
  return getNativeHost().valueCreate(value, flags);
}

/** One keyframe of a value: offset 0..1, linear up to the next keyframe. */
export interface ValueKey {
  offset: number;
  value: number;
}

/** Keyframes of a value (replaces previous ones): iterations 0 = infinite. */
export function valueKeyframes(vid: number, periodMs: number, keys: ValueKey[], iterations: number = 1): void {
  const values: number[] = [];
  for (const key of keys) values.push(key.offset, key.value, 0, 0, 1, 1);
  getNativeHost().valueKeyframes(vid, periodMs, iterations, 0, 0, values);
}

export interface ValueState {
  value: number;
  velocity: number;
  /** 1 has a value, 2 animating, 4 the program produced NaN, 8 read-only. */
  flags: number;
}

/** The value as presented in the last frame (does not subscribe; a TS write not yet applied reads as written); null if unreadable. */
export function valueRead(vid: number): ValueState | null {
  // valueGet is a scalar call; an unreadable value reads NaN in every field (a readable one has finite flags)
  const host = getNativeHost(), flags = host.valueGet(vid, 2);
  if (Number.isNaN(flags)) return null;
  return { value: host.valueGet(vid, 0), velocity: host.valueGet(vid, 1), flags };
}
