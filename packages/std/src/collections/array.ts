import { arrayShift } from "lith:internal:runtime";
import { arr, is, str, f64 } from "lith:internal:core";
// Array methods (packages/std/lib.d.ts `Array` / `ReadonlyArray`), bound as
// `xs.foo(a)` -> `Array$foo(xs, a)`. Arrays are dense (no holes).

import { RangeError, TypeError } from "../values/errors.js";
import { __arrayJoin, __toNumber, __rt_toString, __textEncoderString } from "../values/core.js";
import { __objKeys, __objValue } from "../values/object.js";
import { __sameValueZero, __strictEquals } from "../values/equality.js";
import { __numberToString, __stringToNumber, __toIntegerOrInfinity } from "../numbers/numconv.js";
import { __relIndex } from "../values/util.js";


function elem<T>(a: T[], i: number): T {
  return arr.get(a, i) as T;
}

// JS writes the length even when it does not change, which a frozen array refuses.
function writeLength(self: unknown[], len: number): undefined {
  arr.setLen(self, len);
  return undefined;
}

export function Array$push<T>(self: T[], ...items: T[]): number {
  const len = arr.len(self);
  const n = arr.len(items);
  // Check each value before appending it. A caught TypeError retains only the
  // successful prefix, matching the literal-push path; never expose empty slots.
  for (let i = 0; i < n; i++) arr.push(self, arr.get(items, i));
  if (n === 0) writeLength(self, len);
  return len + n;
}

export function Array$pop<T>(self: T[]): T | undefined {
  const len = arr.len(self);
  if (len === 0) return writeLength(self, 0);
  const v = elem(self, len - 1);
  arr.setLen(self, len - 1);
  return v;
}

export function Array$shift<T>(self: T[]): T | undefined {
  const len = arr.len(self);
  if (len === 0) return writeLength(self, 0);
  const v = elem(self, 0);
  arrayShift(self);
  return v;
}

export function Array$unshift<T>(self: T[], ...items: T[]): number {
  const len = arr.len(self);
  const n = arr.len(items);
  arr.setLen(self, len + n);
  if (n === 0) return len;
  arr.copy(self, n, self, 0, len);
  arr.copy(self, 0, items, 0, n);
  return len + n;
}

export function Array$slice<T>(self: T[], start?: number, end?: number): T[] {
  const len = arr.len(self);
  let from = 0;
  if (start !== undefined) from = __relIndex(start, len);
  let to = len;
  if (end !== undefined) to = __relIndex(end, len);
  const n = to > from ? to - from : 0;
  // Same storage as the receiver (when array-keep-storage proves it; otherwise reference storage)
  return arr.copyOf(self, from, n) as T[];
}

// splice(start?, deleteCount?, ...items): the rest parameter counts the arguments (splice() deletes nothing,
// splice(start) deletes to the end, splice(start, undefined) deletes nothing).
export function Array$splice<T>(self: T[], ...args: unknown[]): T[] {
  const len = arr.len(self);
  const nargs = arr.len(args);
  const from = nargs > 0 ? __relIndex(__toNumber(arr.get(args, 0)), len) : 0;
  let del = 0;
  if (nargs === 1) {
    del = len - from;
  } else if (nargs > 1) {
    del = __toIntegerOrInfinity(__toNumber(arr.get(args, 1)));
    if (del < 0) del = 0;
    if (del > len - from) del = len - from;
  }
  const removed = arr.copyOf(self, from, del) as T[]; // storage of the receiver (array-keep-storage)
  const n = nargs > 2 ? nargs - 2 : 0;
  const newLen = len - del + n;
  if (n > del) {
    arr.setLen(self, newLen);
    arr.copy(self, from + n, self, from + del, len - from - del);
  } else if (n < del) {
    arr.copy(self, from + n, self, from + del, len - from - del);
    arr.setLen(self, newLen);
  } else if (n === 0) {
    arr.setLen(self, len);
  }
  for (let i = 0; i < n; i++) arr.set(self, from + i, arr.get(args, i + 2));
  return removed;
}

