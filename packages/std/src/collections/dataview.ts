import { big, bytes, is, f64, i32 } from "lith:internal:core";
import { bytesNew, type Bytes } from "lith:internal:runtime";
import { RangeError, TypeError } from "../values/errors.js";
import { BigIntCtor$call } from "../values/bigint.js";
import { __toPrimitiveNumber, __toNumber } from "../values/core.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";
import {
  type __BufferLike, ViewState, ArrayBuffer, SharedArrayBuffer, DataView, __TypedArray, Uint8Array, Int8Array,
  Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array, Float32Array, Float64Array, __isDetachedBuffer,
} from "../binary/buffer.js";
import { K_U8, K_I8, K_U8C, K_I16, K_U16, K_I32, K_U32, K_F32, K_F64, kindShift } from "../binary/buffer-codec.js";

export const MAX_BYTE_LENGTH = 2147483647;
export const MAX_INDEX = 9007199254740991;

// The buffer owns the bytes, including after a view has been created.
export class BufferState {
  constructor(readonly token: Bytes) {}
  get size(): number { return bytes.len(this.token); }
}

// The cold slots of a typed array (the hot ones are __TypedArray's #buffer / #offset / #length). length counts elements,
// start bytes. token: the buffer's Bytes, read once (an ArrayBuffer's state and its Bytes never change; detaching
// marks the same Bytes detached), so element loops do not repeat the ArrayBuffer brand check.
export class TypedArrayState {
  readonly token: Bytes;
  constructor(readonly buffer: __BufferLike, readonly start: number, readonly count: number, readonly kind: number) {
    this.token = requireBuffer(buffer).token;
  }
  get length(): number { return bytes.isDetached(this.token) ? 0 : this.count; }
}

// Zeroed bytes (n <= MAX_BYTE_LENGTH): a new ByteStorage (small ones inline in it, larger ones on the C heap).
export function newBufferState(n: number): BufferState {
  return new BufferState(bytesNew(n));
}

// The state of an ArrayBuffer or a SharedArrayBuffer (views accept both).
export function bufferState(value: unknown): BufferState | null {
  const state = ArrayBuffer.__stateOf(value);
  return state !== null ? state : SharedArrayBuffer.__stateOf(value);
}
export function requireBuffer(value: unknown): BufferState {
  const state = bufferState(value);
  if (state === null) throw new TypeError("Incompatible ArrayBuffer receiver");
  return state;
}
// Receivers of ArrayBuffer.prototype methods: an ArrayBuffer, not a SharedArrayBuffer.
export function requireArrayBuffer(value: unknown): BufferState {
  const state = ArrayBuffer.__stateOf(value);
  if (state === null) throw new TypeError("Incompatible ArrayBuffer receiver");
  return state;
}
export function requireSharedBuffer(value: unknown): BufferState {
  const state = SharedArrayBuffer.__stateOf(value);
  if (state === null) throw new TypeError("Incompatible SharedArrayBuffer receiver");
  return state;
}
export function viewState(value: unknown): ViewState | null {
  return DataView.__stateOf(value);
}
export function requireView(value: unknown): ViewState {
  const state = viewState(value);
  if (state === null) throw new TypeError("Incompatible DataView receiver");
  return state;
}
export function toIndex(value: unknown): number {
  const index = __toIntegerOrInfinity(__toNumber(value));
  if (index < 0 || index > MAX_INDEX) throw new RangeError("Index out of range");
  return index;
}
// ToIndex with the common case (a number that is already an integer in range) first.
export function toIndexFast(value: unknown): number {
  if (is.number(value)) {
    const n = value as number;
    if (n >= 0 && n <= MAX_INDEX && f64.trunc(n) === n) return n;
  }
  return toIndex(value);
}

// ToBigInt differs from the BigInt constructor for numeric primitives, including
// numbers returned by valueOf. Convert before checking detachment or view bounds.
export function viewBigInt(value: unknown): bigint {
  const v = __toPrimitiveNumber(value);
  if (is.number(v)) throw new TypeError("Cannot convert a number to a BigInt");
  return BigIntCtor$call(v as bigint | string | boolean);
}

// Only the individual 32-bit words pass through Number, never the full payload.
function word(b: Bytes, at: number, little: boolean): number {
  if (little) return bytes.loadAnyU32(b, at);
  return f64.fromI32U(i32.bswap(f64.satToI32S(bytes.loadAnyI32(b, at))));
}

export function loadBig64(b: Bytes, at: number, little: boolean): bigint {
  const hi = word(b, little ? at + 4 : at, little);
  const lo = word(b, little ? at : at + 4, little);
  return (big.fromNumber(hi) << 32n) | big.fromNumber(lo);
}

export function storeBig64(b: Bytes, at: number, value: bigint, little: boolean): void {
  const lo = f64.satToI32S(big.toNumber(big.asIntN(32, value)));
  const hi = f64.satToI32S(big.toNumber(big.asIntN(32, value >> 32n)));
  bytes.storeAny32(b, at, little ? lo : i32.bswap(hi));
  bytes.storeAny32(b, at + 4, little ? hi : i32.bswap(lo));
}

