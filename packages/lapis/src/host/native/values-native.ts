import { getNativeHost, getNativeSession } from "./native.js";
import type { ValueBackend } from "../../motion/values.js";

class NativeValues implements ValueBackend {
  create(value: number, flags: number): number {
    return getNativeHost().valueCreate(value, flags);
  }
  set(vid: number, value: number, keep: boolean): void {
    getNativeHost().valueSet(vid, value, keep);
  }
  animate(vid: number, kind: number, duration: number, p0: number, p1: number, p2: number, p3: number, flags: number, from: number, target: number, velocity: number, delayMs: number): void {
    getNativeHost().motion(kind, duration, p0, p1, p2, p3);
    getNativeHost().valueAnimate(vid, flags, from, target, velocity, delayMs);
  }
  keyframes(vid: number, periodMs: number, iterations: number, direction: number, delayMs: number, keys: number[]): void {
    getNativeHost().valueKeyframes(vid, periodMs, iterations, direction, delayMs, keys);
  }
  stop(vid: number): void {
    getNativeHost().valueStop(vid);
  }
  release(vid: number): void {
    getNativeHost().valueRelease(vid);
  }
  subscribe(vid: number, on: boolean): void {
    getNativeHost().valueSubscribe(vid, on);
  }
  derive(ir: readonly number[], inputs: number[]): number[] {
    const list: number[] = [];
    for (const x of ir) list.push(x);
    return getNativeHost().valueDerive(list, inputs);
  }
  builtin(op: number, source: number, p0: number, p1: number, p2: number): number {
    return getNativeHost().valueBuiltin(op, source, p0, p1, p2);
  }
  read(vid: number, field: number): number {
    return getNativeHost().valueGet(vid, field);
  }
  scrollRange(vid: number, mode: number): number {
    return getNativeHost().valueScrollRange(vid, mode);
  }
}

export const backend: ValueBackend | null = new NativeValues();

export function motionState(): import("../resources/motion-state.js").WindowMotionRegistry { return getNativeSession().motion; }
