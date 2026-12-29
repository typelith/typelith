import { const as abi } from "lith:internal:core";
// Atomics (ECMAScript §25.4): the checks and conversions are here, the memory operations are the
// runtime's sequentially consistent entries (lith-runtime object/shared.rs) on the view's Bytes.
import { bytesAtomicCas, bytesAtomicLoad, bytesAtomicNotify, bytesAtomicRmw, bytesAtomicWait, bytesAtomicWaitAsync } from "lith:internal:runtime";
import { __atomicView, __atomicOffset, __atomicAttached, __atomicSigned, SharedArrayBuffer } from "../binary/buffer.js";
import { __toNumber } from "../values/core.js";
import { kindShift } from "../binary/buffer-codec.js";
import { Promise, __resolvePromise } from "../async/promise.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";

// lithrt_bytes_atomic_rmw's operations

// ToIntegerOrInfinity, then the element conversion's common step ToInt32 (the runtime keeps the element's low bits).
function toBits(value: unknown): number {
  return __toIntegerOrInfinity(__toNumber(value)) | 0;
}

function rmw(ta: unknown, index: unknown, value: unknown, op: number, name: string): number {
  const t = __atomicView(ta, false, false, name);
  const at = __atomicOffset(t, index);
  const bits = toBits(value);
  __atomicAttached(t, name);
  return bytesAtomicRmw(t.token, at, 1 << kindShift(t.kind), __atomicSigned(t.kind), op, bits);
}

export function Atomics$load(ta: unknown, index: unknown): number {
  const t = __atomicView(ta, false, false, "load");
  const at = __atomicOffset(t, index);
  __atomicAttached(t, "load");
  return bytesAtomicLoad(t.token, at, 1 << kindShift(t.kind), __atomicSigned(t.kind));
}
// Returns the stored value as an integer (not wrapped to the element type), -0 as +0.
export function Atomics$store(ta: unknown, index: unknown, value: unknown): number {
  const t = __atomicView(ta, false, false, "store");
  const at = __atomicOffset(t, index);
  const v = __toIntegerOrInfinity(__toNumber(value));
  __atomicAttached(t, "store");
  bytesAtomicRmw(t.token, at, 1 << kindShift(t.kind), __atomicSigned(t.kind), abi.ATOMIC_STORE, v | 0);
  return v + 0;
}
export function Atomics$add(ta: unknown, index: unknown, value: unknown): number { return rmw(ta, index, value, abi.ATOMIC_ADD, "add"); }
export function Atomics$sub(ta: unknown, index: unknown, value: unknown): number { return rmw(ta, index, value, abi.ATOMIC_SUB, "sub"); }
export function Atomics$and(ta: unknown, index: unknown, value: unknown): number { return rmw(ta, index, value, abi.ATOMIC_AND, "and"); }
export function Atomics$or(ta: unknown, index: unknown, value: unknown): number { return rmw(ta, index, value, abi.ATOMIC_OR, "or"); }
export function Atomics$xor(ta: unknown, index: unknown, value: unknown): number { return rmw(ta, index, value, abi.ATOMIC_XOR, "xor"); }
export function Atomics$exchange(ta: unknown, index: unknown, value: unknown): number {
  return rmw(ta, index, value, abi.ATOMIC_EXCHANGE, "exchange");
}
export function Atomics$compareExchange(ta: unknown, index: unknown, expected: unknown, replacement: unknown): number {
  const t = __atomicView(ta, false, false, "compareExchange");
  const at = __atomicOffset(t, index);
  const e = toBits(expected);
  const r = toBits(replacement);
  __atomicAttached(t, "compareExchange");
  return bytesAtomicCas(t.token, at, 1 << kindShift(t.kind), __atomicSigned(t.kind), e, r);
}
// Sizes with lock-free atomics here (the runtime's 1-, 2- and 4-byte operations; V8 also answers true for 8).
export function Atomics$isLockFree(size: unknown): boolean {
  const n = __toIntegerOrInfinity(__toNumber(size));
  return n === 1 || n === 2 || n === 4 || n === 8;
}
// Blocks the calling thread (allowed on the main thread, as in Node). timeout: milliseconds, NaN / undefined = forever.
export function Atomics$wait(ta: unknown, index: unknown, value: unknown, timeout?: unknown): "ok" | "not-equal" | "timed-out" {
  const t = __atomicView(ta, true, true, "wait");
  const at = __atomicOffset(t, index);
  const v = toBits(value);
  const q = timeout === undefined ? NaN : __toNumber(timeout);
  const result = bytesAtomicWait(t.token, at, v, q !== q ? q : q > 0 ? q : 0);
  return result === 0 ? "ok" : result === 1 ? "not-equal" : "timed-out";
}
type WaitResult = { async: false; value: "not-equal" | "timed-out" }
  | { async: true; value: Promise<"ok" | "timed-out"> };

export function Atomics$waitAsync(ta: unknown, index: unknown, value: unknown, timeout?: unknown): WaitResult {
  const t = __atomicView(ta, true, true, "waitAsync");
  const at = __atomicOffset(t, index);
  const v = toBits(value);
  const q = __toNumber(timeout);
  // Only the owner loop can run the ONCE callback, after this job has returned.
  let pending: Promise<"ok" | "timed-out">;
  const result = bytesAtomicWaitAsync(t.token, at, v, q, (_status: number, outcome: unknown): void => {
    __resolvePromise(pending, outcome === 0 ? "ok" : "timed-out");
  });
  if (result !== 0) return { async: false, value: result === 1 ? "not-equal" : "timed-out" };
  pending = new Promise<"ok" | "timed-out">();
  return { async: true, value: pending };
}

// Wakes up to `count` waiters (undefined = all); 0 on memory that is not shared.
export function Atomics$notify(ta: unknown, index: unknown, count?: unknown): number {
  const t = __atomicView(ta, true, false, "notify");
  const at = __atomicOffset(t, index);
  let c = Infinity;
  if (count !== undefined) {
    const n = __toIntegerOrInfinity(__toNumber(count));
    c = n > 0 ? n : 0;
  }
  return SharedArrayBuffer.__stateOf(t.buffer) === null ? 0 : bytesAtomicNotify(t.token, at, c);
}

export {
  Atomics$add as __lib_Atomics$add,
  Atomics$and as __lib_Atomics$and,
  Atomics$compareExchange as __lib_Atomics$compareExchange,
  Atomics$exchange as __lib_Atomics$exchange,
  Atomics$isLockFree as __lib_Atomics$isLockFree,
  Atomics$load as __lib_Atomics$load,
  Atomics$notify as __lib_Atomics$notify,
  Atomics$or as __lib_Atomics$or,
  Atomics$store as __lib_Atomics$store,
  Atomics$sub as __lib_Atomics$sub,
  Atomics$waitAsync as __lib_Atomics$waitAsync,
  Atomics$wait as __lib_Atomics$wait,
  Atomics$xor as __lib_Atomics$xor,
};
