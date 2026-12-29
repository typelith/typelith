import { arr, bytes, is } from "lith:internal:core";
import { type Bytes, stringUtf8Length } from "lith:internal:runtime";
import { RangeError, TypeError } from "../values/errors.js";
import { Function$length } from "../values/function.js";
import { __toNumber, __isPrimitive } from "../values/core.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";
import { __rt_getElement } from "../values/object.js";
import { __Iter, __arrayIter, __iterFromObject, __rt_iterOpen, __iterStep } from "../collections/iter.js";
import { MAX_BYTE_LENGTH, MAX_INDEX, bufferState, viewState, requireView, typedState, requireTypedView } from "../collections/dataview.js";
import {
  type __BufferLike, ViewState, ArrayBuffer, DataView, __TypedArray, Uint8Array, Int8Array, Uint8ClampedArray,
  Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array,
} from "./buffer.js";

// Element kinds: an index into the tables below and the per-kind classes in buffer.ts.
export const K_U8 = 0;
export const K_I8 = 1;
export const K_U8C = 2;
export const K_I16 = 3;
export const K_U16 = 4;
export const K_I32 = 5;
export const K_U32 = 6;
export const K_F32 = 7;
export const K_F64 = 8;
// log2 of the element size
export function kindShift(kind: number): number {
  return kind <= K_U8C ? 0 : kind <= K_U16 ? 1 : kind <= K_F32 ? 2 : 3;
}
export function kindName(kind: number): string {
  switch (kind) {
    case K_U8: return "Uint8Array";
    case K_I8: return "Int8Array";
    case K_U8C: return "Uint8ClampedArray";
    case K_I16: return "Int16Array";
    case K_U16: return "Uint16Array";
    case K_I32: return "Int32Array";
    case K_U32: return "Uint32Array";
    case K_F32: return "Float32Array";
    default: return "Float64Array";
  }
}

// The new view of a kind; the frontend's per-kind fast paths are __TypedArray's static methods.
export function typedCreate(kind: number, length: number): __TypedArray {
  return typedView(kind, length, undefined, undefined);
}
export function typedView(kind: number, source: unknown, byteOffset: unknown, length: unknown): __TypedArray {
  switch (kind) {
    case K_I8: return new Int8Array(source, byteOffset, length);
    case K_U8C: return new Uint8ClampedArray(source, byteOffset, length);
    case K_I16: return new Int16Array(source, byteOffset, length);
    case K_U16: return new Uint16Array(source, byteOffset, length);
    case K_I32: return new Int32Array(source, byteOffset, length);
    case K_U32: return new Uint32Array(source, byteOffset, length);
    case K_F32: return new Float32Array(source, byteOffset, length);
    case K_F64: return new Float64Array(source, byteOffset, length);
    default: return new Uint8Array(source, byteOffset, length);
  }
}

// ---- ArrayBufferView access for the streams' byte controller (WHATWG Streams §4.7, streams/byte-controller.ts) ----
// A view's kind: an element kind (K_*), VIEW_DATA for a DataView, VIEW_NONE for anything else.
export const VIEW_DATA = -1;
export const VIEW_NONE = -2;
export const VIEW_U8 = K_U8;
export function __viewKind(value: unknown): number {
  const t = typedState(value);
  if (t !== null) return t.kind;
  return viewState(value) !== null ? VIEW_DATA : VIEW_NONE;
}
export function __viewElementSize(kind: number): number {
  return kind === VIEW_DATA ? 1 : 1 << kindShift(kind);
}
// [[ViewedArrayBuffer]], [[ByteOffset]] and [[ByteLength]] of a view (__rt_viewKind(value) !== VIEW_NONE); a view of a
// detached buffer has byte length 0.
// The streams transfer the buffer (TransferArrayBuffer), which a SharedArrayBuffer refuses with a TypeError.
export function __viewBuffer(value: unknown): ArrayBuffer {
  const t = typedState(value);
  const buffer = t !== null ? t.buffer : requireView(value).buffer;
  if (!(buffer instanceof ArrayBuffer)) throw new TypeError("Cannot transfer a SharedArrayBuffer");
  return buffer;
}

