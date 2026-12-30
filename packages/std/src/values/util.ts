import { type Bytes } from "lith:internal:runtime";
import { bytes as storageBytes, is, str } from "lith:internal:core";
// Small helpers shared by the runtime modules: relative index normalisation, canonical array
// index keys, value classification, a code unit string builder, hex digit tables and the
// "<type> <value>" description used in V8's TypeError messages.

import { __checkStringLength } from "./core.js";
import { __cachedNumberString, __numberToAscii, __numberToString, __toIntegerOrInfinity } from "../numbers/numconv.js";

// RelativeIndex as in Array.prototype.slice / String.prototype.slice: ToIntegerOrInfinity(x),
// negative values count from the end, the result is clamped to [0, len].
export function __relIndex(x: number, len: number): number {
  const r = __toIntegerOrInfinity(x);
  if (r < 0) {
    const t = len + r;
    return t < 0 ? 0 : t;
  }
  return r > len ? len : r;
}

// The array index denoted by a canonical numeric key ("0", "17", ... up to 2^32 - 2), or -1.
// Such keys are an array's indices and come first (ascending) in JS property order.
export function __canonicalIndex(k: string): number {
  const n = str.len(k);
  if (n === 0 || n > 10) return -1;
  if (n > 1 && str.code(k, 0) === 48) return -1;
  let v = 0;
  for (let i = 0; i < n; i++) {
    const c = str.code(k, i);
    if (c < 48 || c > 57) return -1;
    v = v * 10 + (c - 48);
  }
  if (v > 4294967294) return -1;
  return v;
}

// Values without own enumerable properties of their own: primitives and functions.
export function __isPrimitiveOrFunction(o: unknown): boolean {
  return is.string(o) || is.number(o) || is.boolean(o) || is.undefined(o) || is.null(o) || is.function(o) || is.bigint(o);
}

// V8's "<type> <value>" rendering in some TypeError messages ("number 5 is not iterable (cannot
// read property Symbol(Symbol.iterator))", "Iterator value ... is not an entry object").
export function __describeTyped(x: unknown): string {
  if (is.undefined(x)) return "undefined";
  if (is.null(x)) return "object null";
  if (is.number(x)) return str.concat("number ", __numberToString(x as number));
  if (is.boolean(x)) return (x as boolean) ? "boolean true" : "boolean false";
  if (is.string(x)) return str.concat("string ", x as string);
  if (is.bigint(x)) return "bigint"; // V8 names only the type here ("bigint is not iterable")
  if (is.function(x)) return "function";
  return "object";
}

export const HEX_DIGITS_UPPER = "0123456789ABCDEF";
export const HEX_DIGITS_LOWER = "0123456789abcdef";

