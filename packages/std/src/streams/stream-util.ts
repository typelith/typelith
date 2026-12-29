import { is, str } from "lith:internal:core";
// Shared pieces of the WHATWG Streams core: promise helpers in the
// specification's vocabulary (Web IDL §3.2.23 "a new promise", "a promise resolved with", "react",
// "upon fulfillment"), callback invocation, queue-with-sizes (Streams §8.1) and queuing strategy
// extraction (§7.4).
//
// Spec snapshot: https://streams.spec.whatwg.org/commit-snapshots/312b67e396a8511a2a984eb90ce4b2e00283c366/

import { RangeError, TypeError } from "../values/errors.js";
import { __toNumber } from "../values/core.js";
import { __isPrimitive } from "../values/core.js";
import { Promise, __isPromise, __markPromiseHandled, __promiseThen, __rejectPromise, __resolvePromise } from "../async/promise.js";

// ---- promises -------------------------------------------------------------------------------

export function __sNewPromise(): Promise<unknown> {
  return new Promise<unknown>();
}

export function __sResolve(p: Promise<unknown>, v: unknown): void {
  __resolvePromise(p, v);
}

export function __sReject(p: Promise<unknown>, e: unknown): void {
  __rejectPromise(p, e);
}

// "a promise resolved with v" (Web IDL §3.2.23: a new promise, resolved with v; a promise v is
// adopted through a thenable job, so it costs two extra ticks, unlike PromiseResolve)
export function __sResolved(v: unknown): Promise<unknown> {
  const p = new Promise<unknown>();
  __resolvePromise(p, v);
  return p;
}

export function __sRejected(e: unknown): Promise<unknown> {
  const p = new Promise<unknown>();
  __rejectPromise(p, e);
  return p;
}

export function __sSetHandled(p: Promise<unknown>): void {
  __markPromiseHandled(p);
}

export function __sIsPending(p: Promise<unknown>): boolean {
  return p.__state === 0;
}

// "upon fulfillment / rejection": reactions without a derived promise
export function __sUpon(p: Promise<unknown>, onFulfilled: ((v: unknown) => unknown) | null, onRejected: ((e: unknown) => unknown) | null): void {
  __promiseThen(p, onFulfilled, onRejected, null);
}

// "react to p" / "transform p": the derived promise
export function __sThen(p: Promise<unknown>, onFulfilled: ((v: unknown) => unknown) | null, onRejected: ((e: unknown) => unknown) | null): Promise<unknown> {
  const cap = new Promise<unknown>();
  __promiseThen(p, onFulfilled, onRejected, cap);
  return cap;
}

// ---- read requests (§4.9: chunk steps, close steps, error steps) ---------------------------------

export abstract class __ReadRequest {
  abstract chunk(chunk: unknown): void;
  abstract close(): void;
  abstract error(e: unknown): void;
}

// ---- callbacks -----------------------------------------------------------------------------

// Web IDL invokes each saved algorithm with its original dictionary as this.
export type __Callback1 = (this: unknown, a: unknown) => unknown;
type __Callback2 = (this: unknown, a: unknown, b: unknown) => unknown;
type __Callback0 = (this: unknown) => unknown;

// A callback member of a dictionary (Web IDL: undefined when absent; TypeError when present but not callable).
export function __sCallbackMember(v: unknown, what: string): unknown {
  if (is.undefined(v)) return undefined;
  if (!is.function(v)) throw new TypeError(str.concat(what, " is not a function"));
  return v;
}

// Invoking a callback whose return type is a promise: a throw becomes a rejected promise, the
// result is wrapped as "a promise resolved with" it (a new promise; a returned promise is adopted
// through a thenable job). This is the reference implementation's promiseCall and Node's async
// wrappers; WPT orderings depend on these ticks.
export function __sInvoke0(receiver: unknown, f: unknown): Promise<unknown> {
  try {
    return __sResolved((f as __Callback0).call(receiver));
  } catch (e) {
    return __sRejected(e);
  }
}

export function __sInvoke1(receiver: unknown, f: unknown, a: unknown): Promise<unknown> {
  try {
    return __sResolved((f as __Callback1).call(receiver, a));
  } catch (e) {
    return __sRejected(e);
  }
}

// Node's raw algorithm callbacks (pull, write, transform; lib/internal/webstreams/util.js createRawCallback*): the result is used as is, so a
// returned native promise is NOT adopted through a thenable job (PromiseResolve is the identity for native promises), unlike the async
// wrappers around cancel / close / abort / flush.
export function __sInvokeRaw1(receiver: unknown, f: unknown, a: unknown): Promise<unknown> {
  try {
    const r = (f as __Callback1).call(receiver, a);
    if (__isPromise(r)) return r;
    return __sResolved(r);
  } catch (e) {
    return __sRejected(e);
  }
}