// The result stays in reference storage (not arr.copyOf, array-keep-storage): items mix arrays and non-arrays and TFA does not separate the two paths of is.array,
// so it would count the array itself as an element written into the result, the result could not be proven, and one such copy stops the whole program from keeping storage.
export function Array$concat<T>(self: T[], ...items: unknown[]): T[] {
  let total = arr.len(self);
  const n = arr.len(items);
  for (let i = 0; i < n; i++) {
    const it = arr.get(items, i);
    total += is.array(it) ? arr.len(it as unknown[]) : 1;
  }
  const r = arr.alloc(total) as T[];
  const la = arr.len(self);
  arr.copy(r, 0, self, 0, la);
  let p = la;
  for (let i = 0; i < n; i++) {
    const it = arr.get(items, i);
    if (is.array(it)) {
      const sub = it as unknown[];
      const ls = arr.len(sub);
      arr.copy(r, p, sub, 0, ls);
      p += ls;
    } else {
      arr.set(r, p, it);
      p++;
    }
  }
  return r;
}

export function Array$indexOf<T>(self: T[], x: T, from?: number): number {
  const len = arr.len(self);
  let k = 0;
  if (from !== undefined) k = __relIndex(from, len);
  for (let i = k; i < len; i++) {
    if (__strictEquals(arr.get(self, i), x)) return i;
  }
  return -1;
}

// lastIndexOf(x) searches from the end; lastIndexOf(x, undefined) from index 0 (the rest
// parameter tells the two apart).
// The elements of `from` are unknown: `lastIndexOf(x, undefined)` is legal TS (optional parameter) and the spec applies ToIntegerOrInfinity to it
// (ToNumber first, JS_COERCE); declared as number[], undefined would throw at the check where a value enters f64.
export function Array$lastIndexOf<T>(self: T[], x: T, ...from: unknown[]): number {
  const len = arr.len(self);
  if (len === 0) return -1;
  let k = len - 1;
  if (arr.len(from) > 0) {
    const n = __toIntegerOrInfinity(__toNumber(arr.get(from, 0)));
    if (n >= 0) {
      k = n < len - 1 ? n : len - 1;
    } else {
      k = len + n;
    }
  }
  for (let i = k; i >= 0; i--) {
    if (__strictEquals(arr.get(self, i), x)) return i;
  }
  return -1;
}

export function Array$includes<T>(self: T[], x: T, from?: number): boolean {
  const len = arr.len(self);
  let k = 0;
  if (from !== undefined) k = __relIndex(from, len);
  for (let i = k; i < len; i++) {
    if (__sameValueZero(arr.get(self, i), x)) return true;
  }
  return false;
}

export function Array$join<T>(self: T[], sep?: unknown): string {
  const n = arr.len(self);
  const s = sep === undefined ? "," : __textEncoderString(sep, () => [false, undefined]);
  return __arrayJoin(self, s, n);
}

// A shared method value: the receiver is supplied at the call, rather than captured at the read.
function join(this: unknown, separator?: unknown): string {
  if (!is.array(this)) throw new TypeError("Array.prototype.join called on incompatible receiver");
  return Array$join(this as unknown[], separator);
}
export function __rt_value_Array$prototype$join(self: unknown): (this: unknown, separator?: unknown) => string {
  if (!is.array(self)) throw new TypeError("Cannot read properties of null or undefined");
  return join;
}

export function Array$reverse<T>(self: T[]): T[] {
  const len = arr.len(self);
  let i = 0;
  let j = len - 1;
  while (i < j) {
    const t = arr.get(self, i);
    arr.set(self, i, arr.get(self, j));
    arr.set(self, j, t);
    i++;
    j--;
  }
  return self;
}

function defaultCompare(x: unknown, y: unknown): number {
  return str.compare(__rt_toString(x), __rt_toString(y));
}

