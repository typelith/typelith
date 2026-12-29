import { substitute } from "../values/substitute.js";
import { type Bytes } from "lith:internal:runtime";
import { arr, bytes as storageBytes, is, f64, str } from "lith:internal:core";
// --rt=rust stdlib implementation; selected at the original src/ path.
// String methods (packages/std/lib.d.ts `String`, `StringConstructor`), bound as
// `s.foo(a)` -> `String$foo(s, a)`.

import { RangeError, TypeError } from "../values/errors.js";
import { __rt_toString, __textEncoderString } from "../values/core.js";
import { stringToUpper as toUpper, stringToLower as toLower } from "lith:internal:runtime";
import { __isWhiteSpace, __numberToString, __toIntegerOrInfinity } from "../numbers/numconv.js";
import { __StrBuf, __relIndex } from "../values/util.js";
import { WeakMap } from "../collections/weak.js";
import { RegExp, type __RegExpStringIterator, __rx_match, __rx_matchAll, __rx_replace, __rx_split } from "./regexp.js";

const STR_INF = 1 / 0;

function clampIndex(x: number, len: number): number {
  if (x < 0) return 0;
  if (x > len) return len;
  return x;
}


function regionEquals(s: string, at: number, search: string): boolean {
  const slen = str.len(search);
  for (let k = 0; k < slen; k++) {
    if (str.code(s, at + k) !== str.code(search, k)) return false;
  }
  return true;
}

export function String$charCodeAt(self: string, i: number): number {
  const pos = __toIntegerOrInfinity(i);
  if (pos < 0 || pos >= str.len(self)) return 0 / 0;
  return str.code(self, pos);
}

export function String$charAt(self: string, i: number): string {
  const pos = __toIntegerOrInfinity(i);
  if (pos < 0 || pos >= str.len(self)) return "";
  return str.slice(self, pos, pos + 1);
}

export function String$codePointAt(self: string, i: number): number | undefined {
  const len = str.len(self);
  const pos = __toIntegerOrInfinity(i);
  if (pos < 0 || pos >= len) return undefined;
  const first = str.code(self, pos);
  if (first < 0xd800 || first > 0xdbff || pos + 1 === len) return first;
  const second = str.code(self, pos + 1);
  if (second < 0xdc00 || second > 0xdfff) return first;
  return (first - 0xd800) * 1024 + (second - 0xdc00) + 0x10000;
}

export function String$indexOf(self: string, value: unknown, from?: number): number {
  const search = __rt_toString(value);
  let pos = 0;
  if (from !== undefined) pos = __toIntegerOrInfinity(from);
  return str.indexOf(self, search, clampIndex(pos, str.len(self)));
}

export function String$lastIndexOf(self: string, value: unknown, from?: number): number {
  const search = __rt_toString(value);
  const len = str.len(self);
  const slen = str.len(search);
  let pos = STR_INF;
  if (from !== undefined && from === from) pos = __toIntegerOrInfinity(from);
  let start = clampIndex(pos, len);
  if (start > len - slen) start = len - slen;
  for (let i = start; i >= 0; i--) {
    if (regionEquals(self, i, search)) return i;
  }
  return -1;
}

function rejectRegExp(value: unknown, method: string): void {
  if (value instanceof RegExp) throw new TypeError("First argument to String.prototype." + method + " must not be a regular expression");
}

export function String$includes(self: string, search: unknown, from?: number): boolean {
  rejectRegExp(search, "includes");
  return String$indexOf(self, search, from) >= 0;
}

export function String$startsWith(self: string, value: unknown, from?: number): boolean {
  rejectRegExp(value, "startsWith");
  const search = __rt_toString(value);
  const len = str.len(self);
  let start = 0;
  if (from !== undefined) start = clampIndex(__toIntegerOrInfinity(from), len);
  if (start + str.len(search) > len) return false;
  return regionEquals(self, start, search);
}

export function String$endsWith(self: string, value: unknown, end?: number): boolean {
  rejectRegExp(value, "endsWith");
  const search = __rt_toString(value);
  const len = str.len(self);
  let e = len;
  if (end !== undefined) e = clampIndex(__toIntegerOrInfinity(end), len);
  const start = e - str.len(search);
  if (start < 0) return false;
  return regionEquals(self, start, search);
}

