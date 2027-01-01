import { internal, arr, big, bytes, is, str, f64, f32, i32, i64 } from "lith:internal:core";
import { bytesNew, bytesNewShared, type Bytes, stringEncodeUtf8, stringUtf8Units, stringDecodeUtf8,
} from "lith:internal:runtime";
import { RangeError, TypeError } from "../values/errors.js";
import { reflect } from "lith:reflect";
import { __toNumber, __rt_truthy } from "../values/core.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";
import { __relIndex } from "../values/util.js";
import {
  viewBigInt, loadBig64, storeBig64, halfBits, halfValue,
  MAX_BYTE_LENGTH, BufferState, TypedArrayState, newBufferState, bufferState, requireBuffer, requireArrayBuffer,
  requireSharedBuffer, viewState, requireView, toIndex, toIndexFast, typedState, requireTypedView, __rt_typedArrayGet,
} from "../collections/dataview.js";
import {
  K_U8, K_I8, K_U8C, K_I16, K_U16, K_I32, K_U32, K_F32, K_F64, kindShift, kindName, __utf8ByteLength, decodeSource,
  copyOfBytes,
} from "./buffer-codec.js";
import {
  initializeTypedView, typedFromSource, typedFromFill, typedOfFill, typedSet, typedSearch, typedReverse, typedToReversed,
  typedWith, typedSort, typedFill, typedCopyWithin, typedSlice, typedSubarray, typedIterator,
  __TypedArrayIterator, typedAt, typedCallback, typedFind, typedReduce, typedMap, typedFilter, typedJoin,
} from "../collections/typedarray.js";
import {
  __SetFromResult, __uint8FromBase64, __uint8FromHex, __uint8ToBase64, __uint8ToHex, __uint8SetFromBase64, __uint8SetFromHex,
} from "./uint8-base64.js";

// Rust byte windows: owners stay managed; no view caches a storage address.

// ArrayBuffer owns a Bytes object. Views retain their buffer and pass byte offsets
// to scalar primitives or runtime entries after validating the operation.

// An ArrayBuffer or a SharedArrayBuffer (lib: ArrayBufferLike): both hold a BufferState, so every view works on either.
export type __BufferLike = ArrayBuffer | SharedArrayBuffer;

// start and size are measured in bytes.
export class ViewState {
  constructor(readonly buffer: __BufferLike, readonly start: number, readonly size: number) {}
  get token(): Bytes { return requireBuffer(this.buffer).token; }
}

export class ArrayBuffer {
  get "@@toStringTag"(): string { return "ArrayBuffer"; }
  #state: BufferState | null = null;
  @internal static __stateOf(value: unknown): BufferState | null {
    return value instanceof ArrayBuffer ? value.#state : null;
  }
  static isView(value: unknown): boolean {
    return viewState(value) !== null || typedState(value) !== null;
  }
  constructor(byteLength?: unknown) {
    // __bufferFromBytes (BufferState is not reachable from user code)
    if (byteLength instanceof BufferState) {
      this.#state = byteLength;
      return;
    }
    const n = toIndex(byteLength);
    // Validate before any i32 conversion, so 2^32 cannot wrap into a small allocation.
    if (n > MAX_BYTE_LENGTH) throw new RangeError("Invalid array buffer length");
    this.#state = newBufferState(n);
  }
  get byteLength(): number { return requireArrayBuffer(this).size; }
  get detached(): boolean { return bytes.isDetached(requireArrayBuffer(this).token); }
  slice(begin?: unknown, end?: unknown): ArrayBuffer {
    const state = requireArrayBuffer(this);
    const from = __relIndex(__toNumber(begin), state.size);
    const to = end === undefined ? state.size : __relIndex(__toNumber(end), state.size);
    const n = to > from ? to - from : 0;
    const out = new ArrayBuffer(n);
    bytes.copy(requireBuffer(out).token, 0, state.token, from, n);
    return out;
  }
}

