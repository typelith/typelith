import { Utf8Sequence, utf8Step, PENDING, RECONSUME } from "../text/utf8-sequence.js";
import { SHOWN_PAIRS, __PlatformObject, __Shown } from "../values/platform.js";
import { str, internal } from "lith:internal:core";
import { TypeError, URIError } from "../values/errors.js";
import { __rt_toString, __isPrimitive } from "../values/core.js";
import { __PairIterator } from "../collections/iter.js";
import { __objKeys, __objValue } from "../values/object.js";
import { __isMap, __isSet } from "../collections/collections.js";
import { HEX_DIGITS_UPPER, __StrBuf } from "../values/util.js";
import { String$isWellFormed, String$toWellFormed } from "../text/string.js";
import { URL } from "./url.js";

// ---- Code points and character classes -------------------------------------------------------------------------------------------------------

export function fromCodePoint(c: number): string {
  if (c < 0x10000) return String.fromCharCode(c);
  const v = c - 0x10000;
  return String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 0x3ff));
}

export function isAsciiAlpha(c: number): boolean { return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a); }
export function isAsciiDigit(c: number): boolean { return c >= 0x30 && c <= 0x39; }
export function isAsciiHex(c: number): boolean { return isAsciiDigit(c) || (c >= 0x41 && c <= 0x46) || (c >= 0x61 && c <= 0x66); }
export function isAsciiAlnum(c: number): boolean { return isAsciiAlpha(c) || isAsciiDigit(c); }
export function lowerAscii(c: number): number { return c >= 0x41 && c <= 0x5a ? c + 32 : c; }
export function hexVal(c: number): number { return c <= 0x39 ? c - 0x30 : (c | 0x20) - 0x61 + 10; }


// Percent-encode sets (§1.3): 1 C0 control, 2 fragment, 3 query, 4 special-query, 5 path, 6 userinfo, 7 component, 8 urlencoded,
// and 9 what encodeURI encodes
export const SET_C0 = 1;
export const SET_FRAGMENT = 2;
export const SET_QUERY = 3;
export const SET_SPECIAL_QUERY = 4;
export const SET_PATH = 5;
export const SET_USERINFO = 6;
const SET_COMPONENT = 7;
const SET_FORM = 8;
const SET_URI = 9;

// The separators of a URI (; / ? : @ & = + $ , #): encodeURI leaves them, and decodeURI leaves their escapes.
function isUriReserved(c: number): boolean {
  return (c >= 0x23 && c <= 0x24) || c === 0x26 || (c >= 0x2b && c <= 0x2c) || c === 0x2f || (c >= 0x3a && c <= 0x3b) || c === 0x3d ||
    (c >= 0x3f && c <= 0x40);
}

function inSet(c: number, set: number): boolean {
  if (c < 0x20 || c > 0x7e) return true;
  if (set === SET_C0) return false;
  if (set === SET_FRAGMENT) return c === 0x20 || c === 0x22 || c === 0x3c || c === 0x3e || c === 0x60;
  // query: space " # < >
  const q = c === 0x20 || c === 0x22 || c === 0x23 || c === 0x3c || c === 0x3e;
  if (set === SET_QUERY) return q;
  if (set === SET_SPECIAL_QUERY) return q || c === 0x27;
  // path: query + ? ^ ` { }
  const p = q || c === 0x3f || c === 0x5e || c === 0x60 || c === 0x7b || c === 0x7d;
  if (set === SET_PATH) return p;
  // userinfo: path + / : ; = @ [ \ ] |
  const u = p || c === 0x2f || c === 0x3a || c === 0x3b || c === 0x3d || c === 0x40 || (c >= 0x5b && c <= 0x5d) || c === 0x7c;
  if (set === SET_USERINFO) return u;
  // component: userinfo + $ % & + ,
  const k = u || (c >= 0x24 && c <= 0x26) || c === 0x2b || c === 0x2c;
  if (set === SET_COMPONENT) return k;
  if (set === SET_URI) return k && !isUriReserved(c);
  // application/x-www-form-urlencoded: component + ! ' ( ) ~
  return k || c === 0x21 || (c >= 0x27 && c <= 0x29) || c === 0x7e;
}