export function __sInvokeRaw2(receiver: unknown, f: unknown, a: unknown, b: unknown): Promise<unknown> {
  try {
    const r = (f as __Callback2).call(receiver, a, b);
    if (__isPromise(r)) return r;
    return __sResolved(r);
  } catch (e) {
    return __sRejected(e);
  }
}

// An `optional object` argument (Web IDL): undefined is absent; null and other primitives throw.
export function __sOptionalObject(v: unknown, what: string): boolean {
  if (is.undefined(v)) return false;
  if (__isPrimitive(v)) throw new TypeError(str.concat(what, " must be an object"));
  return true;
}

// A dictionary argument (Web IDL): undefined / null is the empty dictionary, other primitives throw.
export function __sDictionary(v: unknown, what: string): boolean {
  if (is.undefined(v) || is.null(v)) return false;
  if (__isPrimitive(v)) throw new TypeError(str.concat(what, " must be an object"));
  return true;
}

// ---- queue-with-sizes (§8.1) ----------------------------------------------------------------

// The queue of a readable / writable default controller: values with their sizes, as two parallel
// arrays with a head index (amortized O(1) dequeue).
export class __SizedQueue {
  values: unknown[] = [];
  sizes: number[] = [];
  head: number = 0;
  totalSize: number = 0;
  get length(): number {
    return this.values.length - this.head;
  }
}

export function __sIsNonNegativeNumber(v: number): boolean {
  return !(v !== v) && v >= 0;
}

// EnqueueValueWithSize
export function __sEnqueue(q: __SizedQueue, value: unknown, size: number): void {
  if (!__sIsNonNegativeNumber(size)) throw new RangeError("The size of a chunk must be a finite, non-negative number");
  if (size === 1 / 0) throw new RangeError("The size of a chunk must be a finite, non-negative number");
  q.values.push(value);
  q.sizes.push(size);
  q.totalSize += size;
}

// DequeueValue
export function __sDequeue(q: __SizedQueue): unknown {
  const i = q.head;
  const v = q.values[i];
  const size = q.sizes[i] ?? 0;
  q.values[i] = undefined;
  q.head = i + 1;
  if (q.head === q.values.length) {
    q.values = [];
    q.sizes = [];
    q.head = 0;
  } else if (q.head >= 1024 && q.head * 2 >= q.values.length) {
    q.values = q.values.slice(q.head);
    q.sizes = q.sizes.slice(q.head);
    q.head = 0;
  }
  q.totalSize -= size;
  if (q.totalSize < 0) q.totalSize = 0;
  return v;
}

// PeekQueueValue
export function __sPeek(q: __SizedQueue): unknown {
  return q.values[q.head];
}

// ResetQueue
export function __sResetQueue(q: __SizedQueue): void {
  q.values = [];
  q.sizes = [];
  q.head = 0;
  q.totalSize = 0;
}

// ---- queuing strategies (§7.4) -------------------------------------------------------------

type __StrategyView = { highWaterMark: unknown; size: unknown };

// The QueuingStrategy dictionary, converted in member order (highWaterMark, size).
export class __Strategy {
  hasHighWaterMark: boolean = false;
  highWaterMark: number = 0;
  size: unknown = undefined;
}

export function __sStrategy(strategy: unknown): __Strategy {
  const s = new __Strategy();
  if (!__sDictionary(strategy, "The strategy")) return s;
  const hwm = (strategy as __StrategyView).highWaterMark;
  if (!is.undefined(hwm)) {
    s.hasHighWaterMark = true;
    s.highWaterMark = __toNumber(hwm);
  }
  s.size = __sCallbackMember((strategy as __StrategyView).size, "The strategy's size");
  return s;
}

// ExtractHighWaterMark
export function __sHighWaterMark(s: __Strategy, defaultHWM: number): number {
  if (!s.hasHighWaterMark) return defaultHWM;
  const hwm = s.highWaterMark;
  if (hwm !== hwm || hwm < 0) throw new RangeError("Invalid highWaterMark");
  return hwm;
}

// The size algorithm of a strategy (ExtractSizeAlgorithm): undefined means "every chunk has size 1".
export function __sChunkSize(size: unknown, chunk: unknown): number {
  if (is.undefined(size)) return 1;
  return __toNumber((size as __Callback1).call(undefined, chunk));
}