export function String$slice(self: string, start?: number, end?: number): string {
  const len = str.len(self);
  let from = 0;
  if (start !== undefined) from = __relIndex(start, len);
  let to = len;
  if (end !== undefined) to = __relIndex(end, len);
  if (from >= to) return "";
  if (to - from === len) return self; // strings are immutable: no copy
  return str.slice(self, from, to);
}

// Annex B substr counts UTF-16 code units from a relative start.
export function String$substr(self: string, start: number, length?: number): string {
  const len = str.len(self);
  const from = __relIndex(start, len);
  const remaining = len - from;
  const count = length === undefined ? remaining : clampIndex(__toIntegerOrInfinity(length), remaining);
  if (count === 0) return "";
  return count === len ? self : str.slice(self, from, from + count);
}

export function String$substring(self: string, start: number, end?: number): string {
  const len = str.len(self);
  const a = clampIndex(__toIntegerOrInfinity(start), len);
  let b = len;
  if (end !== undefined) b = clampIndex(__toIntegerOrInfinity(end), len);
  if (a < b) return b - a === len ? self : str.slice(self, a, b);
  return a - b === len ? self : str.slice(self, b, a);
}

// ---- case mapping ------------------------------------------------------------------
// ASCII case maps (code unit -> mapped code unit for 0..127), built on first use.
let asciiUpperMap: Bytes | null = null;
let asciiLowerMap: Bytes | null = null;

function asciiMap(upper: boolean): Bytes {
  const m = upper ? asciiUpperMap : asciiLowerMap;
  if (m !== null) return m;
  const b = storageBytes.alloc(256);
  for (let c = 0; c < 128; c++) {
    let d = c;
    if (upper && c >= 97 && c <= 122) d = c - 32;
    if (!upper && c >= 65 && c <= 90) d = c + 32;
    storageBytes.store16(b, c * 2, d);
  }
  if (upper) asciiUpperMap = b;
  else asciiLowerMap = b;
  return b;
}

// Guest fast path: ASCII text is mapped in one pass into an i16 buffer through a
// 128-entry table (one comparison per code unit); the first non-ASCII code unit switches to the
// native Unicode mapping for the full string (Final_Sigma needs the ASCII prefix too).
function changeCase(s: string, upper: boolean): string {
  const len = str.len(s);
  const map = asciiMap(upper);
  // the unchanged ASCII prefix
  let i = 0;
  while (i < len) {
    const c = str.code(s, i);
    if (c >= 0x80) break;
    if (storageBytes.loadU16(map, c * 2) !== c) break;
    i++;
  }
  if (i === len) return s;
  const b = storageBytes.alloc(len * 2);
  str.copyUnits(b, 0, s, 0, i);
  while (i < len) {
    const c = str.code(s, i);
    if (c >= 0x80) break;
    storageBytes.store16(b, i * 2, storageBytes.loadU16(map, c * 2));
    i++;
  }
  if (i === len) return str.fromCodeUnits(b, 0, len);
  // Final_Sigma examines both sides of the first non-ASCII character.
  return upper ? toUpper(s) : toLower(s);
}

export function String$toUpperCase(self: string): string {
  return changeCase(self, true);
}

export function String$toLowerCase(self: string): string {
  return changeCase(self, false);
}

// ---- trimming, splitting, padding --------------------------------------------------

export function String$trim(self: string): string {
  let end = str.len(self);
  let i = 0;
  while (i < end && __isWhiteSpace(str.code(self, i))) i++;
  while (end > i && __isWhiteSpace(str.code(self, end - 1))) end--;
  return end - i === str.len(self) ? self : str.slice(self, i, end);
}

export function String$trimStart(self: string): string {
  const end = str.len(self);
  let i = 0;
  while (i < end && __isWhiteSpace(str.code(self, i))) i++;
  return i === 0 ? self : str.slice(self, i, end);
}

export function String$trimEnd(self: string): string {
  let end = str.len(self);
  while (end > 0 && __isWhiteSpace(str.code(self, end - 1))) end--;
  return end === str.len(self) ? self : str.slice(self, 0, end);
}