function putPct(out: __StrBuf, b: number): void {
  out.put(0x25);
  out.put(HEX_DIGITS_UPPER.charCodeAt(b >> 4));
  out.put(HEX_DIGITS_UPPER.charCodeAt(b & 15));
}

/** Writes code point c encoded by set (one %XX per UTF-8 byte) into out. spaceAsPlus: urlencoded writes space as +. */
export function putEncoded(out: __StrBuf, c: number, set: number, spaceAsPlus: boolean): void {
  if (spaceAsPlus && c === 0x20) { out.put(0x2b); return; }
  if (!inSet(c, set)) { out.put(c); return; }
  if (c < 0x80) putPct(out, c);
  else if (c < 0x800) { putPct(out, 0xc0 | (c >> 6)); putPct(out, 0x80 | (c & 63)); }
  else if (c < 0x10000) { putPct(out, 0xe0 | (c >> 12)); putPct(out, 0x80 | ((c >> 6) & 63)); putPct(out, 0x80 | (c & 63)); }
  else { putPct(out, 0xf0 | (c >> 18)); putPct(out, 0x80 | ((c >> 12) & 63)); putPct(out, 0x80 | ((c >> 6) & 63)); putPct(out, 0x80 | (c & 63)); }
}

export function encodeCodePoint(c: number, set: number, spaceAsPlus: boolean): string {
  const out = new __StrBuf(12);
  putEncoded(out, c, set, spaceAsPlus);
  return out.done();
}

export function encodeString(s: string, set: number, spaceAsPlus: boolean): string {
  const out = new __StrBuf(s.length + 16);
  for (let i = 0; i < s.length;) {
    const c = s.codePointAt(i)!;
    putEncoded(out, c, set, spaceAsPlus);
    i += c > 0xffff ? 2 : 1;
  }
  return out.done();
}

/** Percent-decodes into bytes (code points are first encoded as UTF-8; §1.3 percent-decode a string). plusAsSpace: urlencoded. */
export function percentDecodeBytes(s: string, plusAsSpace: boolean): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s.codePointAt(i)!;
    if (c > 0xffff) i++;
    if (c < 0x80) {
      if (c === 0x25 && i + 2 < s.length && isAsciiHex(s.charCodeAt(i + 1)) && isAsciiHex(s.charCodeAt(i + 2))) {
        bytes.push(hexVal(s.charCodeAt(i + 1)) * 16 + hexVal(s.charCodeAt(i + 2)));
        i += 2;
      } else bytes.push(plusAsSpace && c === 0x2b ? 0x20 : c);
    } else if (c < 0x800) {
      bytes.push(0xc0 | (c >> 6)); bytes.push(0x80 | (c & 63));
    } else if (c < 0x10000) {
      bytes.push(0xe0 | (c >> 12)); bytes.push(0x80 | ((c >> 6) & 63)); bytes.push(0x80 | (c & 63));
    } else {
      bytes.push(0xf0 | (c >> 18)); bytes.push(0x80 | ((c >> 12) & 63)); bytes.push(0x80 | ((c >> 6) & 63)); bytes.push(0x80 | (c & 63));
    }
  }
  return bytes;
}

/** UTF-8 decoding with U+FFFD for bad sequences ("UTF-8 decode without BOM" of WHATWG Encoding). */
export function utf8Decode(b: number[], fatal = false): string {
  const n = b.length;
  const out = new __StrBuf(n);
  const state = new Utf8Sequence();
  let i = 0;
  while (i < n) {
    const cp = utf8Step(state, b[i]!);
    if (cp !== RECONSUME) i++;
    if (cp === PENDING) continue;
    if (cp < 0 && fatal) throw new URIError("URI malformed");
    out.putCp(cp < 0 ? 0xfffd : cp);
  }
  if (state.needed !== 0) {
    if (fatal) throw new URIError("URI malformed");
    out.put(0xfffd);
  }
  return out.done();
}

