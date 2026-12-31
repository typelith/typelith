import { bytes as storageBytes, str, internal } from "lith:internal:core";
import { __PlatformObject, __fields, type __Shown } from "../values/platform.js";
import { DataView, Uint8Array } from "../binary/buffer.js";
import { TypeError } from "../values/errors.js";
import { __rt_toString, __isPrimitive } from "../values/core.js";
import { __PairIterator } from "../collections/iter.js";
import { __objKeys, __objValue } from "../values/object.js";
import { __isMap, __isSet } from "../collections/collections.js";
import { type __ResponseInit } from "./fetch.js";

export function __isToken(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if ((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)) continue;
    if (c === 33 || c === 35 || c === 36 || c === 37 || c === 38 || c === 39 || c === 42 || c === 43 || c === 45 || c === 46 || c === 94 || c === 95 || c === 96 || c === 124 || c === 126) continue;
    return false;
  }
  return true;
}
function __isHttpSpace(c: number): boolean { return c === 9 || c === 10 || c === 13 || c === 32; }

// Normalize (strip HTTP whitespace) and validate a header value.
function __headerValue(value: string): string {
  let from = 0, to = value.length;
  while (from < to && __isHttpSpace(value.charCodeAt(from))) from++;
  while (to > from && __isHttpSpace(value.charCodeAt(to - 1))) to--;
  const v = value.slice(from, to);
  for (let i = 0; i < v.length; i++) {
    const c = v.charCodeAt(i);
    if ((c < 32 && c !== 9) || c === 127 || c > 255) throw new TypeError(str.concat("Invalid header value: ", v));
  }
  return v;
}
function __headerName(name: string): string {
  if (!__isToken(name)) throw new TypeError(str.concat("Invalid header name: ", name));
  return name.toLowerCase();
}

// ---- Headers ------------------------------------------------------------------------------------------------------------

function byteString(block: DataView, pos: number, len: number): string {
  const codes = storageBytes.alloc(len * 2);
  for (let i = 0; i < len; i++) storageBytes.store16(codes, i * 2, block.getUint8(pos + i));
  return str.fromCodeUnits(codes, 0, len);
}

// An absent key materializes all pairs. A presence check returns at the
// first match without allocating even the matching field value.
function scan(raw: Uint8Array, key: string | null, names: string[], values: string[], presence: boolean): boolean {
  const block = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (block.byteLength < 2) throw new TypeError("Missing HeaderBlock count");
  const count = block.getUint16(0, true);
  let pos = 2;
  for (let i = 0; i < count; i++) {
    if (block.byteLength - pos < 6) throw new TypeError("Truncated header lengths");
    const n = block.getUint16(pos, true), v = block.getUint32(pos + 2, true);
    pos += 6;
    if (n === 0 || n + v > block.byteLength - pos) throw new TypeError("Invalid header length");
    let match = key === null;
    if (key !== null && n === key.length) {
      let j = 0;
      while (j < n && block.getUint8(pos + j) === key.charCodeAt(j)) j++;
      match = j === n;
    }
    if (match) {
      if (presence) return true;
      if (key === null) names.push(byteString(block, pos, n));
      values.push(byteString(block, pos + n, v));
    }
    pos += n + v;
  }
  if (pos !== block.byteLength) throw new TypeError("Trailing header bytes");
  return values.length !== 0;
}

