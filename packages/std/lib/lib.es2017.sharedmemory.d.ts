// Typelith standard library: TypeScript's lib.es2017.sharedmemory.d.ts. SharedArrayBuffer's
// bytes are shared across isolates (a worker message shares them, never copies); views accept it wherever they accept
// an ArrayBuffer (ArrayBufferLike, lib.es5.d.ts). Not growable; no BigInt64Array, so no 64-bit atomics.

/// <reference no-default-lib="true"/>

declare class SharedArrayBuffer {
  constructor(byteLength?: unknown);
  get byteLength(): number;
  // Always false: growable shared buffers are not supported.
  get growable(): boolean;
  slice(begin?: unknown, end?: unknown): SharedArrayBuffer;
}

// The integer views Atomics accepts; wait / notify take only Int32Array.
type AtomicsIntegerArray = Int8Array | Uint8Array | Int16Array | Uint16Array | Int32Array | Uint32Array;

type AtomicOperand = number | { valueOf(): number };

interface Atomics {
  add(typedArray: AtomicsIntegerArray, index: AtomicOperand, value: AtomicOperand): number;
  and(typedArray: AtomicsIntegerArray, index: AtomicOperand, value: AtomicOperand): number;
  compareExchange(typedArray: AtomicsIntegerArray, index: AtomicOperand, expectedValue: AtomicOperand, replacementValue: AtomicOperand): number;
  exchange(typedArray: AtomicsIntegerArray, index: AtomicOperand, value: AtomicOperand): number;
  isLockFree(size: number): boolean;
  load(typedArray: AtomicsIntegerArray, index: AtomicOperand): number;
  or(typedArray: AtomicsIntegerArray, index: AtomicOperand, value: AtomicOperand): number;
  store(typedArray: AtomicsIntegerArray, index: AtomicOperand, value: AtomicOperand): number;
  sub(typedArray: AtomicsIntegerArray, index: AtomicOperand, value: AtomicOperand): number;
  // Blocks the calling thread, the main thread included (as in Node); timeout in milliseconds, default forever.
  wait(typedArray: Int32Array, index: AtomicOperand, value: AtomicOperand, timeout?: AtomicOperand): "ok" | "not-equal" | "timed-out";
  waitAsync(typedArray: Int32Array, index: AtomicOperand, value: AtomicOperand, timeout?: AtomicOperand):
    { async: false; value: "not-equal" | "timed-out" } | { async: true; value: Promise<"ok" | "timed-out"> };
  notify(typedArray: Int32Array, index: AtomicOperand, count?: AtomicOperand): number;
  xor(typedArray: AtomicsIntegerArray, index: AtomicOperand, value: AtomicOperand): number;
}

declare var Atomics: Atomics;