// ECMA-262 Encode/Decode. Raw UTF-16 code units
// survive decode unchanged. Only percent runs are decoded as strict UTF-8.
function encodeUri(value: string | number | boolean, set: number): string {
  const s = __rt_toString(value);
  if (!String$isWellFormed(s)) throw new URIError("URI malformed");
  return encodeString(s, set, false);
}
export function encodeURIComponent(value: string | number | boolean): string { return encodeUri(value, SET_COMPONENT); }
export function encodeURI(value: string): string { return encodeUri(value, SET_URI); }
export function decodeURIComponent(value: string): string { return decodeUri(value, false); }
export function decodeURI(value: string): string { return decodeUri(value, true); }

function decodeUri(value: string, keepReserved: boolean): string {
  const s = __rt_toString(value);
  const out = new __StrBuf(s.length);
  for (let i = 0; i < s.length;) {
    if (s.charCodeAt(i) !== 0x25) { out.put(s.charCodeAt(i++)); continue; }
    const bytes: number[] = [];
    do {
      if (i + 2 >= s.length) throw new URIError("URI malformed");
      const hi = s.charCodeAt(i + 1), lo = s.charCodeAt(i + 2);
      if (!isAsciiHex(hi) || !isAsciiHex(lo)) throw new URIError("URI malformed");
      const byte = hexVal(hi) * 16 + hexVal(lo);
      i += 3;
      if (keepReserved && isUriReserved(byte)) {
        out.puts(utf8Decode(bytes, true));
        bytes.length = 0;
        out.range(s, i - 3, i);
      } else bytes.push(byte);
    } while (i < s.length && s.charCodeAt(i) === 0x25);
    out.puts(utf8Decode(bytes, true));
  }
  return out.done();
}

// ---- URLSearchParams --------------------------------------------------------------------------------------------------

export function parseUrlencoded(s: string): string[][] {
  const out: string[][] = [];
  const parts = s.split("&");
  for (let i = 0; i < parts.length; i++) {
    const seq = parts[i]!;
    if (seq === "") continue;
    const eq = seq.indexOf("=");
    const name = eq >= 0 ? seq.substring(0, eq) : seq;
    const value = eq >= 0 ? seq.substring(eq + 1) : "";
    out.push([utf8Decode(percentDecodeBytes(name, true)), utf8Decode(percentDecodeBytes(value, true))]);
  }
  return out;
}

function serializeUrlencoded(list: string[][]): string {
  const out = new __StrBuf(64);
  for (let i = 0; i < list.length; i++) {
    if (i > 0) out.put(0x26);
    out.puts(encodeString(list[i]![0]!, SET_FORM, true));
    out.put(0x3d);
    out.puts(encodeString(list[i]![1]!, SET_FORM, true));
  }
  return out.done();
}

/** USVString conversion: lone surrogates become U+FFFD. */
export function usv(x: unknown): string {
  return String$toWellFormed(__rt_toString(x));
}

@internal
export class URLSearchParams extends __PlatformObject {
  __list: string[][] = [];
  __url: URL | null = null;