@internal
export class Headers extends __PlatformObject {
  #rawBlock: Uint8Array | null = null;
  @internal __receive(block: Uint8Array): void { this.#sorted.length = 0; this.#rawBlock = block; }
  @internal __materialize(): void {
    const raw = this.#rawBlock;
    if (raw === null) return;
    scan(raw, null, this.__names, this.__values, false);
    this.#rawBlock = null;
  }
  @internal __block(): Uint8Array {
    if (this.#rawBlock !== null) return this.#rawBlock;
    const count = this.__names.length;
    let size = 2 + count * 6;
    for (let i = 0; i < count; i++) size += this.__names[i]!.length + this.__values[i]!.length;
    if (count > 100 || size > 32770 + 2 * count) throw new TypeError("HTTP headers exceed limit");
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    view.setUint16(0, count, true);
    let pos = 2;
    for (let i = 0; i < count; i++) {
      const name = this.__names[i]!, value = this.__values[i]!;
      view.setUint16(pos, name.length, true);
      view.setUint32(pos + 2, value.length, true);
      pos += 6;
      for (let j = 0; j < name.length; j++) view.setUint8(pos++, name.charCodeAt(j));
      for (let j = 0; j < value.length; j++) view.setUint8(pos++, value.charCodeAt(j));
    }
    return out;
  }
  __names: string[] = [];
  __values: string[] = [];
  __immutable: boolean = false;
  // Empty until the next sorted read after a mutation.
  #sorted: string[][] = [];

  constructor(init?: unknown) {
    super();
    if (init === undefined || init === null) {
      if (init === null) throw new TypeError("Headers: init must be a sequence or a record");
      return;
    }
    if (init instanceof Headers) {
      this.#rawBlock = init.#rawBlock;
      for (let i = 0; i < init.__names.length; i++) { this.__names.push(init.__names[i]!); this.__values.push(init.__values[i]!); }
      return;
    }
    if (__isPrimitive(init)) throw new TypeError("Headers: init must be a sequence or a record");
    if (Array.isArray(init)) {
      const pairs = init as unknown[];
      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i];
        if (!Array.isArray(pair) || (pair as unknown[]).length !== 2) throw new TypeError("Headers: each entry must be a [name, value] pair");
        const p = pair as unknown[];
        this.__add(__rt_toString(p[0]), __rt_toString(p[1]));
      }
      return;
    }
    // the declared types take no Map or Set (only a cast gets one here): refuse it, its entries are not own properties
    if (__isMap(init) || __isSet(init)) throw new TypeError("Headers: pass a Map's entries as an array of pairs");
    const keys = __objKeys(init);
    for (let i = 0; i < keys.length; i++) this.__add(keys[i]!, __rt_toString(__objValue(init, keys, i)));
  }
  @internal __add(name: string, value: string): void {
    const v = __headerValue(value);
    this.__names.push(__headerName(name));
    this.__values.push(v);
    this.#sorted.length = 0;
  }
  @internal __checkMutable(): void {
    if (this.__immutable) throw new TypeError("immutable");
    this.__materialize();
    this.#sorted.length = 0;
  }
  append(name: unknown, value: unknown): void {
    const n = __rt_toString(name), v = __rt_toString(value);
    const value2 = __headerValue(v), lower = __headerName(n);
    this.__checkMutable();
    this.__names.push(lower);
    this.__values.push(value2);
  }
  delete(name: unknown): void {
    const lower = __headerName(__rt_toString(name));
    this.__checkMutable();
    const names: string[] = [], values: string[] = [];
    for (let i = 0; i < this.__names.length; i++) {
      if (this.__names[i] !== lower) { names.push(this.__names[i]!); values.push(this.__values[i]!); }
    }
    this.__names = names;
    this.__values = values;
  }
  get(name: unknown): string | null {
    const lower = __headerName(__rt_toString(name));
    return this.__lookup(lower);
  }
  @internal __lookup(lower: string): string | null {
    if (this.#rawBlock !== null) {
      const values: string[] = [];
      return scan(this.#rawBlock, lower, [], values, false) ? values.join(", ") : null;
    }
    let out: string | null = null;
    for (let i = 0; i < this.__names.length; i++) {
      if (this.__names[i] === lower) out = out === null ? this.__values[i]! : str.concat(str.concat(out, ", "), this.__values[i]!);
    }
    return out;
  }
  getSetCookie(): string[] {
    const out: string[] = [];
    if (this.#rawBlock !== null) {
      scan(this.#rawBlock, "set-cookie", [], out, false);
      return out;
    }
    for (let i = 0; i < this.__names.length; i++) if (this.__names[i] === "set-cookie") out.push(this.__values[i]!);
    return out;
  }
  has(name: unknown): boolean {
    const lower = __headerName(__rt_toString(name));
    if (this.#rawBlock !== null) return scan(this.#rawBlock, lower, [], [], true);
    return this.__names.indexOf(lower) >= 0;
  }
  set(name: unknown, value: unknown): void {
    const n = __rt_toString(name), v = __rt_toString(value);
    const value2 = __headerValue(v), lower = __headerName(n);
    this.__checkMutable();
    let found = false;
    const names: string[] = [], values: string[] = [];
    for (let i = 0; i < this.__names.length; i++) {
      if (this.__names[i] !== lower) { names.push(this.__names[i]!); values.push(this.__values[i]!); }
      else if (!found) { found = true; names.push(lower); values.push(value2); }
    }
    if (!found) { names.push(lower); values.push(value2); }
    this.__names = names;
    this.__values = values;
  }
  // "sort and combine": sorted lower-case names, set-cookie values stay separate
  @internal __sorted(): string[][] {
    this.__materialize();
    const out = this.#sorted;
    if (out.length !== 0 || this.__names.length === 0) return out;
    const seen: string[] = [];
    for (let i = 0; i < this.__names.length; i++) if (seen.indexOf(this.__names[i]!) < 0) seen.push(this.__names[i]!);
    seen.sort();
    for (let i = 0; i < seen.length; i++) {
      const name = seen[i]!;
      if (name === "set-cookie") {
        for (let j = 0; j < this.__names.length; j++) if (this.__names[j] === name) out.push([name, this.__values[j]!]);
      } else {
        out.push([name, this.__lookup(name)!]);
      }
    }
    return out;
  }
  forEach(callback: unknown, thisArg?: unknown): void {
    if (typeof callback !== "function") throw new TypeError("Headers.forEach: the callback must be a function");
    const f = callback as (this: unknown, value: string, name: string, parent: Headers) => void;
    for (let i = 0; i < this.__sorted().length; i++) {
      const pair = this.__sorted()[i]!;
      f.call(thisArg, pair[1]!, pair[0]!, this);
    }
  }
  // Each step reads the headers as they are then: changes made while iterating are seen.
  entries(): __PairIterator<string[]> { return new __PairIterator(() => this.__sorted(), (pair) => [pair[0]!, pair[1]!], "Headers Iterator", false); }
  keys(): __PairIterator<string> { return new __PairIterator(() => this.__sorted(), (pair) => pair[0]!, "Headers Iterator", false); }
  values(): __PairIterator<string> { return new __PairIterator(() => this.__sorted(), (pair) => pair[1]!, "Headers Iterator", false); }
  "@@iterator"(): __PairIterator<string[]> { return this.entries(); }
  get "@@toStringTag"(): string { return "Headers"; }
  @internal override __shown(): __Shown { return __fields("Headers", this.__sorted().flat(), null); }
}

export function __reasonPhrase(s: number): string {
  switch (s) {
    case 200: return "OK"; case 201: return "Created"; case 202: return "Accepted"; case 204: return "No Content";
    case 206: return "Partial Content"; case 301: return "Moved Permanently"; case 302: return "Found"; case 303: return "See Other";
    case 304: return "Not Modified"; case 307: return "Temporary Redirect"; case 308: return "Permanent Redirect";
    case 400: return "Bad Request"; case 401: return "Unauthorized"; case 403: return "Forbidden"; case 404: return "Not Found";
    case 405: return "Method Not Allowed"; case 409: return "Conflict"; case 410: return "Gone"; case 418: return "I'm a Teapot";
    case 429: return "Too Many Requests"; case 500: return "Internal Server Error"; case 501: return "Not Implemented";
    case 502: return "Bad Gateway"; case 503: return "Service Unavailable"; case 504: return "Gateway Timeout";
    default: return "";
  }
}

export function __initHasContentType(init: unknown): boolean {
  if (init === undefined || init === null) return false;
  const h = (init as __ResponseInit).headers;
  return h !== undefined && new Headers(h).has("content-type");
}

export {
  Headers as __lib_Headers,
};