// Stable bottom-up merge sort. The caller supplies both work arrays.
export function mergeSort(src: unknown[], to: unknown[], n: number, cmp: (a: unknown, b: unknown) => number): unknown[] {
  let from = src;
  // insertion sort of runs of 8
  for (let lo = 0; lo < n; lo += 8) {
    const hi = lo + 8 < n ? lo + 8 : n;
    for (let i = lo + 1; i < hi; i++) {
      const v = arr.get(from, i);
      let j = i - 1;
      while (j >= lo) {
        const w = arr.get(from, j);
        if (cmp(w, v) <= 0) break;
        arr.set(from, j + 1, w);
        j--;
      }
      arr.set(from, j + 1, v);
    }
  }
  for (let width = 8; width < n; width *= 2) {
    for (let lo = 0; lo < n; lo += 2 * width) {
      const mid = lo + width < n ? lo + width : n;
      const hi = mid + width < n ? mid + width : n;
      let i = lo;
      let j = mid;
      let k = lo;
      while (i < mid && j < hi) {
        const x = arr.get(from, i);
        const y = arr.get(from, j);
        if (cmp(x, y) > 0) {
          arr.set(to, k, y);
          j++;
        } else {
          arr.set(to, k, x);
          i++;
        }
        k++;
      }
      while (i < mid) {
        arr.set(to, k, arr.get(from, i));
        i++;
        k++;
      }
      while (j < hi) {
        arr.set(to, k, arr.get(from, j));
        j++;
        k++;
      }
    }
    const t = from;
    from = to;
    to = t;
  }
  return from;
}

export function Array$sort<T>(self: T[], cmp?: (x: T, y: T) => number): T[] {
  if (arr.len(self) < 2) return self; // nothing is written, which a frozen array allows
  if (cmp === undefined) {
    const n = arr.len(self);
    // Only primitive numbers have side-effect-free decimal conversion. Sort
    // indices stably so equal keys (including ±0) retain their original values.
    if (n >= 16) {
      for (let i = 0; i < n; i++) {
        if (!is.number(arr.get(self, i))) return sortWith(self, defaultCompare);
      }
      const keys = arr.alloc(n);
      const order = arr.alloc(n);
      for (let i = 0; i < n; i++) {
        arr.set(keys, i, __rt_toString(arr.get(self, i)));
        arr.set(order, i, i);
      }
      const tmp = arr.alloc(n);
      const sorted = mergeSort(order, tmp, n, (a: unknown, b: unknown): number =>
        str.compare(arr.get(keys, a as number) as string, arr.get(keys, b as number) as string));
      const out = sorted === order ? tmp : order;
      for (let i = 0; i < n; i++) arr.set(out, i, arr.get(self, arr.get(sorted, i) as number));
      for (let i = 0; i < n; i++) arr.set(self, i, arr.get(out, i));
      return self;
    }
    return sortWith(self, defaultCompare);
  }
  const user = cmp;
  return sortWith(self, (x: unknown, y: unknown): number => {
    const r = user(x as T, y as T);
    return r !== r ? 0 : r;
  });
}

// Leave undefined elements out of comparisons and put them last.
function sortWith<T>(a: T[], cmp: (x: unknown, y: unknown) => number): T[] {
  const len = arr.len(a);
  let from = arr.alloc(len) as unknown[];
  let n = 0;
  for (let i = 0; i < len; i++) {
    const v = arr.get(a, i);
    if (!is.undefined(v)) {
      arr.set(from, n, v);
      n++;
    }
  }
  from = mergeSort(from, arr.alloc(n), n, cmp);
  for (let i = 0; i < n; i++) arr.set(a, i, arr.get(from, i));
  for (let i = n; i < len; i++) arr.set(a, i, undefined);
  return a;
}

export function Array$fill<T>(self: T[], v: T, start?: number, end?: number): T[] {
  const len = arr.len(self);
  let from = 0;
  if (start !== undefined) from = __relIndex(start, len);
  let to = len;
  if (end !== undefined) to = __relIndex(end, len);
  arr.fill(self, v, from, to);
  return self;
}

// ---- callback methods ----------------------------------------------------------------
// `thisArg` is the callback's receiver (`f.call(thisArg, …)`, FLAG_CALL_THIS; the call site checked that it fits
// the callback's `this: T`, and a callback without `this` ignores it); predicates may return any value (ToBoolean).
// Like JS, iteration stops at the original length and re-reads the length on every step
// (elements appended by the callback are not visited, removed ones are skipped).

export function Array$map<T, U>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => U, thisArg?: unknown): U[] {
  const len = arr.len(self);
  // Number storage with room for len elements and length 0: number results stay unboxed (and filter's copy keeps the
  // storage); the first non-number result widens the storage in place, as any array write does (0 elements to convert
  // when it is the first one). The storage kind is representation only: the result is the same array either way.
  const nums: number[] = [];
  arr.setLen(nums, len);
  arr.setLen(nums, 0);
  const r = nums as unknown as U[];
  for (let i = 0; i < len && i < arr.len(self); i++) arr.push(r, f.call(thisArg, elem(self, i), i, self));
  // the receiver shrank under the callback: JS leaves the rest as holes, read as undefined
  while (arr.len(r) < len) arr.push(r, undefined);
  return r;
}

