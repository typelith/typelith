import { f64 } from "lith:internal:core";
// setTimeout / setInterval / clearTimeout / clearInterval / queueMicrotask over lith:internal:runtime timers.
//
// The loop does not clamp delays: Node's rules (1 ≤ ms ≤ 2^31−1, otherwise 1; whole milliseconds) are applied here.

import { Map } from "../collections/collections.js";
import { __queueMicrotask, __ac_current, __ac_enter, __ac_leave, __capture } from "./promise.js";
import { timerStart, timerCancel, timerRef } from "lith:internal:runtime";
import type { TimerToken } from "lith:internal:runtime";

const TIMEOUT_MAX = 2147483647;
let __nextTimerId = 1;
// Keep the opaque u64 token boxed until cancellation.
const __timers = new Map<number, unknown>();

// Node: `after *= 1; if (!(after >= 1 && after <= TIMEOUT_MAX)) after = 1;`, truncated to whole
// milliseconds when the timer is inserted (lib/internal/timers.js).
export function __timerDelay(ms: number | undefined): number {
  if (ms === undefined) return 1;
  if (!(ms >= 1 && ms <= TIMEOUT_MAX)) return 1;
  return f64.trunc(ms);
}

function __addTimer(cb: () => void, delay: number, repeat: boolean): number {
  const id = __nextTimerId++;
  const context = __ac_current();
  // Rust requeues intervals before dispatch. Keep the same token visible to clearInterval
  // inside the callback, and restore the original async context on every tick.
  const token = timerStart(() => {
    if (!repeat) __timers.delete(id);
    const prev = __ac_enter(context);
    try {
      cb();
    } catch (error) {
      const capture = __capture();
      if (capture === null) throw error;
      capture(error);
    } finally {
      __ac_leave(prev);
    }
  }, delay, repeat);
  __timers.set(id, token);
  return id;
}

// A task of its own on a later turn of the loop, without the millisecond setTimeout waits at least (std only). clearTimeout takes the result.
export function __timerTask(task: () => void): number { return __addTimer(task, 0, false); }

// AbortSignal.timeout: the program does not wait for it, as in Node. AbortSignal has already validated its unsigned 32-bit
// deadline; the runtime accepts the full range.
export function __abortTimeout<T>(expire: (link: T) => void, link: T, ms: number): void {
  const context = __ac_current();
  timerRef(timerStart(() => {
    const prev = __ac_enter(context);
    try {
      expire(link);
    } finally {
      __ac_leave(prev);
    }
  }, ms, false), false);
}

// The program does not wait for timer `id` any more (std only: setTimeout has no public unref).
export function __timerUnref(id: number): void {
  const token = __timers.get(id);
  if (token !== undefined) timerRef(token as TimerToken, false);
}

type __TimerCallback = (...args: unknown[]) => void;

// The callback of a timer started with arguments: it gets the same ones on every tick.
function bound(callback: __TimerCallback, args: unknown[]): () => void {
  return args.length === 0 ? callback : (): void => callback(...args);
}

export function setTimeout(callback: __TimerCallback, ms?: number, ...args: unknown[]): number {
  return __addTimer(bound(callback, args), __timerDelay(ms), false);
}

export function setInterval(callback: __TimerCallback, ms?: number, ...args: unknown[]): number {
  return __addTimer(bound(callback, args), __timerDelay(ms), true);
}

export function clearTimeout(id?: number): void {
  if (id === undefined) return;
  const token = __timers.get(id);
  if (token === undefined) return;
  __timers.delete(id);
  timerCancel(token as TimerToken);
}

export function clearInterval(id?: number): void {
  clearTimeout(id);
}

export function queueMicrotask(callback: () => void): void {
  __queueMicrotask(callback);
}

export {
  clearInterval as __lib_clearInterval,
  clearTimeout as __lib_clearTimeout,
  queueMicrotask as __lib_queueMicrotask,
  setInterval as __lib_setInterval,
  setTimeout as __lib_setTimeout,
};
