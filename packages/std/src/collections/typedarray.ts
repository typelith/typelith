import { __IteratorBase } from "./iter.js";
import { arr, bytes, internal, is } from "lith:internal:core";
import { mergeSort } from "./array.js";
import { RangeError, TypeError } from "../values/errors.js";
import { __typedElementGet, __toNumber, __textEncoderString, __rt_truthy } from "../values/core.js";
import { __toIntegerOrInfinity } from "../numbers/numconv.js";
import { __relIndex, __StrBuf } from "../values/util.js";
import { type __BufferLike, ArrayBuffer, SharedArrayBuffer, __TypedArray, __utf8DefaultString } from "../binary/buffer.js";
import { TypedArrayState, bufferState, toIndex, typedState, requireTypedView, validateTypedView, DETACHED, typedValue, typedStore, typedByteAt, loadElement, storeElement } from "./dataview.js";
import { bytesFind, bytesSortNumeric } from "lith:internal:runtime";
import { K_I8, K_I16, K_U16, K_I32, K_U32, K_F32, K_F64, kindShift, typedCreate, typedView, iteratorMethod, collectTypedValues, ArrayLikeSource, arrayLikeSource, arrayLikeGet } from "../binary/buffer-codec.js";

// A new zeroed buffer for `length` elements, and the receiver's view of all of it.
function allocateTypedView(receiver: unknown, length: number, kind: number): TypedArrayState {
  const buffer = new ArrayBuffer(length * (1 << kindShift(kind)));
  const state = new TypedArrayState(buffer, 0, length, kind);
  __TypedArray.__init(receiver as __TypedArray, state);
  return state;
}
function initializeTypedValues(receiver: unknown, source: unknown, kind: number): void {
  const method = is.array(source) || is.function(source) ? undefined : iteratorMethod(source);
  if (!is.array(source) && method === undefined) {
    // InitializeTypedArrayFromArrayLike: allocate first, then Get and convert one element at a time.
    const like = arrayLikeSource(source);
    const length = like.length;
    const state = allocateTypedView(receiver, length, kind);
    for (let i = 0; i < length; i++) typedStore(state, i, __toNumber(arrayLikeGet(like, i)));
    return;
  }
  const values = collectTypedValues(source, method);
  const size = arr.len(values);
  const state = allocateTypedView(receiver, size, kind);
  for (let i = 0; i < size; i++) typedStore(state, i, __toNumber(arr.get(values, i)));
}
export function initializeTypedView(receiver: unknown, source: unknown, byteOffset: unknown, length: unknown, kind: number): void {
  const from = typedState(source);
  if (from !== null) {
    // The typed-array constructor family reads internal state, never user length,
    // buffer, or iterator properties. Extra byteOffset/length arguments belong only to ArrayBuffer construction.
    const state = allocateTypedView(receiver, from.length, kind);
    if (from.kind === kind) copyElements(state, 0, from, 0, from.length);
    else for (let i = 0; i < from.length; i++) typedStore(state, i, typedValue(from, i));
    return;
  }
  const backing = bufferState(source);
  if (backing !== null) {
    const size = 1 << kindShift(kind);
    const offset = toIndex(byteOffset);
    if (offset % size !== 0) throw new RangeError("Start offset of a typed array must be a multiple of its element size");
    let count: number;
    if (length === undefined) {
      if (backing.size % size !== 0) throw new RangeError("Byte length of a typed array's buffer must be a multiple of its element size");
      if (offset > backing.size) throw new RangeError("Start offset is outside the bounds of the buffer");
      count = (backing.size - offset) / size;
    } else {
      // Unlike DataView, TypedArray converts an explicit length before testing a
      // positive out-of-bounds offset. Negative/invalid offsets still fail ToIndex first.
      count = toIndex(length);
      if (offset > backing.size || count > (backing.size - offset) / size) throw new RangeError("Invalid typed array length");
    }
    __TypedArray.__init(receiver as __TypedArray, new TypedArrayState(source as __BufferLike, offset, count, kind));
    return;
  }
  if (!(is.number(source) || is.string(source) || is.boolean(source) || is.undefined(source) || is.null(source))) {
    initializeTypedValues(receiver, source, kind);
    return;
  }
  allocateTypedView(receiver, toIndex(source), kind);
}
// %TypedArray%.from / of (ECMA-262 23.2.2.1 / 23.2.2.2). The static methods construct with
// `new this(length)` between the source steps and the element writes, so the constructor is the
// class the method is called through wherever the frontend resolves the static `this` to it.
class TypedFromSource {
  constructor(readonly values: unknown[] | null, readonly like: ArrayLikeSource | null, readonly length: number) {}
}
// Steps 3-8 up to the length: validate mapfn, then either IteratorToList the source (all
// iterator steps finish before construction) or read the array-like length.
export function typedFromSource(source: unknown, mapFn: unknown): TypedFromSource {
  if (!is.undefined(mapFn) && !is.function(mapFn)) throw new TypeError("TypedArray.from: mapper is not a function");
  if (is.null(source) || is.undefined(source)) throw new TypeError("Cannot convert undefined or null to object");
  // Number / Boolean prototypes have no @@iterator here; functions have neither @@iterator nor index keys.
  if (is.number(source) || is.boolean(source) || is.function(source)) {
    const like = arrayLikeSource(source);
    return new TypedFromSource(null, like, like.length);
  }
  let method: unknown = undefined;
  if (!is.array(source) && !is.string(source)) {
    method = iteratorMethod(source);
    if (method === undefined) {
      const like = arrayLikeSource(source);
      return new TypedFromSource(null, like, like.length);
    }
  }
  const values = collectTypedValues(source, method);
  return new TypedFromSource(values, null, arr.len(values));
}
// TypedArrayCreateFromConstructor's checks on the constructed object.
function typedCreated(target: unknown, length: number): TypedArrayState {
  const state = requireTypedView(target);
  if (state.length < length) throw new TypeError("Derived TypedArray constructor created an array which was too small");
  return state;
}
// Per element: the value (array-like: a live Get), the mapping call, then Set's ToNumber and write.
export function typedFromFill(target: unknown, source: TypedFromSource, mapFn: unknown, thisArg: unknown): void {
  const length = source.length;
  const state = typedCreated(target, length);
  const values = source.values;
  const like = source.like;
  const mapping = !is.undefined(mapFn);
  for (let i = 0; i < length; i++) {
    let value = values !== null ? arr.get(values, i) : arrayLikeGet(like as ArrayLikeSource, i);
    if (mapping) value = (mapFn as (this: unknown, value: unknown, index: number) => unknown).call(thisArg, value, i);
    typedStore(state, i, __toNumber(value));
  }
}
export function typedOfFill(target: unknown, items: unknown[]): void {
  const length = arr.len(items);
  const state = typedCreated(target, length);
  for (let i = 0; i < length; i++) typedStore(state, i, __toNumber(arr.get(items, i)));
}