  constructor(init?: unknown) {
    super();
    if (init === undefined || init === null) {
      if (init === null) this.__list = parseUrlencoded("null");
      return;
    }
    if (init instanceof URLSearchParams) {
      for (let i = 0; i < init.__list.length; i++) this.__list.push([init.__list[i]![0]!, init.__list[i]![1]!]);
      return;
    }
    if (__isPrimitive(init)) {
      let s = usv(init);
      if (s.length > 0 && s.charCodeAt(0) === 0x3f) s = s.substring(1);
      this.__list = parseUrlencoded(s);
      return;
    }
    if (Array.isArray(init)) {
      const pairs = init as unknown[];
      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i];
        if (!Array.isArray(pair) || (pair as unknown[]).length !== 2) {
          throw new TypeError("Each query pair must be an iterable [name, value] tuple");
        }
        const q = pair as unknown[];
        this.__list.push([usv(q[0]), usv(q[1])]);
      }
      return;
    }
    // the declared types take no Map or Set (only a cast gets one here): refuse it, its entries are not own properties
    if (__isMap(init) || __isSet(init)) throw new TypeError("URLSearchParams: pass a Map's entries as an array of pairs");
    const keys = __objKeys(init);
    for (let i = 0; i < keys.length; i++) this.__list.push([usv(keys[i]!), usv(__objValue(init, keys, i))]);
  }

  @internal __update(): void {
    const u = this.__url;
    if (u !== null) u.__paramsChanged(this.__list.length === 0);
  }

  get size(): number { return this.__list.length; }

  append(name: unknown, value: unknown): void {
    this.__list.push([usv(name), usv(value)]);
    this.__update();
  }
  delete(name: unknown, value?: unknown): void {
    const n = usv(name);
    const v = value === undefined ? null : usv(value);
    const out: string[][] = [];
    for (let i = 0; i < this.__list.length; i++) {
      const e = this.__list[i]!;
      if (e[0] === n && (v === null || e[1] === v)) continue;
      out.push(e);
    }
    this.__list = out;
    this.__update();
  }
  get(name: unknown): string | null {
    const n = usv(name);
    for (let i = 0; i < this.__list.length; i++) if (this.__list[i]![0] === n) return this.__list[i]![1]!;
    return null;
  }
  getAll(name: unknown): string[] {
    const n = usv(name);
    const out: string[] = [];
    for (let i = 0; i < this.__list.length; i++) if (this.__list[i]![0] === n) out.push(this.__list[i]![1]!);
    return out;
  }
  has(name: unknown, value?: unknown): boolean {
    const n = usv(name);
    const v = value === undefined ? null : usv(value);
    for (let i = 0; i < this.__list.length; i++) {
      const e = this.__list[i]!;
      if (e[0] === n && (v === null || e[1] === v)) return true;
    }
    return false;
  }
  set(name: unknown, value: unknown): void {
    const n = usv(name);
    const v = usv(value);
    const out: string[][] = [];
    let found = false;
    for (let i = 0; i < this.__list.length; i++) {
      const e = this.__list[i]!;
      if (e[0] === n) {
        if (!found) {
          out.push([n, v]);
          found = true;
        }
      } else out.push(e);
    }
    if (!found) out.push([n, v]);
    this.__list = out;
    this.__update();
  }
  sort(): void {
    // Stable sort (Array.prototype.sort is a stable merge sort, O(n log n)) by the UTF-16 code units of the names
    this.__list.sort((x: string[], y: string[]): number => str.compare(x[0]!, y[0]!));
    this.__update();
  }
  toString(): string { return serializeUrlencoded(this.__list); }
  forEach(callback: unknown, thisArg?: unknown): void {
    if (typeof callback !== "function") throw new TypeError("URLSearchParams.forEach: the callback must be a function");
    const f = callback as (this: unknown, value: string, name: string, parent: URLSearchParams) => void;
    for (let i = 0; i < this.__list.length; i++) f.call(thisArg, this.__list[i]![1]!, this.__list[i]![0]!, this);
  }
  // Each step reads the list as it is then: changes made while iterating are seen.
  entries(): __PairIterator<string[]> { return new __PairIterator(() => this.__list, (pair) => [pair[0]!, pair[1]!], "URLSearchParams Iterator", true); }
  keys(): __PairIterator<string> { return new __PairIterator(() => this.__list, (pair) => pair[0]!, "URLSearchParams Iterator", true); }
  values(): __PairIterator<string> { return new __PairIterator(() => this.__list, (pair) => pair[1]!, "URLSearchParams Iterator", true); }
  "@@iterator"(): __PairIterator<string[]> { return this.entries(); }
  get "@@toStringTag"(): string { return "URLSearchParams"; }
  @internal override __shown(): __Shown { return new __Shown(SHOWN_PAIRS, this.__list.flat(), "URLSearchParams", "[Object]", "", false); }
}

export {
  URLSearchParams as __lib_URLSearchParams,
};