// The bytes live in a block shared across isolates (lith-runtime object/shared.rs): a structured clone
// of a SharedArrayBuffer (worker messages) is another SharedArrayBuffer over the same memory. Never detached.
export class SharedArrayBuffer {
  get "@@toStringTag"(): string { return "SharedArrayBuffer"; }
  #state: BufferState;
  @internal static __stateOf(value: unknown): BufferState | null {
    return value instanceof SharedArrayBuffer ? value.#state : null;
  }
  constructor(byteLength?: unknown) {
    // __sharedAlias (BufferState is not reachable from user code)
    if (byteLength instanceof BufferState) {
      this.#state = byteLength;
      return;
    }
    // ToIndex with V8's message for this constructor (negative and too-large lengths alike)
    const n = __toIntegerOrInfinity(__toNumber(byteLength));
    if (!(n >= 0 && n <= MAX_BYTE_LENGTH)) throw new RangeError("Invalid array buffer length");
    this.#state = new BufferState(bytesNewShared(n));
  }
  get byteLength(): number { return requireSharedBuffer(this).size; }
  // Growable shared buffers are not supported.
  get growable(): boolean { requireSharedBuffer(this); return false; }
  slice(begin?: unknown, end?: unknown): SharedArrayBuffer {
    const state = requireSharedBuffer(this);
    const from = __relIndex(__toNumber(begin), state.size);
    const to = end === undefined ? state.size : __relIndex(__toNumber(end), state.size);
    const n = to > from ? to - from : 0;
    const out = new SharedArrayBuffer(n);
    bytes.copy(requireSharedBuffer(out).token, 0, state.token, from, n);
    return out;
  }
}

// structuredClone of a SharedArrayBuffer: another object over the same memory (as in JS).
export function __sharedAlias(buffer: SharedArrayBuffer): SharedArrayBuffer {
  return new SharedArrayBuffer(new BufferState(requireSharedBuffer(buffer).token));
}

export function __bufferFromBytes(bytes: Bytes): ArrayBuffer {
  return new ArrayBuffer(new BufferState(bytes));
}