export function Array$filter<T>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): T[] {
  const len = arr.len(self);
  const r = arr.copyOf(self, 0, 0) as T[]; // empty array with the receiver's storage (array-keep-storage)
  for (let i = 0; i < len && i < arr.len(self); i++) {
    const v = elem(self, i);
    if (f.call(thisArg, v, i, self)) {
      arr.push(r, v);
    }
  }
  return r;
}

export function Array$forEach<T>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => void, thisArg?: unknown): void {
  const len = arr.len(self);
  for (let i = 0; i < len && i < arr.len(self); i++) f.call(thisArg, elem(self, i), i, self);
}

export function Array$some<T>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): boolean {
  const len = arr.len(self);
  for (let i = 0; i < len && i < arr.len(self); i++) {
    if (f.call(thisArg, elem(self, i), i, self)) return true;
  }
  return false;
}

export function Array$every<T>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): boolean {
  const len = arr.len(self);
  for (let i = 0; i < len && i < arr.len(self); i++) {
    if (!f.call(thisArg, elem(self, i), i, self)) return false;
  }
  return true;
}

// find / findIndex / findLast / findLastIndex visit every index of the original length
// (reading undefined past the current end), as in JS.
function elemOrUndef<T>(a: T[], i: number): T {
  return i < arr.len(a) ? elem(a, i) : (undefined as T);
}

export function Array$find<T>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): T | undefined {
  const len = arr.len(self);
  for (let i = 0; i < len; i++) {
    const v = elemOrUndef(self, i);
    if (f.call(thisArg, v, i, self)) return v;
  }
  return undefined;
}

export function Array$findIndex<T>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): number {
  const len = arr.len(self);
  for (let i = 0; i < len; i++) {
    if (f.call(thisArg, elemOrUndef(self, i), i, self)) return i;
  }
  return -1;
}

export function Array$findLast<T>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): T | undefined {
  for (let i = arr.len(self) - 1; i >= 0; i--) {
    const v = elemOrUndef(self, i);
    if (f.call(thisArg, v, i, self)) return v;
  }
  return undefined;
}

export function Array$findLastIndex<T>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): number {
  for (let i = arr.len(self) - 1; i >= 0; i--) {
    if (f.call(thisArg, elemOrUndef(self, i), i, self)) return i;
  }
  return -1;
}

// reduce(f) / reduce(f, init): the rest parameter tells a missing initial value from undefined.
export function Array$reduce<T>(self: T[], f: (acc: unknown, x: T, i: number, arr: T[]) => unknown, ...init: unknown[]): unknown {
  const len = arr.len(self);
  let i = 0;
  let acc: unknown = undefined;
  if (arr.len(init) > 0) {
    acc = arr.get(init, 0);
  } else {
    if (len === 0) throw new TypeError("Reduce of empty array with no initial value");
    acc = arr.get(self, 0);
    i = 1;
  }
  for (; i < len && i < arr.len(self); i++) acc = f(acc, elem(self, i), i, self);
  return acc;
}

export function Array$reduceRight<T>(self: T[], f: (acc: unknown, x: T, i: number, arr: T[]) => unknown, ...init: unknown[]): unknown {
  let i = arr.len(self) - 1;
  let acc: unknown = undefined;
  if (arr.len(init) > 0) {
    acc = arr.get(init, 0);
  } else {
    if (i < 0) throw new TypeError("Reduce of empty array with no initial value");
    acc = arr.get(self, i);
    i--;
  }
  for (; i >= 0; i--) {
    if (i < arr.len(self)) acc = f(acc, elem(self, i), i, self);
  }
  return acc;
}

function flattenInto<T>(out: unknown[], src: T[], depth: number): void {
  const n = arr.len(src);
  for (let i = 0; i < n; i++) {
    const v = arr.get(src, i);
    if (depth > 0 && is.array(v)) {
      flattenInto(out, v as unknown[], depth - 1);
    } else {
      arr.push(out, v);
    }
  }
}