export function __viewByteLength(value: unknown): number {
  const t = typedState(value);
  if (t !== null) return t.length * (1 << kindShift(t.kind));
  const v = requireView(value);
  return bytes.isDetached(v.token) ? 0 : v.size;
}
// The element count of a typed array (a DataView: its byte length).
export function __viewLength(value: unknown): number {
  const t = typedState(value);
  return t !== null ? t.length : __viewByteLength(value);
}
// Construct(viewConstructor, « buffer, byteOffset, length »)
export function __makeView(kind: number, buffer: ArrayBuffer, byteOffset: number, length: number): unknown {
  if (kind === VIEW_DATA) return new DataView(buffer, byteOffset, length);
  return typedView(kind, buffer, byteOffset, length);
}

// GetMethod(source, @@iterator) for a non-array object source: undefined selects the
// array-like path. Do not use iterOpen here: its Map/Set brand fast paths skip user overrides.
export function iteratorMethod(source: unknown): unknown {
  const method = (source as { "@@iterator": unknown })["@@iterator"];
  if (method === undefined || method === null) return undefined;
  if (!is.function(method)) throw new TypeError("Typed array source iterator is not callable");
  return method;
}
// IteratorToList: references are collected before any numeric element conversion.
// Arrays and strings use only their intrinsic iterators (not overridable in this subset).
export function collectTypedValues(source: unknown, method: unknown): unknown[] {
  let it: __Iter;
  if (is.array(source)) {
    it = __arrayIter(source as unknown[], 0);
  } else if (is.string(source)) {
    it = __rt_iterOpen(source);
  } else {
    // A method value is not bound to its receiver: call it with the source as `this`.
    const iterator = (method as (this: unknown) => unknown).call(source);
    it = __iterFromObject(iterator);
  }
  const values = arr.alloc(0);
  let size = 0;
  // IteratorToList does not close on next/value errors. Conversion happens only
  // after exhaustion, so conversion errors must not call return either.
  while (__iterStep(it)) {
    if (size >= MAX_BYTE_LENGTH) throw new RangeError("Invalid typed array length");
    arr.setLen(values, size + 1);
    arr.set(values, size, it.value);
    size++;
  }
  return values;
}
// An array-like source (no @@iterator): LengthOfArrayLike, then Get(O, ToString(k)) per
// element, read on each access, so earlier conversions and callbacks see later writes.
export class ArrayLikeSource {
  constructor(readonly object: unknown, readonly length: number) {}
}
export function arrayLikeSource(source: unknown): ArrayLikeSource {
  let length = 0;
  // ToObject(number | boolean) has neither length nor index properties; a function's
  // length is its arity, and functions have no own index properties.
  if (is.array(source)) length = arr.len(source as unknown[]);
  else if (is.string(source)) length = (source as string).length;
  else if (is.function(source)) length = Function$length(source);
  else if (!__isPrimitive(source)) {
    const n = __toIntegerOrInfinity(__toNumber((source as { length?: unknown }).length));
    length = n <= 0 ? 0 : n > MAX_INDEX ? MAX_INDEX : n;
  }
  return new ArrayLikeSource(source, length);
}
export function arrayLikeGet(source: ArrayLikeSource, index: number): unknown {
  return is.function(source.object) ? undefined : __rt_getElement(source.object, index);
}

export function __utf8ByteLength(source: string): number {
  const length = stringUtf8Length(source);
  if (length > MAX_BYTE_LENGTH) throw new RangeError("TextEncoder output too large");
  return length;
}

// Decode validates the brand before options conversion, but snapshots after it.
export function decodeSource(value: unknown): ViewState {
  const buffer = bufferState(value);
  if (buffer !== null) return new ViewState(value as __BufferLike, 0, buffer.size);
  const view = viewState(value);
  if (view !== null) {
    if (bytes.isDetached(view.token)) return new ViewState(view.buffer, 0, 0);
    return view;
  }
  const typed = typedState(value);
  if (typed !== null) return new ViewState(typed.buffer, typed.start, typed.length * (1 << kindShift(typed.kind)));
  throw new TypeError("TextDecoder input must be a BufferSource");
}

// ---- bytes for the native sources and sinks (streams-native.ts, fetch.ts) --------------------------------------------------

// A new Uint8Array holding the concatenation of `chunks` (total: the sum of their lengths).
export function __u8Concat(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  const to = requireTypedView(out);
  let at = 0;
  for (let i = 0; i < chunks.length; i++) {
    const from = requireTypedView(chunks[i]!);
    bytes.copy(to.token, to.start + at, from.token, from.start, from.length);
    at += from.length;
  }
  return out;
}

export function copyOfBytes(base: Bytes, start: number, n: number): Uint8Array {
  const out = new Uint8Array(n);
  const to = requireTypedView(out);
  bytes.copy(to.token, to.start, base, start, n);
  return out;
}