// Binary16 has 10 fraction bits. Exact power-of-two scaling followed by a
// single nearest-even rounding avoids double rounding through binary32.
export function halfBits(n: number): number {
  if (n !== n) return 0x7e00;
  const sign = n < 0 || (n === 0 && 1 / n < 0) ? 0x8000 : 0;
  const x = f64.abs(n);
  if (x >= 65520) return sign + 0x7c00;
  let units = x * 16777216; // subnormal unit = 2^-24
  let exponent = 0;
  while (units >= 2048) {
    units *= 0.5;
    exponent++;
  }
  // The implicit leading bit (and a carry on rounding) flows into the exponent.
  return sign + exponent * 1024 + f64.nearest(units);
}

export function halfValue(bits: number): number {
  const exponent = (bits >> 10) & 31;
  const fraction = bits & 1023;
  if (exponent === 31 && fraction !== 0) return NaN;
  const magnitude = exponent === 31 ? Infinity : exponent === 0
    ? fraction / 16777216 : (1024 + fraction) * (1 << (exponent - 1)) / 16777216;
  return (bits & 0x8000) !== 0 ? -magnitude : magnitude;
}

// B1 helpers receive an already prepared number key. The frontend maps the canonical
// string "-0" to NaN, while numeric -0 remains a valid zero index. Other canonical
// numeric string literals are normalized at compile time; expandos/dynamic strings are
// outside this slice. Neither helper reads user-visible fields or methods.
export function typedState(value: unknown): TypedArrayState | null {
  return __TypedArray.__stateOf(value);
}
export function requireTypedView(value: unknown): TypedArrayState {
  const state = typedState(value);
  if (state === null) throw new TypeError("Incompatible TypedArray receiver");
  return state;
}
export const DETACHED = "Cannot use a typed array whose buffer is detached";
// ValidateTypedArray: what the methods do first. The getters answer 0 for a detached buffer.
export function validateTypedView(value: unknown): TypedArrayState {
  const state = requireTypedView(value);
  if (bytes.isDetached(state.token)) throw new TypeError(DETACHED);
  return state;
}
// An integer index in [0, length): NaN and fractions fail, -0 is 0.
// Element `index` of a validated view (index < its length). A buffer detached since the validation is a TypeError.
export function typedValue(state: TypedArrayState, index: number): number {
  const at = typedByteAt(state, index);
  return loadElement(state.token, state.kind, at);
}
export function typedStore(state: TypedArrayState, index: number, n: number): void {
  storeElement(state.token, state.kind, typedByteAt(state, index), n);
}
export function typedByteAt(state: TypedArrayState, index: number): number {
  const size = 1 << kindShift(state.kind);
  const at = state.start + index * size;
  if (at + size > bytes.len(state.token)) throw new TypeError("Detached ArrayBuffer");
  return at;
}

// The element of `kind` at byte `at` of b / its store (ToUint8Clamp, ToInt8 / ToUint8 … ToUint32 by the low bits, ToFloat32).
// Callers have checked at + element size <= bytes.len(b).
export function loadElement(b: Bytes, kind: number, at: number): number {
  switch (kind) {
    case K_I8: return bytes.loadI8(b, at);
    case K_I16: return bytes.loadI16(b, at);
    case K_U16: return bytes.loadU16(b, at);
    case K_I32: return bytes.loadI32(b, at);
    case K_U32: return bytes.loadU32(b, at);
    case K_F32: return bytes.loadF32(b, at);
    case K_F64: return bytes.loadF64(b, at);
    default: return bytes.loadU8(b, at);
  }
}
export function storeElement(b: Bytes, kind: number, at: number, n: number): void {
  switch (kind) {
    case K_U8C: bytes.store8(b, at, n > 0 ? (n < 255 ? f64.nearest(n) : 255) : 0); return;
    case K_I16: case K_U16: bytes.store16(b, at, n); return;
    case K_I32: case K_U32: bytes.store32(b, at, n); return;
    case K_F32: bytes.storeF32(b, at, n); return;
    case K_F64: bytes.storeF64(b, at, n); return;
    default: bytes.store8(b, at, n);
  }
}