export function Array$flat<T>(self: T[], depth?: number): unknown[] {
  let d = 1;
  if (depth !== undefined) {
    d = __toIntegerOrInfinity(depth);
    if (d < 0) d = 0;
  }
  const out = arr.alloc(0);
  flattenInto(out, self, d);
  return out;
}

export function Array$flatMap<T, U>(self: T[], f: (this: unknown, x: T, i: number, arr: T[]) => unknown, thisArg?: unknown): U[] {
  const len = arr.len(self);
  const out = arr.alloc(0);
  for (let i = 0; i < len && i < arr.len(self); i++) {
    const v = f.call(thisArg, elem(self, i), i, self);
    if (is.array(v)) {
      flattenInto(out, v as unknown[], 0);
    } else {
      arr.push(out, v);
    }
  }
  return out as U[];
}

// ---- non-mutating copies (ES2023) and element access -----------------------------------

function copyOf<T>(a: T[]): T[] {
  const n = arr.len(a);
  const r = arr.alloc(n) as T[];
  for (let i = 0; i < n; i++) arr.set(r, i, arr.get(a, i));
  return r;
}

export function Array$at<T>(self: T[], i: number): T | undefined {
  const len = arr.len(self);
  let k = __toIntegerOrInfinity(i);
  if (k < 0) k += len;
  if (k < 0 || k >= len) return undefined;
  return elem(self, k);
}

export function Array$toReversed<T>(self: T[]): T[] {
  return Array$reverse(arr.copyOf(self, 0, arr.len(self)) as T[]); // storage of the receiver (array-keep-storage)
}

// The copy is in reference storage (not arr.copyOf): sortWith writes back through a reference-storage workspace and writes undefined at the end, so TFA cannot prove the copy can hold it (array-keep-storage)
export function Array$toSorted<T>(self: T[], cmp?: (x: T, y: T) => number): T[] {
  return Array$sort(copyOf(self), cmp);
}

// toSpliced(start?, deleteCount?, ...items): the rest parameter tells a missing deleteCount
// (delete to the end) from an explicit undefined (delete nothing).
export function Array$toSpliced<T>(self: T[], ...args: unknown[]): T[] {
  const len = arr.len(self);
  const nargs = arr.len(args);
  let from = 0;
  if (nargs > 0) from = __relIndex(__toNumber(arr.get(args, 0)), len);
  let skip = 0;
  if (nargs === 1) {
    skip = len - from;
  } else if (nargs > 1) {
    skip = __toIntegerOrInfinity(__toNumber(arr.get(args, 1)));
    if (skip < 0) skip = 0;
    if (skip > len - from) skip = len - from;
  }
  const ins = nargs > 2 ? nargs - 2 : 0;
  const newLen = len + ins - skip;
  if (newLen > 9007199254740991) throw new TypeError("Invalid array length");
  const r = arr.alloc(newLen) as T[];
  let k = 0;
  for (let i = 0; i < from; i++) arr.set(r, k++, arr.get(self, i));
  for (let i = 0; i < ins; i++) arr.set(r, k++, arr.get(args, i + 2));
  for (let i = from + skip; i < len; i++) arr.set(r, k++, arr.get(self, i));
  return r;
}

export function Array$with<T>(self: T[], index: number, value: T): T[] {
  const len = arr.len(self);
  const rel = __toIntegerOrInfinity(index);
  const k = rel >= 0 ? rel : len + rel;
  if (k >= len || k < 0) throw new RangeError(str.concat("Invalid index : ", __numberToString(index)));
  const r = arr.copyOf(self, 0, len) as T[]; // storage of the receiver (array-keep-storage)
  arr.set(r, k, value);
  return r;
}

export function Array$toString<T>(self: T[]): string {
  return __arrayJoin(self, ",", arr.len(self));
}

export function Array$copyWithin<T>(self: T[], target: number, start: number, end?: number): T[] {
  const len = arr.len(self);
  const to = __relIndex(target, len);
  const from = __relIndex(start, len);
  const fin = end === undefined ? len : __relIndex(end, len);
  const count = fin - from < len - to ? fin - from : len - to;
  if (count > 0) arr.copy(self, to, self, from, count);
  return self;
}

export function ArrayCtor$isArray(x: unknown): boolean {
  return is.array(x);
}