// Same-kind copies use overlap-safe byte moves, including between views of one buffer.
function copyElements(to: TypedArrayState, toIndex_: number, from: TypedArrayState, fromIndex: number, count: number): void {
const size = 1 << kindShift(to.kind); bytes.copy(to.token, to.start + toIndex_ * size, from.token, from.start + fromIndex * size, count * size);
}
// Copies all of `from` to another kind. The caller has checked both ranges, and that they do not overlap.
function convertElements(to: TypedArrayState, toIndex_: number, from: TypedArrayState): void {
  const target = to.token;
  const source = from.token;
  const size = 1 << kindShift(to.kind);
  const width = 1 << kindShift(from.kind);
  const count = from.length;
  let at = to.start + toIndex_ * size;
  let read = from.start;
  for (let i = 0; i < count; i++) {
    storeElement(target, to.kind, at, loadElement(source, from.kind, read));
    at += size;
    read += width;
  }
}
export function typedSet(receiver: unknown, source: unknown, offset: unknown): void {
  const target = requireTypedView(receiver);
  const to = __toIntegerOrInfinity(__toNumber(offset));
  if (to < 0) throw new RangeError("Offset is out of bounds");
  const from = typedState(source);
  if (bytes.isDetached(target.token) || (from !== null && bytes.isDetached(from.token))) throw new TypeError(DETACHED);
  if (from !== null) {
    if (to > target.length || from.length > target.length - to) throw new RangeError("Offset is out of bounds");
    if (from.length === 0) return;
    if (from.kind === target.kind) {
      copyElements(target, to, from, 0, from.length);
      return;
    }
    // Two SAB shells may name the same shared block. Keep the snapshot whenever
    // byte ranges intersect and either identity or shared storage permits aliasing.
    const start = target.start + to * (1 << kindShift(target.kind));
    if (start >= from.start + from.length * (1 << kindShift(from.kind)) ||
        from.start >= start + from.length * (1 << kindShift(target.kind)) ||
        (target.token !== from.token && SharedArrayBuffer.__stateOf(from.buffer) === null)) {
      convertElements(target, to, from);
      return;
    }
    const values = arr.alloc(from.length);
    for (let i = 0; i < from.length; i++) arr.set(values, i, typedValue(from, i));
    for (let i = 0; i < from.length; i++) typedStore(target, to + i, arr.get(values, i) as number);
    return;
  }
  if (is.null(source) || is.undefined(source)) throw new TypeError("Cannot convert undefined or null to object");
  const like = arrayLikeSource(source);
  const length = like.length;
  if (to > target.length || length > target.length - to) throw new RangeError("Offset is out of bounds");
  // This is array-like set, not iterable construction: retain the original length,
  // but fetch each current element immediately before its conversion and write.
  let i = 0;
  if (is.array(source)) {
    // As long as the elements are numbers no user code runs, and the checks above hold.
    const values = source as unknown[];
    const size = 1 << kindShift(target.kind);
    const start = target.start + to * size;
    for (; i < length; i++) {
      const value = arr.get(values, i);
      if (!is.number(value)) break;
      storeElement(target.token, target.kind, start + i * size, value as number);
    }
  }
  for (; i < length; i++) typedStore(target, to + i, __toNumber(arrayLikeGet(like, i)));
}
// kind: 0 includes (SameValueZero), 1 indexOf, 2 lastIndexOf (strict equality).
export function typedSearch(receiver: unknown, search: unknown, from: unknown, hasFrom: boolean, kind: number): number {
  const state = validateTypedView(receiver);
  const length = state.length;
  // Validate the brand first, but do not convert fromIndex for an empty view.
  if (length === 0) return -1;
  const backwards = kind === 2;
  const n = backwards && !hasFrom ? length - 1 : __toIntegerOrInfinity(__toNumber(from));
  let index: number;
  if (backwards) {
    index = n >= 0 ? (n < length ? n : length - 1) : length + n;
    if (index < 0) return -1;
  } else {
    if (n >= length) return -1;
    index = n >= 0 ? n : (length + n > 0 ? length + n : 0);
  }
  // fromIndex's conversion may have detached the buffer, or written to it: the elements are read only now.
  typedByteAt(state, index);
  // The search value is never numerically coerced.
  if (!is.number(search)) return -1;
  const x = search as number;
  if (x !== x) return kind === 0 ? scanNaN(state, index, length) : -1;
  if (kindShift(state.kind) === 0) return findByte(state, index, x, backwards);
  return backwards ? scan(state, index, -1, -1, x) : scan(state, index, length, 1, x);
}
function findByte(state: TypedArrayState, index: number, x: number, backwards: boolean): number {
  const signed = state.kind === K_I8;
  if (x < (signed ? -128 : 0) || x > (signed ? 127 : 255) || x % 1 !== 0) return -1;
  const value = x < 0 ? x + 256 : x;
  if (backwards) return bytesFind(state.token, state.start, index + 1, value, true);
  const at = bytesFind(state.token, state.start + index, state.length - index, value, false);
  return at < 0 ? -1 : index + at;
}
// The first element equal to `x` on the way from `index` to before `end`, or -1. No user code runs, so the range stays
// checked; a loop for each kind keeps the comparison in registers.
function scan(state: TypedArrayState, index: number, end: number, step: number, x: number): number {
  const b = state.token;
  const start = state.start;
  let i = index;
  switch (state.kind) {
    case K_I16: for (; i !== end; i += step) if (bytes.loadI16(b, start + i * 2) === x) return i; return -1;
    case K_U16: for (; i !== end; i += step) if (bytes.loadU16(b, start + i * 2) === x) return i; return -1;
    case K_I32: for (; i !== end; i += step) if (bytes.loadI32(b, start + i * 4) === x) return i; return -1;
    case K_U32: for (; i !== end; i += step) if (bytes.loadU32(b, start + i * 4) === x) return i; return -1;
    case K_F32: for (; i !== end; i += step) if (bytes.loadF32(b, start + i * 4) === x) return i; return -1;
    case K_F64: for (; i !== end; i += step) if (bytes.loadF64(b, start + i * 8) === x) return i; return -1;
    default: throw new TypeError("not an element kind wider than a byte");
  }
}
function scanNaN(state: TypedArrayState, index: number, end: number): number {
  const b = state.token;
  const start = state.start;
  if (state.kind === K_F32) {
    for (let i = index; i < end; i++) { const value = bytes.loadF32(b, start + i * 4); if (value !== value) return i; }
  } else if (state.kind === K_F64) {
    for (let i = index; i < end; i++) { const value = bytes.loadF64(b, start + i * 8); if (value !== value) return i; }
  }
  return -1;
}
export function typedReverse(receiver: unknown): unknown {
  const state = validateTypedView(receiver);
  let left = 0;
  let right = state.length - 1;
  while (left < right) {
    const a = typedValue(state, left);
    const b = typedValue(state, right);
    typedStore(state, left, b);
    typedStore(state, right, a);
    left++;
    right--;
  }
  return receiver;
}
export function typedToReversed(receiver: unknown): unknown {
  const state = validateTypedView(receiver);
  const length = state.length;
  // TypedArray.toReversed uses the intrinsic element kind, never species.
  const out = typedCreate(state.kind, length);
  const target = requireTypedView(out);
  for (let i = 0; i < length; i++) typedStore(target, i, typedValue(state, length - 1 - i));
  return out;
}
export function typedWith(receiver: unknown, index: unknown, value: unknown): unknown {
  const state = validateTypedView(receiver);
  const length = state.length;
  const relative = __toIntegerOrInfinity(__toNumber(index));
  // Conversion precedes the index range check, even for an empty view.
  const numberValue = __toNumber(value);
  const actual = relative >= 0 ? relative : length + relative;
  if (actual < 0 || actual >= length) throw new RangeError("Invalid typed array index");
  const out = typedCreate(state.kind, length);
  const target = requireTypedView(out);
  copyElements(target, 0, state, 0, length);
  typedStore(target, actual, numberValue);
  return out;
}
export function typedSort(receiver: unknown, compare: unknown, copy: boolean): unknown {
  // Comparator validation precedes receiver validation, even on empty views.
  if (compare !== undefined && !is.function(compare)) throw new TypeError("TypedArray comparator must be callable");
  const state = validateTypedView(receiver);
  const length = state.length;
  const out = copy ? typedCreate(state.kind, length) : receiver;
  const target = copy ? requireTypedView(out) : state;
  if (compare === undefined) {
    if (copy) copyElements(target, 0, state, 0, length);
    const k = state.kind;
    if (length > 1) bytesSortNumeric(target.token, target.start, length, 1 << kindShift(k),
      k === K_I8 || k === K_I16 || k === K_I32, k === K_F32 || k === K_F64);
    return out;
  }
  const values = arr.alloc(length);
  for (let i = 0; i < length; i++) arr.set(values, i, typedValue(state, i));
  const scratch = arr.alloc(length);
  const f = compare as (a: number, b: number) => unknown;
  const sorted = mergeSort(values, scratch, length, (a: unknown, b: unknown): number => {
    const result = __toNumber(f(a as number, b as number));
    return result !== result ? 0 : result;
  });
  // No partial writeback if a comparison or its result conversion throws.
  for (let i = 0; i < length; i++) typedStore(target, i, arr.get(sorted, i) as number);
  return out;
}
const FILL_BLOCK = 2048;
export function typedFill(receiver: unknown, value: unknown, start: unknown, end: unknown): unknown {
  const state = validateTypedView(receiver);
  // TypedArray.fill converts value first, even when the resulting range is empty.
  const n = __toNumber(value);
  const from = __relIndex(__toNumber(start), state.length);
  const to = end === undefined ? state.length : __relIndex(__toNumber(end), state.length);
  if (to > from) {
    typedStore(state, from, n);
    if (kindShift(state.kind) === 0) bytes.fill(state.token, state.start + from, to - from, bytes.loadU8(state.token, state.start + from));
    else {
      // What is filled already is copied behind itself, twice as much each time while it stays in the cache.
      const count = to - from;
      for (let done = 1; done < count; done += FILL_BLOCK < done ? FILL_BLOCK : done) {
        const rest = count - done;
        const block = done < FILL_BLOCK ? done : FILL_BLOCK;
        copyElements(state, from + done, state, from, block < rest ? block : rest);
      }
    }
  }
  return receiver;
}
export function typedCopyWithin(receiver: unknown, target: unknown, start: unknown, end: unknown): unknown {
  const state = validateTypedView(receiver);
  const to = __relIndex(__toNumber(target), state.length);
  const from = __relIndex(__toNumber(start), state.length);
  const final = end === undefined ? state.length : __relIndex(__toNumber(end), state.length);
  const available = state.length - to;
  const count = final - from < available ? final - from : available;
  if (count > 0) copyElements(state, to, state, from, count);
  return receiver;
}
export function typedSlice(receiver: unknown, begin: unknown, end: unknown): unknown {
  const state = validateTypedView(receiver);
  const from = __relIndex(__toNumber(begin), state.length);
  const to = end === undefined ? state.length : __relIndex(__toNumber(end), state.length);
  const length = to > from ? to - from : 0;
  // Species construction remains outside this subset; preserve the real
  // kind, never a user-controlled constructor or instance getter.
  const out = typedCreate(state.kind, length);
  if (length > 0) copyElements(requireTypedView(out), 0, state, from, length);
  return out;
}
export function typedSubarray(receiver: unknown, begin: unknown, end: unknown): unknown {
  const state = requireTypedView(receiver);
  const from = __relIndex(__toNumber(begin), state.length);
  const to = end === undefined ? state.length : __relIndex(__toNumber(end), state.length);
  const length = to > from ? to - from : 0;
  if (bytes.isDetached(state.token)) throw new TypeError(DETACHED);
  return typedView(state.kind, state.buffer, state.start + from * (1 << kindShift(state.kind)), length);
}