// Growable buffer for building strings. Bytes while everything put so far is ASCII (the result is then a one-byte string, one
// array.copy away); code units from the first non-ASCII one on.
export class __StrBuf {
  bytes: Bytes;
  wide: boolean;
  n: number;
  constructor(cap: number) {
    this.bytes = storageBytes.alloc(cap > 8 ? cap : 8);
    this.wide = false;
    this.n = 0;
  }
  // room for k more code units
  reserve(k: number): void {
    const width = this.wide ? 2 : 1;
    const old = this.bytes;
    const cap = storageBytes.len(old);
    const need = (this.n + k) * width;
    if (need <= cap) return;
    let size = cap * 2 + 16 * width;
    if (size < need) size = need;
    const next = storageBytes.alloc(size);
    storageBytes.copy(next, 0, old, 0, this.n * width);
    this.bytes = next;
  }
  // Switch to code units, with room for k more.
  widen(k: number): void {
    const n = this.n;
    const cap = storageBytes.len(this.bytes);
    const w = storageBytes.alloc((n + k > cap ? n + k : cap) * 2);
    const bytes = this.bytes;
    for (let i = 0; i < n; i++) storageBytes.store16(w, i * 2, storageBytes.loadU8(bytes, i));
    this.bytes = w;
    this.wide = true;
  }
  put(c: number): void {
    if (!this.wide && c < 0x80) {
      if (this.n >= storageBytes.len(this.bytes)) this.reserve(1);
      storageBytes.store8(this.bytes, this.n, c);
      this.n++;
      return;
    }
    if (!this.wide) this.widen(1);
    else if (this.n >= (storageBytes.len(this.bytes) / 2)) this.reserve(1);
    storageBytes.store16(this.bytes, this.n * 2, c);
    this.n++;
  }
  // a code point (as one or two code units)
  putCp(c: number): void {
    if (c >= 0x10000) {
      const v = c - 0x10000;
      this.put(0xd800 + (v >> 10));
      this.put(0xdc00 + (v & 0x3ff));
    } else {
      this.put(c);
    }
  }
  puts(s: string): void {
    this.range(s, 0, str.len(s));
  }
  range(s: string, from: number, to: number): void {
    const k = to - from;
    if (k <= 0) return;
    if (!this.wide) {
      // Only the copied units decide (a UTF-16 source can have an ASCII run): one runtime call checks and copies them
      // (an ASCII source is a block copy; a non-ASCII run writes nothing and the buffer widens).
      this.reserve(k);
      if (str.tryCopyAscii(this.bytes, this.n, s, from, k)) {
        this.n += k;
        return;
      }
      this.widen(k);
    } else this.reserve(k);
    str.copyUnits(this.bytes, this.n, s, from, k);
    this.n += k;
  }
  // Decimal output is always ASCII. Reserve once and format into the destination on a cache miss.
  putNumber(x: number): void {
    const cached = __cachedNumberString(x);
    if (cached !== null) { this.puts(cached); return; }
    this.reserve(25);
    if (!this.wide) {
      this.n = __numberToAscii(this.bytes, this.n, x);
      return;
    }
    // A wide builder still avoids a temporary string. Scratch is private and no user code runs.
    const scratch = numberScratch();
    const k = __numberToAscii(scratch, 0, x);
    const n = this.n;
    for (let i = 0; i < k; i++) storageBytes.store16(this.bytes, (n + i) * 2, storageBytes.loadU8(scratch, i));
    this.n = n + k;
  }
  // code units [from, to) of an i16 buffer
  putI16(b: Bytes, from: number, to: number): void {
    const k = to - from;
    if (k <= 0) return;
    if (this.wide) this.reserve(k);
    else this.widen(k);
    storageBytes.copy(this.bytes, this.n * 2, b, from * 2, k * 2);
    this.n += k;
  }
  // the low `digits` hex digits of v
  putHex(v: number, digits: number, upper: boolean): void {
    const tbl = upper ? HEX_DIGITS_UPPER : HEX_DIGITS_LOWER;
    for (let k = digits - 1; k >= 0; k--) this.put(str.code(tbl, (v >> (4 * k)) & 15));
  }
  done(): string {
    __checkStringLength(this.n);
    return this.wide ? str.fromCodeUnits(this.bytes, 0, this.n) : str.fromAscii(this.bytes, 0, this.n);
  }
}

let numberScratchBuf: Bytes | null = null;
function numberScratch(): Bytes {
  let b = numberScratchBuf;
  if (b === null) { b = storageBytes.alloc(25); numberScratchBuf = b; }
  return b;
}

// A string of n copies of code unit c.
export function __strOfCode(c: number, n: number): string {
  if (c < 0x80) {
    // an ASCII unit: a byte buffer (half the memory, and the result is ASCII without a narrowing scan)
    const a = storageBytes.alloc(n);
    for (let i = 0; i < n; i++) storageBytes.store8(a, i, c);
    return str.fromAscii(a, 0, n);
  }
  const b = storageBytes.alloc(n * 2);
  for (let i = 0; i < n; i++) storageBytes.store16(b, i * 2, c);
  return str.fromCodeUnits(b, 0, n);
}