// `new Array(n)` / `Array(n)` with a single number: n undefined elements (arrays are dense:
// no holes); with any other arguments: an array of the arguments.
function arrayFromArgs(args: unknown[]): unknown[] {
  const nargs = arr.len(args);
  if (nargs === 1) {
    const v = arr.get(args, 0);
    if (is.number(v)) {
      const n = v as number;
      if (!(n >= 0 && n <= 4294967295 && f64.trunc(n) === n)) throw new RangeError("Invalid array length");
      return arr.alloc(n);
    }
  }
  const r = arr.alloc(nargs);
  for (let i = 0; i < nargs; i++) arr.set(r, i, arr.get(args, i));
  return r;
}

export function ArrayCtor$new(...args: unknown[]): unknown[] {
  return arrayFromArgs(args);
}

export function ArrayCtor$call(...args: unknown[]): unknown[] {
  return arrayFromArgs(args);
}

export function ArrayCtor$of<T>(...items: T[]): T[] {
  return copyOf(items);
}

// The elements of an array-like object for Array.from: `lenV` is its `length` property
// (read by the caller through a structural view), the elements are its own index keys
// "0".."length-1" (missing ones read as undefined; there is no prototype chain).
export function __arrayLikeToArray(o: unknown, lenV: unknown): unknown[] {
  const len = __toIntegerOrInfinity(__toNumber(lenV));
  if (!(len > 0)) return arr.alloc(0);
  if (len > 4294967295) throw new RangeError("Invalid array length");
  const r = arr.alloc(len);
  const keys = __objKeys(o);
  const nk = arr.len(keys);
  for (let i = 0; i < nk; i++) {
    const k = arr.get(keys, i) as string;
    const idx = __stringToNumber(k);
    if (idx >= 0 && idx < len && f64.trunc(idx) === idx && str.equals(__numberToString(idx), k)) {
      arr.set(r, idx, __objValue(o, keys, i));
    }
  }
  return r;
}

export function __lib_Array$prototype$length<T>(self: T[]): number {
  return arr.len(self);
}

export {
  ArrayCtor$isArray as __lib_Array$isArray,
  ArrayCtor$of as __lib_Array$of,
  Array$at as __lib_Array$prototype$at,
  Array$concat as __lib_Array$prototype$concat,
  Array$copyWithin as __lib_Array$prototype$copyWithin,
  Array$every as __lib_Array$prototype$every,
  Array$fill as __lib_Array$prototype$fill,
  Array$filter as __lib_Array$prototype$filter,
  Array$find as __lib_Array$prototype$find,
  Array$findIndex as __lib_Array$prototype$findIndex,
  Array$findLast as __lib_Array$prototype$findLast,
  Array$findLastIndex as __lib_Array$prototype$findLastIndex,
  Array$flat as __lib_Array$prototype$flat,
  Array$flatMap as __lib_Array$prototype$flatMap,
  Array$forEach as __lib_Array$prototype$forEach,
  Array$includes as __lib_Array$prototype$includes,
  Array$indexOf as __lib_Array$prototype$indexOf,
  Array$join as __lib_Array$prototype$join,
  Array$lastIndexOf as __lib_Array$prototype$lastIndexOf,
  Array$map as __lib_Array$prototype$map,
  Array$pop as __lib_Array$prototype$pop,
  Array$push as __lib_Array$prototype$push,
  Array$reduce as __lib_Array$prototype$reduce,
  Array$reduceRight as __lib_Array$prototype$reduceRight,
  Array$reverse as __lib_Array$prototype$reverse,
  Array$shift as __lib_Array$prototype$shift,
  Array$slice as __lib_Array$prototype$slice,
  Array$some as __lib_Array$prototype$some,
  Array$sort as __lib_Array$prototype$sort,
  Array$splice as __lib_Array$prototype$splice,
  Array$toReversed as __lib_Array$prototype$toReversed,
  Array$toSorted as __lib_Array$prototype$toSorted,
  Array$toSpliced as __lib_Array$prototype$toSpliced,
  Array$toString as __lib_Array$prototype$toString,
  Array$unshift as __lib_Array$prototype$unshift,
  Array$with as __lib_Array$prototype$with,
  ArrayCtor$call as __lib_Array,
  ArrayCtor$call as __lib_call_Array,
  ArrayCtor$new as __lib_new_Array,
  Array$concat as __rt_arrayConcat,
  Array$slice as __rt_arraySlice,
};