// values() / keys() / entries() validate the receiver (ValidateTypedArray): a detached buffer is a TypeError.
export const DETACHED_ITERATION = "Cannot iterate a typed array whose buffer is detached";
export function typedIterator(receiver: unknown, kind: number): __TypedArrayIterator {
  const view = requireTypedView(receiver);
  if (bytes.isDetached(view.token)) throw new TypeError(DETACHED_ITERATION);
  return new __TypedArrayIterator(view, kind);
}
export class __TypedArrayIterator extends __IteratorBase {
  override get "@@toStringTag"(): string { return "Array Iterator"; }
  #view: TypedArrayState | null;
  #kind: number;
  #index: number = 0;
  constructor(view: TypedArrayState, kind: number) {
    super();
    this.#view = view;
    this.#kind = kind;
  }
  next(): { value: unknown; done: boolean } {
    const view = this.#view;
    if (view === null) return { value: undefined, done: true };
    const index = this.#index;
    // A step on a detached buffer throws; done stays sticky (a finished iterator no longer holds the view).
    if (bytes.isDetached(view.token)) throw new TypeError(DETACHED_ITERATION);
    if (index >= view.count) {
      // Done is sticky and no longer retains the backing buffer through iterator state.
      this.#view = null;
      return { value: undefined, done: true };
    }
    this.#index = index + 1;
    const kind = this.#kind;
    if (kind === 0) return { value: index, done: false };
    const value = typedValue(view, index);
    if (kind === 1) return { value: value, done: false };
    const entry = arr.alloc(2);
    arr.set(entry, 0, index);
    arr.set(entry, 1, value);
    return { value: entry, done: false };
  }
  // The frontend lowers Symbol.iterator to this shared runtime protocol name.
  "@@iterator"(): __TypedArrayIterator { return this; }
}