export function String$split(self: string, separator: string | RegExp, limit?: number): string[] {
  if (separator instanceof RegExp) return __rx_split(separator, self, limit);
  const sep = separator as string;
  let lim = 4294967295;
  if (limit !== undefined) lim = f64.toUint32(limit);
  const out = arr.alloc(0) as string[];
  if (lim === 0) return out;
  const len = str.len(self);
  const slen = str.len(sep);
  if (slen === 0) {
    const n = len < lim ? len : lim;
    arr.setLen(out, n);
    for (let i = 0; i < n; i++) arr.set(out, i, str.slice(self, i, i + 1));
    return out;
  }
  if (len === 0) {
    arr.push(out, self);
    return out;
  }
  let count = 0;
  let i = 0;
  let j = str.indexOf(self, sep, 0);
  while (j >= 0) {
    arr.push(out, str.slice(self, i, j));
    count++;
    if (count === lim) return out;
    i = j + slen;
    j = str.indexOf(self, sep, i);
  }
  arr.push(out, str.slice(self, i, len));
  return out;
}

export function String$repeat(self: string, n: number): string {
  const count = __toIntegerOrInfinity(n);
  if (count < 0 || count === STR_INF) {
    throw new RangeError(str.concat("Invalid count value: ", __numberToString(n)));
  }
  const len = str.len(self);
  if (count === 0 || len === 0) return "";
  if (len * count > 536870888) throw new RangeError("Invalid string length");
  return repeatToString(self, len * count);
}

function repeatToString(self: string, total: number): string {
  const len = str.len(self) < total ? str.len(self) : total;
  if (str.isAscii(self)) {
    // ASCII (an O(1) test): the same doubling in a byte buffer
    const bytes = storageBytes.alloc(total);
    str.copyAscii(bytes, 0, self, 0, len);
    let done = len;
    while (done < total) {
      const k = done < total - done ? done : total - done;
      storageBytes.copy(bytes, done, bytes, 0, k);
      done += k;
    }
    return str.fromAscii(bytes, 0, total);
  }
  const codes = storageBytes.alloc(total * 2);
  str.copyUnits(codes, 0, self, 0, len);
  // doubling copies inside the buffer
  let filled = len;
  while (filled < total) {
    const k = filled < total - filled ? filled : total - filled;
    storageBytes.copy(codes, filled * 2, codes, 0, k * 2);
    filled += k;
  }
  return str.fromCodeUnits(codes, 0, total);
}

function padString(s: string, maxLength: number, fill: string | undefined, atStart: boolean): string {
  let intMax = __toIntegerOrInfinity(maxLength);
  if (intMax > 9007199254740991) intMax = 9007199254740991;
  const len = str.len(s);
  if (intMax <= len) return s;
  let filler = " ";
  if (fill !== undefined) filler = fill;
  const flen = str.len(filler);
  if (flen === 0) return s;
  const fillLen = intMax - len;
  if (intMax > 536870888) throw new RangeError("Invalid string length");
  const pad = repeatToString(filler, fillLen);
  return atStart ? str.concat(pad, s) : str.concat(s, pad);
}

export function String$padStart(self: string, n: number, fill?: string): string {
  return padString(self, n, fill, true);
}

export function String$padEnd(self: string, n: number, fill?: string): string {
  return padString(self, n, fill, false);
}

type Replacer = (match: string, offset: number, s: string) => string;

function replaceAt(out: __StrBuf, s: string, pos: number, search: string, replacement: string | Replacer): void {
  const slen = str.len(search);
  if (is.string(replacement)) {
    substitute(out, s, null, pos, pos + slen, replacement as string);
  } else {
    const r = __rt_toString((replacement as Replacer)(search, pos, s));
    out.puts(r);
  }
}

export function String$replaceAll(self: string, pattern: string | RegExp, replacement: string | Replacer): string {
  if (pattern instanceof RegExp) return __rx_replace(pattern, self, replacement, true);
  const search = pattern as string;
  const len = str.len(self);
  const slen = str.len(search);
  const advance = slen > 0 ? slen : 1;
  // positions first (a replacer function must not see later matches change)
  const positions = arr.alloc(0) as number[];
  let pos = str.indexOf(self, search, 0);
  while (pos >= 0) {
    const n = arr.len(positions);
    arr.push(positions, pos);
    pos = str.indexOf(self, search, pos + advance);
  }
  const out = new __StrBuf(len);
  let endOfLast = 0;
  const count = arr.len(positions);
  for (let i = 0; i < count; i++) {
    const p = arr.get(positions, i) as number;
    out.range(self, endOfLast, p);
    replaceAt(out, self, p, search, replacement);
    endOfLast = p + slen;
  }
  out.range(self, endOfLast, len);
  return out.done();
}