// a[k] / a[k] = x on a receiver whose static type is a typed array (the front end's LANG_TYPED_ARRAY_GET / SET): the
// A polymorphic receiver uses one flat kind switch; concrete receivers bind to the functions below.
export function __rt_typedArrayGet(receiver: __TypedArray, index: number): number | undefined {
  switch (requireTypedView(receiver).kind) {
    case K_U8: return __rt_taGetU8(receiver as Uint8Array, index);
    case K_I8: return __rt_taGetI8(receiver as Int8Array, index);
    case K_U8C: return __rt_taGetU8C(receiver as Uint8ClampedArray, index);
    case K_I16: return __rt_taGetI16(receiver as Int16Array, index);
    case K_U16: return __rt_taGetU16(receiver as Uint16Array, index);
    case K_I32: return __rt_taGetI32(receiver as Int32Array, index);
    case K_U32: return __rt_taGetU32(receiver as Uint32Array, index);
    case K_F32: return __rt_taGetF32(receiver as Float32Array, index);
    case K_F64: return __rt_taGetF64(receiver as Float64Array, index);
    default: throw new TypeError("Incompatible TypedArray receiver");
  }
}
export function __rt_typedArraySet(receiver: __TypedArray, index: number, value: unknown): unknown {
  switch (requireTypedView(receiver).kind) {
    case K_U8: return __rt_taSetU8(receiver as Uint8Array, index, value);
    case K_I8: return __rt_taSetI8(receiver as Int8Array, index, value);
    case K_U8C: return __rt_taSetU8C(receiver as Uint8ClampedArray, index, value);
    case K_I16: return __rt_taSetI16(receiver as Int16Array, index, value);
    case K_U16: return __rt_taSetU16(receiver as Uint16Array, index, value);
    case K_I32: return __rt_taSetI32(receiver as Int32Array, index, value);
    case K_U32: return __rt_taSetU32(receiver as Uint32Array, index, value);
    case K_F32: return __rt_taSetF32(receiver as Float32Array, index, value);
    case K_F64: return __rt_taSetF64(receiver as Float64Array, index, value);
    default: throw new TypeError("Incompatible TypedArray receiver");
  }
}

// Concrete element access: ordinary direct functions, never overridable instance methods.
// Convert stores before testing the index, including detached and out-of-bounds views.
export function __rt_taGetU8(v: Uint8Array, k: number): number | undefined { const at = __TypedArray.__at(v, k, 1); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadU8(b, at); }
export function __rt_taSetU8(v: Uint8Array, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 1); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.store8(b, at, n); return value; }
export function __rt_taGetI8(v: Int8Array, k: number): number | undefined { const at = __TypedArray.__at(v, k, 1); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadI8(b, at); }
export function __rt_taSetI8(v: Int8Array, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 1); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.store8(b, at, n); return value; }
export function __rt_taGetU8C(v: Uint8ClampedArray, k: number): number | undefined { const at = __TypedArray.__at(v, k, 1); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadU8(b, at); }
export function __rt_taSetU8C(v: Uint8ClampedArray, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 1); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.store8(b, at, n > 0 ? (n < 255 ? f64.nearest(n) : 255) : 0); return value; }
export function __rt_taGetI16(v: Int16Array, k: number): number | undefined { const at = __TypedArray.__at(v, k, 2); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadI16(b, at); }
export function __rt_taSetI16(v: Int16Array, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 2); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.store16(b, at, n); return value; }
export function __rt_taGetU16(v: Uint16Array, k: number): number | undefined { const at = __TypedArray.__at(v, k, 2); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadU16(b, at); }
export function __rt_taSetU16(v: Uint16Array, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 2); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.store16(b, at, n); return value; }
export function __rt_taGetI32(v: Int32Array, k: number): number | undefined { const at = __TypedArray.__at(v, k, 4); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadI32(b, at); }
export function __rt_taSetI32(v: Int32Array, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 4); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.store32(b, at, n); return value; }
export function __rt_taGetU32(v: Uint32Array, k: number): number | undefined { const at = __TypedArray.__at(v, k, 4); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadU32(b, at); }
export function __rt_taSetU32(v: Uint32Array, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 4); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.store32(b, at, n); return value; }
export function __rt_taGetF32(v: Float32Array, k: number): number | undefined { const at = __TypedArray.__at(v, k, 4); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadF32(b, at); }
export function __rt_taSetF32(v: Float32Array, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 4); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.storeF32(b, at, n); return value; }
export function __rt_taGetF64(v: Float64Array, k: number): number | undefined { const at = __TypedArray.__at(v, k, 8); if (at < 0) return undefined; const b = __TypedArray.__bytes(v); return bytes.loadF64(b, at); }
export function __rt_taSetF64(v: Float64Array, k: number, value: unknown): unknown { const n = is.number(value) ? value as number : __toNumber(value); const at = __TypedArray.__at(v, k, 8); if (at < 0) return value; const b = __TypedArray.__bytes(v); bytes.storeF64(b, at, n); return value; }

// CopyDataBlockBytes between two attached buffers (ranges checked by the caller).
export function __copyBufferBytes(to: ArrayBuffer, toIndex: number, from: ArrayBuffer, fromIndex: number, n: number): void {
  bytes.copy(requireBuffer(to).token, toIndex, requireBuffer(from).token, fromIndex, n);
}
// CloneArrayBuffer(buffer, byteOffset, byteLength, %ArrayBuffer%)
export function __cloneBuffer(buffer: ArrayBuffer, byteOffset: number, byteLength: number): ArrayBuffer {
  if (__isDetachedBuffer(buffer)) throw new TypeError("Detached ArrayBuffer");
  const out = new ArrayBuffer(byteLength);
  bytes.copy(requireBuffer(out).token, 0, requireBuffer(buffer).token, byteOffset, byteLength);
  return out;
}

export {
  BufferState as __rt_BufferState,
  TypedArrayState as __rt_TypedArrayState,
};