export function typedAt(receiver: unknown, index: unknown): unknown {
  const state = validateTypedView(receiver);
  const length = state.length;
  // Even an empty view converts index, unlike the search methods' early return.
  const relative = __toIntegerOrInfinity(__toNumber(index));
  const actual = relative >= 0 ? relative : length + relative;
  if (actual < 0 || actual >= length) return undefined;
  return typedValue(state, actual);
}

// Callbacks can detach the buffer. After initial validation, ordinary indexed reads can yield undefined.
type ElementCallback = (this: unknown, value: unknown, index: number, array: unknown) => unknown;
function elementCallback(callback: unknown): ElementCallback {
  if (!is.function(callback)) throw new TypeError("TypedArray callback must be callable");
  return callback as ElementCallback;
}

// kind: 0 every, 1 some, 2 forEach. No intermediate element snapshots.
export function typedCallback(receiver: unknown, callback: unknown, kind: number, thisArg: unknown): boolean {
  const state = validateTypedView(receiver);
  const length = state.length;
  const f = elementCallback(callback);
  for (let i = 0; i < length; i++) {
    const result = f.call(thisArg, __typedElementGet(receiver, i), i, receiver);
    if (kind === 0 && !__rt_truthy(result)) return false;
    if (kind === 1 && __rt_truthy(result)) return true;
  }
  return kind === 0;
}