// String.prototype.replace with a string pattern: the first occurrence only.
export function String$replace(self: string, pattern: string | RegExp, replacement: string | Replacer): string {
  if (pattern instanceof RegExp) return __rx_replace(pattern, self, replacement, false);
  const search = pattern as string;
  const pos = str.indexOf(self, search, 0);
  if (pos < 0) return self;
  const len = str.len(self);
  const out = new __StrBuf(len);
  out.range(self, 0, pos);
  replaceAt(out, self, pos, search, replacement);
  out.range(self, pos + str.len(search), len);
  return out.done();
}

function asPattern(pattern: string | RegExp | undefined, flags: string): RegExp {
  return pattern instanceof RegExp ? pattern : new RegExp(pattern, flags);
}
export function String$match(self: string, re?: string | RegExp): (string | undefined)[] | null {
  return __rx_match(asPattern(re, ""), self);
}

export function String$matchAll(self: string, re?: string | RegExp): __RegExpStringIterator {
  return __rx_matchAll(asPattern(re, "g"), self);
}

export function String$search(self: string, re?: string | RegExp): number {
  return RegExp.search(asPattern(re, ""), self);
}

export function String$at(self: string, i: number): string | undefined {
  const len = str.len(self);
  let k = __toIntegerOrInfinity(i);
  if (k < 0) k += len;
  if (k < 0 || k >= len) return undefined;
  return str.slice(self, k, k + 1);
}

export function String$concat(self: string, ...strings: string[]): string {
  const n = arr.len(strings);
  if (n === 0) return self;
  const out = new __StrBuf(str.len(self) + 16);
  out.puts(self);
  for (let i = 0; i < n; i++) out.puts(arr.get(strings, i) as string);
  return out.done();
}

export function String$toString(self: string): string {
  return self;
}

export function String$valueOf(self: string): string {
  return self;
}

// No lone surrogates?
export function String$isWellFormed(self: string): boolean {
  const len = str.len(self);
  for (let i = 0; i < len; i++) {
    const c = str.code(self, i);
    if (c < 0xd800 || c > 0xdfff) continue;
    if (c >= 0xdc00 || i + 1 >= len) return false;
    const d = str.code(self, i + 1);
    if (d < 0xdc00 || d > 0xdfff) return false;
    i++;
  }
  return true;
}

// Lone surrogates replaced by U+FFFD.
export function String$toWellFormed(self: string): string {
  if (String$isWellFormed(self)) return self;
  const len = str.len(self);
  const out = new __StrBuf(len);
  for (let i = 0; i < len; i++) {
    const c = str.code(self, i);
    if (c < 0xd800 || c > 0xdfff) {
      out.put(c);
    } else if (c <= 0xdbff && i + 1 < len && str.code(self, i + 1) >= 0xdc00 && str.code(self, i + 1) <= 0xdfff) {
      out.put(c);
      out.put(str.code(self, i + 1));
      i++;
    } else {
      out.put(0xfffd);
    }
  }
  return out.done();
}

export function StringCtor$fromCharCode(...codes: number[]): string {
  return str.fromCodes(codes, 0, arr.len(codes));
}

export function StringCtor$fromCodePoint(...codePoints: number[]): string {
  const n = arr.len(codePoints);
  const out = new __StrBuf(n);
  for (let i = 0; i < n; i++) {
    const c = arr.get(codePoints, i) as number;
    if (!(c >= 0 && c <= 0x10ffff && f64.trunc(c) === c)) {
      throw new RangeError(str.concat("Invalid code point ", __numberToString(c)));
    }
    out.putCp(c);
  }
  return out.done();
}