export class DataView {
  get "@@toStringTag"(): string { return "DataView"; }
  #buffer: Bytes;
  #offset: number;
  #length: number;
  #state: ViewState;
  @internal static __stateOf(value: unknown): ViewState | null {
    return value instanceof DataView ? value.#state : null;
  }
  constructor(buffer: unknown, byteOffset?: unknown, byteLength?: unknown) {
    const backing = requireBuffer(buffer);
    const offset = toIndex(byteOffset);
    if (bytes.isDetached(backing.token)) throw new TypeError("Detached ArrayBuffer");
    if (offset > backing.size) throw new RangeError("Start offset is outside the bounds of the buffer");
    const length = byteLength === undefined ? backing.size - offset : toIndex(byteLength);
    if (bytes.isDetached(backing.token)) throw new TypeError("Detached ArrayBuffer");
    if (length > backing.size - offset) throw new RangeError("Invalid DataView length");
    this.#buffer = backing.token; this.#offset = offset; this.#length = length;
    this.#state = new ViewState(buffer as __BufferLike, offset, length);
  }
  @reflect
  get buffer(): __BufferLike { return requireView(this).buffer; }
  @reflect
  get byteOffset(): number { this.#attached(); return this.#offset; }
  get byteLength(): number { this.#attached(); return this.#length; }
  #attached(): void { if (bytes.isDetached(this.#buffer)) throw new TypeError("Detached ArrayBuffer"); }
  #index(offset: unknown): number { const size = this.#length; return size >= 0 ? toIndexFast(offset) : 0; }
  #at(index: number, width: number): number {
    this.#attached();
    if (index > this.#length - width) throw new RangeError("Offset is outside the bounds of the DataView");
    return this.#offset + index;
  }
  getInt8(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 1);
    return bytes.loadI8(this.#buffer, at);
  }
  setInt8(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const n = __toNumber(value);
    const at = this.#at(i, 1);
    bytes.store8(this.#buffer, at, n | 0);
  }
  getUint8(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 1);
    return bytes.loadU8(this.#buffer, at);
  }
  setUint8(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const n = __toNumber(value);
    const at = this.#at(i, 1);
    bytes.store8(this.#buffer, at, n | 0);
  }
  getInt16(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 2);
    return __rt_truthy(littleEndian) ? bytes.loadAnyI16(this.#buffer, at) : (i32.bswap16(f64.satToI32S(bytes.loadAnyU16(this.#buffer, at))) << 16) >> 16;
  }
  setInt16(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const n = __toNumber(value);
    const at = this.#at(i, 2);
    const bits = f64.satToI32S(n | 0);
    bytes.storeAny16(this.#buffer, at, __rt_truthy(littleEndian) ? bits : i32.bswap16(bits));
  }
  getUint16(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 2);
    return __rt_truthy(littleEndian) ? bytes.loadAnyU16(this.#buffer, at) : i32.bswap16(f64.satToI32S(bytes.loadAnyU16(this.#buffer, at)));
  }
  setUint16(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const n = __toNumber(value);
    const at = this.#at(i, 2);
    const bits = f64.satToI32S(n | 0);
    bytes.storeAny16(this.#buffer, at, __rt_truthy(littleEndian) ? bits : i32.bswap16(bits));
  }
  getInt32(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 4);
    return __rt_truthy(littleEndian) ? bytes.loadAnyI32(this.#buffer, at) : i32.bswap(f64.satToI32S(bytes.loadAnyI32(this.#buffer, at)));
  }
  setInt32(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const n = __toNumber(value);
    const at = this.#at(i, 4);
    const bits = f64.satToI32S(n | 0);
    bytes.storeAny32(this.#buffer, at, __rt_truthy(littleEndian) ? bits : i32.bswap(bits));
  }
  getUint32(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 4);
    return __rt_truthy(littleEndian) ? bytes.loadAnyU32(this.#buffer, at) : f64.fromI32U(i32.bswap(f64.satToI32S(bytes.loadAnyI32(this.#buffer, at))));
  }
  setUint32(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const n = __toNumber(value);
    const at = this.#at(i, 4);
    const bits = f64.satToI32S(n | 0);
    bytes.storeAny32(this.#buffer, at, __rt_truthy(littleEndian) ? bits : i32.bswap(bits));
  }
  getFloat32(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 4);
    return __rt_truthy(littleEndian) ? bytes.loadAnyF32(this.#buffer, at) : f32.toF64(f32.fromBits(i32.bswap(f64.satToI32S(bytes.loadAnyI32(this.#buffer, at)))));
  }
  setFloat32(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const n = __toNumber(value);
    const at = this.#at(i, 4);
    if (__rt_truthy(littleEndian)) bytes.storeAnyF32(this.#buffer, at, n);
    else bytes.storeAny32(this.#buffer, at, i32.bswap(f32.toBits(f32.fromF64(n))));
  }
  getBigUint64(offset?: unknown, littleEndian?: unknown): bigint {
    const at = this.#at(this.#index(offset), 8);
    return loadBig64(this.#buffer, at, __rt_truthy(littleEndian));
  }
  getBigInt64(offset?: unknown, littleEndian?: unknown): bigint {
    const at = this.#at(this.#index(offset), 8);
    return big.asIntN(64, loadBig64(this.#buffer, at, __rt_truthy(littleEndian)));
  }
  #setBig64(offset: unknown, value: unknown, littleEndian: unknown): void {
    const i = this.#index(offset);
    const n = viewBigInt(value);
    const at = this.#at(i, 8);
    storeBig64(this.#buffer, at, n, __rt_truthy(littleEndian));
  }
  setBigInt64(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    this.#setBig64(offset, value, littleEndian);
  }
  setBigUint64(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    this.#setBig64(offset, value, littleEndian);
  }
  getFloat16(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 2);
    const bits = bytes.loadAnyU16(this.#buffer, at);
    return halfValue(__rt_truthy(littleEndian) ? bits : i32.bswap16(f64.satToI32S(bits)));
  }
  setFloat16(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const bits = f64.satToI32S(halfBits(__toNumber(value)));
    const at = this.#at(i, 2);
    bytes.storeAny16(this.#buffer, at, __rt_truthy(littleEndian) ? bits : i32.bswap16(bits));
  }
  getFloat64(offset?: unknown, littleEndian?: unknown): number {
    const at = this.#at(this.#index(offset), 8);
    return __rt_truthy(littleEndian) ? bytes.loadAnyF64(this.#buffer, at) : f64.fromBits(i64.bswap(f64.toBits(bytes.loadAnyF64(this.#buffer, at))));
  }
  setFloat64(offset?: unknown, value?: unknown, littleEndian?: unknown): void {
    const i = this.#index(offset);
    const n = __toNumber(value);
    const at = this.#at(i, 8);
    bytes.storeAnyF64(this.#buffer, at, __rt_truthy(littleEndian) ? n : f64.fromBits(i64.bswap(f64.toBits(n))));
  }
}

// The window of a typed array before __init (never observable: the constructor initializes it before returning).
const NO_BYTES: Bytes = bytesNew(0);

// Shared prototype methods must accept every kind's brand. Keeping the common
// implementation on one base also prevents class method adapters from casting one kind's
// receiver to another before the private-state check.
export class __TypedArray {
  // %TypedArray%.from and .of construct through the actual receiver, including subclasses.
  constructor(_length?: number) {}
  static from(source?: unknown, mapFn?: unknown, thisArg?: unknown): __TypedArray {
    const from = typedFromSource(source, mapFn);
    const out = new this(from.length);
    typedFromFill(out, from, mapFn, thisArg);
    return out;
  }
  static of(...items: unknown[]): __TypedArray {
    const out = new this(arr.len(items));
    typedOfFill(out, items);
    return out;
  }
  // The element window: #offset in bytes and #length in elements, both below 2^31 (MAX_BYTE_LENGTH). i32 slots, so an
  // access knows they are integers and indexes with integer arithmetic (m3-narrow-int).
  #buffer: Bytes = NO_BYTES;
  #offset: i32 = 0 as i32;
  #length: i32 = 0 as i32;
  #state: TypedArrayState | null = null;
  @internal static __stateOf(value: unknown): TypedArrayState | null {
    return value instanceof __TypedArray ? value.#state : null;
  }
  @internal static __init(v: __TypedArray, state: TypedArrayState): void {
    v.#buffer = requireBuffer(state.buffer).token;
    v.#offset = f64.satToI32S(state.start);
    v.#length = f64.satToI32S(state.count);
    v.#state = state;
  }
  // The byte position of element k of v (elements of `size` bytes), or -1 when k is not an integer index below
  // [[ArrayLength]] (NaN, fractions and negative numbers are not; -0 is index 0). The window's end is checked against the
  // storage's current byte length, which is 0 once the buffer is detached: that one comparison rejects a detached buffer
  // and keeps every load inside the storage (bytes.* do not check).
  @internal static __at(v: __TypedArray, k: number, size: number): number {
    const index = k | 0;
    if (index !== k || index < 0 || index >= v.#length) return -1;
    const at = v.#offset + index * size;
    return at + size > bytes.len(v.#buffer) ? -1 : at;
  }
  // The storage of v (read with a position from __at).
  @internal static __bytes(v: __TypedArray): Bytes { return v.#buffer; }
  // [[ArrayLength]]: 0 once the buffer is detached.
  @internal static __length(v: __TypedArray): number { return bytes.isDetached(v.#buffer) ? 0 : v.#length; }
  @internal static __byteOffset(v: __TypedArray): number { return bytes.isDetached(v.#buffer) ? 0 : v.#offset; }
  // Deep equality compares the visible bytes of two validated views.
  @internal static __iterElement(v: __TypedArray, k: number): number {
    const x = __rt_typedArrayGet(v, k);
    if (x === undefined) throw new TypeError("Typed array element is undefined");
    return x;
  }
  toString(): string { return this.join(); }
  filter(callback: unknown, thisArg?: unknown): __TypedArray { return typedFilter(this, callback, thisArg) as __TypedArray; }
  map(callback: unknown, thisArg?: unknown): __TypedArray { return typedMap(this, callback, thisArg) as __TypedArray; }
  get "@@toStringTag"(): string { return kindName(requireTypedView(this).kind); }
  get BYTES_PER_ELEMENT(): number { return 1 << kindShift(requireTypedView(this).kind); }
  reduce(callback: unknown, ...initial: unknown[]): unknown { return typedReduce(this, callback, initial, false); }
  reduceRight(callback: unknown, ...initial: unknown[]): unknown { return typedReduce(this, callback, initial, true); }
  find(callback: unknown, thisArg?: unknown): number | undefined { return typedFind(this, callback, false, false, thisArg) as number | undefined; }
  findIndex(callback: unknown, thisArg?: unknown): number { return typedFind(this, callback, false, true, thisArg) as number; }
  findLast(callback: unknown, thisArg?: unknown): number | undefined { return typedFind(this, callback, true, false, thisArg) as number | undefined; }
  findLastIndex(callback: unknown, thisArg?: unknown): number { return typedFind(this, callback, true, true, thisArg) as number; }
  at(index?: unknown): number | undefined { return typedAt(this, index) as number | undefined; }
  every(callback: unknown, thisArg?: unknown): boolean { return typedCallback(this, callback, 0, thisArg); }
  some(callback: unknown, thisArg?: unknown): boolean { return typedCallback(this, callback, 1, thisArg); }
  forEach(callback: unknown, thisArg?: unknown): void { typedCallback(this, callback, 2, thisArg); }
  join(separator?: unknown): string { return typedJoin(this, separator); }
  @reflect
  get buffer(): __BufferLike { return requireTypedView(this).buffer; }
  @reflect
  get byteOffset(): number { return __TypedArray.__byteOffset(this); }
  get byteLength(): number { return __TypedArray.__length(this) * (1 << kindShift(this.#state!.kind)); }
  @reflect
  get length(): number { return __TypedArray.__length(this); }
  values(): __TypedArrayIterator { return typedIterator(this, 1); }
  keys(): __TypedArrayIterator { return typedIterator(this, 0); }
  entries(): __TypedArrayIterator { return typedIterator(this, 2); }
  "@@iterator"(): __TypedArrayIterator { return typedIterator(this, 1); }
  set(source: unknown, offset?: unknown): void { typedSet(this, source, offset); }
  includes(searchElement: unknown, fromIndex?: unknown): boolean { return typedSearch(this, searchElement, fromIndex, true, 0) >= 0; }
  indexOf(searchElement: unknown, fromIndex?: unknown): number { return typedSearch(this, searchElement, fromIndex, true, 1); }
  lastIndexOf(searchElement: unknown, ...from: unknown[]): number {
    const count = arr.len(from);
    return typedSearch(this, searchElement, count === 0 ? undefined : arr.get(from, 0), count !== 0, 2);
  }
  sort(compare?: unknown): __TypedArray { return typedSort(this, compare, false) as __TypedArray; }
  toSorted(compare?: unknown): __TypedArray { return typedSort(this, compare, true) as __TypedArray; }
  with(index: unknown, value: unknown): __TypedArray { return typedWith(this, index, value) as __TypedArray; }
  toReversed(): __TypedArray { return typedToReversed(this) as __TypedArray; }
  reverse(): __TypedArray { return typedReverse(this) as __TypedArray; }
  fill(value: unknown, start?: unknown, end?: unknown): __TypedArray { return typedFill(this, value, start, end) as __TypedArray; }
  copyWithin(target?: unknown, start?: unknown, end?: unknown): __TypedArray { return typedCopyWithin(this, target, start, end) as __TypedArray; }
  slice(begin?: unknown, end?: unknown): __TypedArray { return typedSlice(this, begin, end) as __TypedArray; }
  subarray(begin?: unknown, end?: unknown): __TypedArray { return typedSubarray(this, begin, end) as __TypedArray; }
  // Uint8Array.prototype base64 / hex (uint8-base64.ts): on the shared base like every other method, so a borrowed method
  // reaches the receiver check (a TypeError for any other kind) before anything is cast.
  toBase64(options?: unknown): string { return __uint8ToBase64(this, options); }
  toHex(): string { return __uint8ToHex(this); }
  setFromBase64(string: unknown, options?: unknown): __SetFromResult { return __uint8SetFromBase64(this, string, options); }
  setFromHex(string: unknown): __SetFromResult { return __uint8SetFromHex(this, string); }
}

export class Uint8Array extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 1;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_U8); }
  // ES2026 base64 / hex (uint8-base64.ts); the prototype methods are on __TypedArray.
  static fromBase64(string: unknown, options?: unknown): Uint8Array { return __uint8FromBase64(string, options); }
  static fromHex(string: unknown): Uint8Array { return __uint8FromHex(string); }
}
export class Int8Array extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 1;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_I8); }
}
export class Uint8ClampedArray extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 1;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_U8C); }
}
export class Int16Array extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 2;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_I16); }
}
export class Uint16Array extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 2;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_U16); }
}
export class Int32Array extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 4;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_I32); }
}
export class Uint32Array extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 4;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_U32); }
}
export class Float32Array extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 4;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_F32); }
}
export class Float64Array extends __TypedArray {
  static readonly BYTES_PER_ELEMENT: number = 8;
  constructor(source?: unknown, byteOffset?: unknown, length?: unknown) { super(); initializeTypedView(this, source, byteOffset, length, K_F64); }
}

// Narrow TextEncoder bridge: only genuine unsigned byte views, never user properties.
// The runtime encodes (lithrt_string_encode_utf8, object/text_codec.rs): ASCII and well-formed UTF-8 payloads are
// copied as they are, anything else is one Rust loop; a lone surrogate becomes U+FFFD and a partial destination takes
// whole code points only. `read` counts the UTF-16 units of the bytes written (U+FFFD stands for one unit, a 4-byte
// sequence for a pair), which is what the encoder consumed.
export function __utf8Into(source: string, destination: unknown): number[] {
  const state = requireTypedView(destination);
  if (state.kind !== K_U8) throw new TypeError("TextEncoder destination must be Uint8Array");
  const capacity = state.length;
  if (capacity === 0) return [0, 0];
  const written = stringEncodeUtf8(source, state.token, state.start, capacity);
  if (written === 0) return [0, 0];
  return [str.isAscii(source) ? written : stringUtf8Units(state.token, state.start, written), written];
}

// TextEncoder.encode: a new Uint8Array with the UTF-8 of `source` (the length first, then one copy / encoding pass).
export function __utf8Encode(source: string): Uint8Array {
  const length = __utf8ByteLength(source);
  const output = new Uint8Array(length);
  if (length > 0) {
    const state = requireTypedView(output);
    stringEncodeUtf8(source, state.token, state.start, length);
  }
  return output;
}

// A real inherited join supplies the default; an explicit noncallable override must
// not be mistaken for that default. No limited `in` reflection is needed. GET once.
// Preserve raw return values so OrdinaryToPrimitive can accept undefined or try valueOf.
export function __utf8DefaultString(value: unknown): unknown[] {
  if (ArrayBuffer.__stateOf(value) !== null) return [true, "[object ArrayBuffer]"];
  if (SharedArrayBuffer.__stateOf(value) !== null) return [true, "[object SharedArrayBuffer]"];
  if (viewState(value) !== null) return [true, "[object DataView]"];
  const state = typedState(value);
  if (state === null) return [false, undefined];
  const join = (value as { join?: unknown }).join;
  if (is.function(join)) return [true, (join as (this: unknown) => unknown).call(value)];
  return [true, "[object " + kindName(state.kind) + "]"];
}

export function __validateDecodeSource(value: unknown): void {
  if (!is.undefined(value)) decodeSource(value);
}
// TextDecoder.decode's input as a view (undefined: null). The caller reads it with __rt_byteAt while the view keeps
// the buffer alive; no user code runs between this and the last read.
export function __decodeView(value: unknown): ViewState | null {
  return is.undefined(value) ? null : decodeSource(value);
}
export function __byteAt(view: ViewState, index: number): number {
  return bytes.loadU8(view.token, view.start + index);
}
// TextDecoder.decode's bytes [skip, skip + length) of `view` as a string, malformed sequences as U+FFFD, a BOM kept
// (lithrt_string_decode_utf8: ASCII and well-formed UTF-8 are copied as they are, UTF-8 stays UTF-8).
export function __decodeString(view: ViewState, skip: number, length: number): string {
  return length === 0 ? "" : stringDecodeUtf8(view.token, view.start + skip, length);
}
// The UTF-16 length of those bytes when they are well-formed UTF-8, else negative (lithrt_string_utf8_units).
export function __decodeUnits(view: ViewState, skip: number, length: number): number {
  return length === 0 ? 0 : stringUtf8Units(view.token, view.start + skip, length);
}

// A new Uint8Array with a copy of a BufferSource's bytes; null when `value` is not one.
export function __bytesOfBufferSource(value: unknown): Uint8Array | null {
  const t = typedState(value);
  if (t !== null) return copyOfBytes(t.token, t.start, t.length * (1 << kindShift(t.kind)));
  const b = bufferState(value);
  if (b !== null) return copyOfBytes(b.token, 0, b.size);
  const v = viewState(value);
  if (v !== null) return copyOfBytes(v.token, v.start, v.size);
  return null;
}

// Borrow the byte range of a BufferSource synchronously. The fresh view retains its backing buffer.
export function __cryptoView(value: unknown, integersOnly: boolean): Uint8Array | null {
  const t = typedState(value);
  if (t !== null) {
    if (integersOnly && (t.kind === K_F32 || t.kind === K_F64)) return null;
    return new Uint8Array(t.buffer, t.start, t.length * (1 << kindShift(t.kind)));
  }
  if (integersOnly) return null;
  const b = bufferState(value);
  if (b !== null) return new Uint8Array(value as __BufferLike);
  const v = viewState(value);
  return v === null ? null : new Uint8Array(v.buffer, v.start, v.size);
}

// ---- Atomics' target (ES ValidateIntegerTypedArray + ValidateAtomicAccess; atomics.ts) ----
export function __atomicAttached(t: TypedArrayState, op: string): void {
  if (bytes.isDetached(t.token)) throw new TypeError("Cannot perform Atomics." + op + " on a detached or out-of-bounds ArrayBuffer");
}

// Return the existing view state. Even the diagnostic name must stay off the success path.
export function __atomicView(ta: unknown, waitable: boolean, shared: boolean, op: string): TypedArrayState {
  const t = typedState(ta);
  if (t === null || (waitable ? t.kind !== K_I32 : t.kind === K_U8C || t.kind === K_F32 || t.kind === K_F64)) {
    const name = t === null ? "#<Object>" : "[object " + kindName(t.kind) + "]";
    throw new TypeError(name + (waitable ? " is not an int32 or BigInt64 typed array." : " is not an integer typed array."));
  }
  __atomicAttached(t, op);
  if (shared && SharedArrayBuffer.__stateOf(t.buffer) === null) {
    throw new TypeError("[object " + kindName(t.kind) + "] is not a shared typed array.");
  }
  return t;
}

export function __atomicOffset(t: TypedArrayState, index: unknown): number {
  // ValidateAtomicAccess uses the original length even if ToIndex detaches the buffer.
  const i = __toIntegerOrInfinity(__toNumber(index));
  if (!(i >= 0 && i < t.count)) throw new RangeError("Invalid atomic access index");
  return t.start + i * (1 << kindShift(t.kind));
}

export function __atomicSigned(kind: number): boolean {
  return kind === K_I8 || kind === K_I16 || kind === K_I32;
}

export function __viewByteOffset(value: unknown): number {
  const t = typedState(value);
  return t !== null ? t.start : requireView(value).start;
}

export function __isDetachedBuffer(buffer: ArrayBuffer): boolean {
  return bytes.isDetached(requireArrayBuffer(buffer).token);
}

export {
  ViewState as __rt_ViewState,
  ArrayBuffer as __lib_ArrayBuffer,
  DataView as __lib_DataView,
  SharedArrayBuffer as __lib_SharedArrayBuffer,
  Float32Array as __lib_Float32Array,
  Float64Array as __lib_Float64Array,
  Int16Array as __lib_Int16Array,
  Int32Array as __lib_Int32Array,
  Int8Array as __lib_Int8Array,
  Uint16Array as __lib_Uint16Array,
  Uint32Array as __lib_Uint32Array,
  Uint8Array as __lib_Uint8Array,
  Uint8ClampedArray as __lib_Uint8ClampedArray,
};


// RecordOut transfers an owned buffer, without constructing a typed-array view.
export function __rt_nativeArrayBuffer(bytes: Bytes): ArrayBuffer {
  return __bufferFromBytes(bytes);
}