// Capture the visited value before callbacks can mutate shared backing.
export function typedFind(receiver: unknown, callback: unknown, backwards: boolean, indexResult: boolean, thisArg: unknown): unknown {
  const state = validateTypedView(receiver);
  const length = state.length;
  const f = elementCallback(callback);
  for (let n = 0; n < length; n++) {
    const index = backwards ? length - 1 - n : n;
    const value = __typedElementGet(receiver, index);
    if (__rt_truthy(f.call(thisArg, value, index, receiver))) return indexResult ? index : value;
  }
  return indexResult ? -1 : undefined;
}

export function typedReduce(receiver: unknown, callback: unknown, initial: unknown[], backwards: boolean): unknown {
  const state = validateTypedView(receiver);
  const length = state.length;
  if (!is.function(callback)) throw new TypeError("TypedArray callback must be callable");
  const f = callback as (accumulator: unknown, value: unknown, index: number, array: unknown) => unknown;
  let count = 0;
  let accumulator: unknown = undefined;
  if (arr.len(initial) > 0) accumulator = arr.get(initial, 0);
  else {
    if (length === 0) throw new TypeError("Reduce of empty array with no initial value");
    accumulator = typedValue(state, backwards ? length - 1 : 0);
    count = 1;
  }
  for (; count < length; count++) {
    const index = backwards ? length - 1 - count : count;
    accumulator = f(accumulator, __typedElementGet(receiver, index), index, receiver);
  }
  return accumulator;
}