// Tagged templates: the template object of a call site. The frontend gives every site one module-level cache and calls
// this once, on the site's first evaluation, so every evaluation of the site passes the same object (a library may use it as a
// cache key); different sites get different objects. The object is the array of cooked strings (an invalid escape, allowed in a
// tagged template, cooks to undefined: the slot stays the undefined that growing the array leaves, as above); `raw` lives
// in a private WeakMap for non-enumerable template metadata, read through
// TemplateStrings$raw, so Object.keys / console.log / JSON see only the cooked strings, as in JS. Frozen: TemplateStringsArray
// and its raw are readonly arrays, so the subset has no way to write them (they are not frozen: Object.isFrozen answers false).
// weak.ts imports string utilities. Defer allocation until both modules are initialized.
let templateRaw: WeakMap<unknown, readonly string[]> | undefined;

export function __rt_templateObject(cooked: (string | undefined)[], raw: string[]): readonly string[] {
  const n = arr.len(cooked);
  const out: string[] = [];
  arr.setLen(out, n);
  for (let i = 0; i < n; i++) {
    const c = arr.get(cooked, i);
    if (c !== undefined) arr.set(out, i, c);
  }
  if (templateRaw === undefined) templateRaw = new WeakMap<unknown, readonly string[]>();
  templateRaw.set(out, raw);
  return out;
}

// `s.raw` of a TemplateStringsArray (the frontend binds it by name); undefined for an array that is not a template object.
export function TemplateStrings$raw(self: unknown): readonly string[] | undefined {
  return templateRaw?.get(self);
}

// String.raw(template, ...substitutions): a template object (String.raw`…`) or any `{ raw }` object.
export function StringCtor$raw(template: { readonly raw: readonly string[] } | readonly string[], ...substitutions: unknown[]): string {
  let raw: readonly string[] | undefined;
  if (is.array(template)) {
    raw = TemplateStrings$raw(template);
    if (raw === undefined) throw new TypeError("Cannot convert undefined or null to object");
  } else {
    raw = (template as { readonly raw: readonly string[] }).raw;
  }
  const n = arr.len(raw as string[]);
  if (n === 0) return "";
  const nsubs = arr.len(substitutions);
  const out = new __StrBuf(64);
  for (let i = 0; i < n; i++) {
    out.puts(__rt_toString(arr.get(raw as string[], i)));
    if (i + 1 < n && i < nsubs) out.puts(__rt_toString(arr.get(substitutions, i)));
  }
  return out.done();
}

export function __lib_String$prototype$length(self: string): number {
  return str.len(self);
}

export {
  StringCtor$fromCharCode as __lib_String$fromCharCode,
  StringCtor$fromCodePoint as __lib_String$fromCodePoint,
  String$at as __lib_String$prototype$at,
  String$charAt as __lib_String$prototype$charAt,
  String$charCodeAt as __lib_String$prototype$charCodeAt,
  String$codePointAt as __lib_String$prototype$codePointAt,
  String$concat as __lib_String$prototype$concat,
  String$endsWith as __lib_String$prototype$endsWith,
  String$includes as __lib_String$prototype$includes,
  String$indexOf as __lib_String$prototype$indexOf,
  String$isWellFormed as __lib_String$prototype$isWellFormed,
  String$lastIndexOf as __lib_String$prototype$lastIndexOf,
  String$match as __lib_String$prototype$match,
  String$matchAll as __lib_String$prototype$matchAll,
  String$padEnd as __lib_String$prototype$padEnd,
  String$padStart as __lib_String$prototype$padStart,
  String$repeat as __lib_String$prototype$repeat,
  String$replace as __lib_String$prototype$replace,
  String$replaceAll as __lib_String$prototype$replaceAll,
  String$search as __lib_String$prototype$search,
  String$slice as __lib_String$prototype$slice,
  String$split as __lib_String$prototype$split,
  String$startsWith as __lib_String$prototype$startsWith,
  String$substr as __lib_String$prototype$substr,
  String$substring as __lib_String$prototype$substring,
  String$toLowerCase as __lib_String$prototype$toLowerCase,
  String$toString as __lib_String$prototype$toString,
  String$toUpperCase as __lib_String$prototype$toUpperCase,
  String$toWellFormed as __lib_String$prototype$toWellFormed,
  String$trim as __lib_String$prototype$trim,
  String$trimEnd as __lib_String$prototype$trimEnd,
  String$trimStart as __lib_String$prototype$trimStart,
  String$valueOf as __lib_String$prototype$valueOf,
  StringCtor$raw as __lib_String$raw,
  TemplateStrings$raw as __lib_TemplateStringsArray$prototype$raw,
};