export function typedMap(receiver: unknown, callback: unknown, thisArg: unknown): unknown {
  const state = validateTypedView(receiver);
  const length = state.length;
  const f = elementCallback(callback);
  // Fixed-kind subset: allocation precedes callbacks, but species is not consulted.
  const out = typedCreate(state.kind, length);
  const target = requireTypedView(out);
  for (let i = 0; i < length; i++) {
    const mapped = f.call(thisArg, __typedElementGet(receiver, i), i, receiver);
    // Convert immediately: valueOf may mutate bytes that the next callback reads.
    typedStore(target, i, __toNumber(mapped));
  }
  return out;
}

export function typedFilter(receiver: unknown, callback: unknown, thisArg: unknown): unknown {
  const state = validateTypedView(receiver);
  const length = state.length;
  const f = elementCallback(callback);
  const kept = arr.alloc(0);
  let count = 0;
  for (let i = 0; i < length; i++) {
    const value = __typedElementGet(receiver, i);
    if (__rt_truthy(f.call(thisArg, value, i, receiver))) {
      // Keep the pre-callback value, even if the predicate overwrote this byte.
      arr.setLen(kept, count + 1);
      arr.set(kept, count, value);
      count++;
    }
  }
  // Fixed-kind subset, with result allocation only after all predicates succeed.
  const out = typedCreate(state.kind, count);
  const target = requireTypedView(out);
  for (let i = 0; i < count; i++) typedStore(target, i, __toNumber(arr.get(kept, i)));
  return out;
}

export function typedJoin(receiver: unknown, separator: unknown): string {
  const state = validateTypedView(receiver);
  const length = state.length;
  const sep = is.undefined(separator) ? "," : __textEncoderString(separator, __utf8DefaultString);
  if (length === 0) return "";
  const result = new __StrBuf(32);
  for (let i = 0; i < length; i++) {
    if (i > 0) result.puts(sep);
    result.putNumber(typedValue(state, i));
  }
  return result.done();
}
