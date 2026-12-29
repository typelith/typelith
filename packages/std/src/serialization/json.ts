import { const as abi } from "lith:internal:core";
import { arr, bytes, is, str } from "lith:internal:core";
// JSON.stringify / JSON.parse (packages/std/lib.d.ts `JSON`).
//
// JSON.stringify follows SerializeJSONProperty for every value kind the subset has:
// `toJSON(key)` methods (class methods and object-literal members, read through a
// structural view: core's dispatch yields the method's closure, called with `this` = the
// object), a replacer function (called with `this` = the holder: the containing object /
// array, or a wrapper object {"": value} at the top level) or a replacer array (property
// list), and `space`. A top-level undefined / function (after toJSON and the replacer)
// yields undefined. Own properties come from reflection (object.ts).
//
// JSON.parse uses the runtime Tape: same grammar, same SyntaxError messages and
// positions (Node 26), same key order of the resulting objects. It produces arrays,
// primitives and plain objects. A `reviver` is applied bottom-up as in InternalizeJSONProperty
// (`this` = the holder, which the reviver may change); deviations: a reviver returning undefined for an array element
// leaves undefined (arrays have no holes), and the third `context` argument ({ source }) is
// not passed.

import { SyntaxError, TypeError } from "../values/errors.js";
import { __isPrimitive, __isTypedArray, __typedElementGet } from "../values/core.js";
import { __numberToAscii, __numberToString, __toIntegerOrInfinity } from "../numbers/numconv.js";
import {
  ObjectCtor$keys, __newObject, __objClassName, __objGet, __objKeys, __objSet, __rt_deleteProperty, typedLength,
} from "../values/object.js";
import { __canonicalIndex, __StrBuf } from "../values/util.js";
import { objectGetInstanceProperty, objectGetOwn, jsonParse, jsonQuote, jsonOpen, jsonNext, jsonKeyHash, jsonNumber, jsonString, jsonMatch, jsonKind, jsonRead, jsonNumbers, objectOmitKey, tableNew, tableHas, tableSet } from "lith:internal:runtime";

// ---- string building ---------------------------------------------------------------------

function newBuf(): __StrBuf {
  return new __StrBuf(16);
}

// A finite number in decimal (ASCII). Formatted straight into the builder: no temporary string, no copy.
function putFiniteNumber(b: __StrBuf, x: number): void {
  if (b.wide) {
    b.puts(__numberToString(x));
    return;
  }
  b.reserve(25);
  b.n = __numberToAscii(b.bytes, b.n, x);
}

function quoteInto(b: __StrBuf, s: string): void {
  const min = str.len(s) + 2;
  if (!b.wide && !str.isAscii(s)) b.widen(min);
  else b.reserve(min);
  const n = jsonQuote(s, b.bytes, b.n, b.wide);
  if ((b.n + n) * (b.wide ? 2 : 1) > bytes.len(b.bytes)) {
    b.reserve(n);
    jsonQuote(s, b.bytes, b.n, b.wide);
  }
  b.n += n;
}

// ---- JSON.stringify ----------------------------------------------------------------------

type PropertyReader = (o: unknown, key: string) => unknown;
type JsonCallback = (this: unknown, key: string, value: unknown) => unknown;

class StringifyState {
  buf: __StrBuf;
  gap: string;
  indent: string;
  read: PropertyReader;
  replacerFn: JsonCallback | null;
  // the replacer array's property list (null: all own enumerable properties)
  propList: string[] | null;
  stack: unknown[];
  // how stack[i] was reached from stack[i-1]: a property name, or an index when keyIsIndex
  stackKeys: string[];
  stackIdx: boolean[];
  constructor(gap: string, read: PropertyReader) {
    this.buf = newBuf();
    this.gap = gap;
    this.indent = "";
    this.read = read;
    this.replacerFn = null;
    this.propList = null;
    this.stack = arr.alloc(0);
    this.stackKeys = arr.alloc(0) as string[];
    this.stackIdx = arr.alloc(0) as boolean[];
  }
}

function isSkipped(v: unknown): boolean {
  return is.undefined(v) || is.function(v);
}

function ctorName(o: unknown): string {
  if (is.array(o)) return "Array";
  const c = __objClassName(o);
  return str.len(c) === 0 ? "Object" : c;
}

function keyText(key: string, isIndex: boolean): string {
  if (isIndex) return str.concat("index ", key);
  return str.concat(str.concat("property '", key), "'");
}

function circularError(st: StringifyState, v: unknown, key: string, isIndex: boolean): TypeError {
  const size = arr.len(st.stack);
  let start = 0;
  for (let i = 0; i < size; i++) {
    if (arr.get(st.stack, i) === v) {
      start = i;
      break;
    }
  }
  const b = newBuf();
  b.puts("Converting circular structure to JSON\n    --> starting at object with constructor '");
  b.puts(ctorName(arr.get(st.stack, start)));
  b.puts("'");
  const prefixEnd = start + 3 < size ? start + 3 : size;
  for (let i = start + 1; i < prefixEnd; i++) circularLine(st, b, i);
  if (size > prefixEnd + 1) b.puts("\n    |     ...");
  const postfixStart = prefixEnd > size - 1 ? prefixEnd : size - 1;
  for (let i = postfixStart; i < size; i++) circularLine(st, b, i);
  b.puts("\n    --- ");
  b.puts(keyText(key, isIndex));
  b.puts(" closes the circle");
  return new TypeError(b.done());
}

function circularLine(st: StringifyState, b: __StrBuf, i: number): void {
  b.puts("\n    |     ");
  b.puts(keyText(arr.get(st.stackKeys, i) as string, arr.get(st.stackIdx, i) as boolean));
  b.puts(" -> object with constructor '");
  b.puts(ctorName(arr.get(st.stack, i)));
  b.puts("'");
}

function enter(st: StringifyState, v: unknown, key: string, isIndex: boolean): void {
  const n = arr.len(st.stack);
  for (let i = 0; i < n; i++) {
    if (arr.get(st.stack, i) === v) throw circularError(st, v, key, isIndex);
  }
  arr.push(st.stack, v);
  arr.push(st.stackKeys, key);
  arr.push(st.stackIdx, isIndex);
}

function leave(st: StringifyState): void {
  const n = arr.len(st.stack) - 1;
  arr.setLen(st.stack, n);
  arr.setLen(st.stackKeys, n);
  arr.setLen(st.stackIdx, n);
}

function newline(st: StringifyState): void {
  st.buf.put(10);
  st.buf.puts(st.indent);
}

type ToJsonView = { toJSON: unknown };

// Steps 1-3 of SerializeJSONProperty: toJSON(key), then the replacer function.
function prepValue(st: StringifyState, holder: unknown, key: string, v: unknown): unknown {
  if (!__isPrimitive(v)) {
    const f = is.array(v) ? objectGetOwn(v, "toJSON") : (v as ToJsonView).toJSON;
    if (is.function(f)) v = (f as (this: unknown, key: string) => unknown).call(v, key);
  }
  const r = st.replacerFn;
  if (r !== null) v = r.call(holder, key, v);
  return v;
}

// Writes a value that is not skipped (see isSkipped); toJSON / the replacer already applied.
function serialize(st: StringifyState, v: unknown, key: string, isIndex: boolean): void {
  const b = st.buf;
  if (is.null(v)) {
    b.puts("null");
  } else if (is.boolean(v)) {
    b.puts((v as boolean) ? "true" : "false");
  } else if (is.number(v)) {
    const x = v as number;
    if (x !== x || x === 1 / 0 || x === -1 / 0) b.puts("null");
    else putFiniteNumber(b, x);
  } else if (is.string(v)) {
    quoteInto(b, v as string);
  } else if (is.bigint(v)) {
    throw new TypeError("Do not know how to serialize a BigInt");
  } else if (is.array(v)) {
    const a = v as unknown[];
    const n = arr.len(a);
    enter(st, v, key, isIndex);
    if (n === 0) {
      b.puts("[]");
      leave(st);
      return;
    }
    const stepback = st.indent;
    const hasGap = str.len(st.gap) > 0;
    st.indent = str.concat(st.indent, st.gap);
    b.put(91);
    // Replacers may shrink the array; still visit the snapshotted length and
    // pass undefined for removed elements so the replacer can supply a value.
    for (let i = 0; i < n; i++) {
      if (i > 0) b.put(44);
      if (hasGap) newline(st);
      const e0 = i < arr.len(a) ? arr.get(a, i) : undefined;
      // The index key is only observable through toJSON, the replacer and the circular-structure path of
      // nested values; a primitive element without a replacer needs no key string
      if (st.replacerFn === null && __isPrimitive(e0)) {
        if (isSkipped(e0)) b.puts("null");
        else serialize(st, e0, "", true);
        continue;
      }
      const ik = __numberToString(i);
      const e = prepValue(st, a, ik, e0);
      if (isSkipped(e)) b.puts("null");
      else serialize(st, e, ik, true);
    }
    st.indent = stepback;
    if (hasGap) newline(st);
    b.put(93);
    leave(st);
  } else {
    enter(st, v, key, isIndex);
    const read = st.read;
    const plist = st.propList;
    // Snapshot only names. A getter or a nested toJSON may change any later value.
    const keys = plist !== null ? plist : __objKeys(v);
    const n = arr.len(keys);
    const stepback = st.indent;
    const hasGap = str.len(st.gap) > 0;
    st.indent = str.concat(st.indent, st.gap);
    b.put(123);
    let any = false;
    for (let i = 0; i < n; i++) {
      const k = arr.get(keys, i) as string;
      const pv = prepValue(st, v, k, read(v, k));
      if (isSkipped(pv)) continue;
      if (any) b.put(44);
      any = true;
      if (hasGap) newline(st);
      quoteInto(b, k);
      b.put(58);
      if (hasGap) b.put(32);
      serialize(st, pv, k, false);
    }
    st.indent = stepback;
    if (any && hasGap) newline(st);
    b.put(125);
    leave(st);
  }
}

function gapOf(space: unknown): string {
  if (is.number(space)) {
    let n = __toIntegerOrInfinity(space as number);
    if (n > 10) n = 10;
    let g = "";
    for (let i = 0; i < n; i++) g = str.concat(g, " ");
    return g;
  }
  if (is.string(space)) {
    const s = space as string;
    return str.len(s) <= 10 ? s : str.slice(s, 0, 10);
  }
  return "";
}

function stringifyWith(st: StringifyState, value: unknown): string | undefined {
  let holder: unknown = undefined;
  if (st.replacerFn !== null) {
    holder = holderOf(value);
  }
  const v = prepValue(st, holder, "", value);
  if (isSkipped(v)) return undefined;
  serialize(st, v, "", false);
  return st.buf.done();
}

// JSON.stringify(value, null, gap); undefined for undefined / functions.
export function stringifyWithGap(value: unknown, gap: string): string | undefined {
  // Console %j only visits own keys and need not retain arbitrary instance methods.
  return stringifyWith(new StringifyState(gap, __objGet), value);
}

export function JSON$stringify<T = unknown>(
  value: unknown,
  replacer?: JsonCallback | (string | number)[] | null,
  space?: number | string,
): string | undefined {
  // Functions are skipped before serialization. Property lists may select inherited getters;
  // TypedArray canonical indices read elements directly.
  const st = new StringifyState(gapOf(space), (o, k) => {
    if (__isTypedArray(o)) {
      const idx = __canonicalIndex(k);
      if (idx >= 0) return idx < typedLength(o) ? __typedElementGet(o, idx) : undefined;
    }
    return objectGetInstanceProperty(o, k);
  });
  if (is.function(replacer)) {
    st.replacerFn = replacer as JsonCallback;
  } else if (is.array(replacer)) {
    // The property list: string and number elements as strings, first occurrence of each (SerializeJSONProperty
    // step 4.b). The seen-set is the runtime's set table (what Set wraps), used directly so that JSON.stringify
    // does not link the Set class; the dedupe stays linear.
    const src = replacer as unknown[];
    const list = arr.alloc(0) as string[];
    const seen = tableNew(abi.TABLE_KIND_SET);
    const n = arr.len(src);
    for (let i = 0; i < n; i++) {
      const e = arr.get(src, i);
      let item = "";
      if (is.string(e)) item = e as string;
      else if (is.number(e)) item = __numberToString(e as number);
      else continue;
      if (tableHas(seen, item)) continue;
      tableSet(seen, item, undefined);
      arr.push(list, item);
    }
    st.propList = list;
  }
  return stringifyWith(st, value);
}

// ---- JSON.parse --------------------------------------------------------------------------

// The holder object `{ "": value }` the reviver / replacer is first called with.
function holderOf(value: unknown): Record<string, unknown> {
  const h = __newObject();
  __objSet(h, "", value);
  return h;
}

export function JSON$parse<T = unknown>(text: string, reviver?: JsonCallback): unknown {
  const out: unknown[] = arr.alloc(0);
  const error = jsonParse(text, out);
  if (is.string(error)) throw new SyntaxError(error as string);
  const v = arr.get(out, 0);
  if (!is.function(reviver)) return v;
  return internalize(holderOf(v), "", v, reviver as JsonCallback);
}

// InternalizeJSONProperty(holder, name, reviver) with val = holder[name]: the reviver sees
// children first; undefined results delete object properties (and leave undefined in arrays).
function internalize(
  holder: unknown,
  name: string,
  val: unknown,
  reviver: JsonCallback,
): unknown {
  if (is.array(val)) {
    const a = val as unknown[];
    const n = arr.len(a);
    for (let i = 0; i < n; i++) {
      const current = i < arr.len(a) ? arr.get(a, i) : undefined;
      const next = internalize(a, __numberToString(i), current, reviver);
      // A callback can truncate the holder. Only a defined result recreates the index.
      if (i >= arr.len(a)) {
        if (is.undefined(next)) continue;
        arr.setLen(a, i + 1);
      }
      arr.set(a, i, next);
    }
  } else if (!__isPrimitive(val) && !is.function(val)) {
    // the keys as they are before the children are revived (EnumerableOwnProperties), each read when it is reached
    for (const k of ObjectCtor$keys(val)) {
      const nv = internalize(val, k, __objGet(val, k), reviver);
      if (is.undefined(nv)) __rt_deleteProperty(val, k);
      else __objSet(val, k, nv);
    }
  }
  return reviver.call(holder, name, val);
}

export {
  JSON$parse as __lib_JSON$parse,
  JSON$stringify as __lib_JSON$stringify,
};

// The generated readers keep the source and its index together. A token
// position is local to that cursor and never an address.
export function __jsonOpen(text: string): unknown[] {
  const cursor: unknown[] = arr.alloc(0);
  const error = jsonOpen(text, cursor);
  if (is.string(error)) throw new SyntaxError(error as string);
  return cursor;
}

import { JsonStringWriter, FieldTable, failSerde, TAG_ARRAY, TAG_BOOL, TAG_INT, TAG_MAP, TAG_NULL, TAG_NUMBER, TAG_STRING, parseBigIntText, unbase64, type SerdeReader } from "../lith/serde-cursor.js";

export function __jsonWriter(): JsonStringWriter { return new JsonStringWriter(); }
export function __jsonFields(names: string[], slots: number[]): FieldTable { return new FieldTable(names, slots); }
export function __jsonReader(text: string): JsonTapeReader { return new JsonTapeReader(text); }
export function __jsonSet(o: unknown, key: string, v: unknown): void { __objSet(o, key, v); }
export function __jsonOmit(o: unknown, key: string): void {
  if (!objectOmitKey(o, key)) failOmit();
}
function failOmit(): never {
  throw new TypeError("Cannot omit missing JSON property");
}
export function __jsonPush(a: unknown[], v: unknown): void { arr.push(a, v); }
export function __jsonRemember(extra: unknown, key: string, value: unknown): unknown {
  const a: unknown[] = is.undefined(extra) ? arr.alloc(0) : extra as unknown[];
  arr.push(a, key);
  arr.push(a, value);
  return a;
}
export function __jsonFinish(extra: unknown, o: unknown): void {
  if (is.undefined(extra)) return;
  const a = extra as unknown[];
  for (let i = 0; i < arr.len(a); i += 2) __objSet(o, arr.get(a, i) as string, arr.get(a, i + 1));
}

export class JsonTapeReader implements SerdeReader {
  private tape: unknown[];
  private at = 0;
  private last = 0;
  private serde: boolean;
  constructor(text: string, serde: boolean = false) {
    this.serde = serde;
    if (serde) {
      const cursor: unknown[] = arr.alloc(0);
      const error = jsonOpen(text, cursor);
      if (is.string(error)) failSerde("$", error as string, 0);
      this.tape = cursor;
    } else {
      this.tape = __jsonOpen(text);
    }
  }
  saveMark(): number { return this.at; }
  restoreMark(mark: number): void { this.at = mark; }
  skip(): void { this.at = jsonNext(this.tape, this.at); }
  tag(): number {
    const k = jsonKind(this.tape, this.at);
    if (k === 123) return TAG_MAP;
    if (k === 91) return TAG_ARRAY;
    if (k === 34) return TAG_STRING;
    if (k === 110) return TAG_NULL;
    if (k === 116 || k === 102) return TAG_BOOL;
    return TAG_NUMBER;
  }
  fail(expected: string): never {
    if (this.serde) return failSerde("$", expected, this.at);
    if (this.at >= jsonNext(this.tape, 0)) __jsonMissing(expected);
    const k = this.tag();
    const actual = k === TAG_MAP ? "object" : k === TAG_ARRAY ? "array" : k === TAG_STRING ? "string" :
      k === TAG_NULL ? "null" : k === TAG_BOOL ? "boolean" : "number";
    throw new TypeError("JSON.parse: expected " + expected + ", got " + actual);
  }
  readF64(): number {
    if (this.tag() !== TAG_NUMBER) this.fail("number");
    return jsonNumber(this.tape, this.at++);
  }
  readBool(): boolean {
    if (this.tag() !== TAG_BOOL) this.fail("boolean");
    return jsonKind(this.tape, this.at++) === 116;
  }
  readNull(): null {
    if (this.tag() !== TAG_NULL) this.fail("null");
    this.at++;
    return null;
  }
  readString(): string {
    if (this.tag() !== TAG_STRING) this.fail("string");
    return jsonString(this.tape, this.at++) as string;
  }
  readBigInt(): bigint {
    const at = this.at;
    const s = this.readString();
    return parseBigIntText(s, at);
  }
  readBytes(): Uint8Array {
    const at = this.at;
    const s = this.readString();
    if (!this.serde) return unbase64(s);
    try { return unbase64(s); } catch { return failSerde("$", "base64", at); }
  }
  openMap(): number {
    if (this.tag() !== TAG_MAP) this.fail("object");
    return jsonNext(this.tape, this.at++);
  }
  openArray(): number {
    if (this.tag() !== TAG_ARRAY) this.fail("array");
    return jsonNext(this.tape, this.at++);
  }
  arrayNext(state: number): boolean { return this.at < state; }
  mapNextField(state: number, fields: FieldTable): number {
    if (this.at >= state) return -2;
    this.last = this.at++;
    let hash = jsonKeyHash(this.tape, this.last);
    for (;;) {
      const id = fields.probe(hash++);
      if (id < 0 || jsonMatch(this.tape, this.last, fields.names[id]!)) return id;
    }
  }
  // JSON keeps the last spelling of a duplicate key. Check ahead only
  // on a rejected value, then resume at the next sibling.
  retryDuplicate(state: number, start: number, fields: FieldTable, id: number, cause: unknown): void {
    if (id < 0) throw cause;
    const key = fields.names[id]!;
    const next = jsonNext(this.tape, start);
    for (let j = next; j < state; j = jsonNext(this.tape, j + 1)) {
      if (jsonMatch(this.tape, j, key)) {
        this.at = next;
        return;
      }
    }
    throw cause;
  }
  key(): string { return jsonString(this.tape, this.last) as string; }
  readF64Array(): number[] {
    if (this.tag() !== TAG_ARRAY) this.fail("array");
    const result = jsonNumbers(this.tape, this.at);
    if (is.number(result)) return this.failNumberAt(result as number);
    this.skip();
    return result as number[];
  }
  private failNumberAt(offset: number): never {
    const index = offset - (this.at + 1);
    this.at = offset;
    if (this.serde) return failSerde("$[" + index + "]", "number", offset);
    return this.fail("number");
  }
  readAny(): unknown {
    const out: unknown[] = arr.alloc(0);
    jsonRead(this.tape, this.at, out);
    this.skip();
    return arr.get(out, 0);
  }
  finish(): void {}
}

function __jsonMissing(expected: string): never {
  throw new TypeError("JSON.parse: expected " + expected + ", got undefined");
}
// The generated mask check guarantees at least one missing bit. Only on failure
// select the first in declaration order. Kinds are single words from unionKind.
export function __jsonMissingField(fields: FieldTable, base: number, missing: number, kinds: string, offset: number | undefined): never {
  const i = 31 - Math.clz32(missing & -missing);
  const expected = kinds.split(" ")[i]!;
  if (offset === undefined) return __jsonMissing(expected);
  return failSerde("$." + fields.names[base + i]!, expected, offset);
}
// `input` is any serde cursor. Typed as SerdeReader, a CborByteReader argument fails call verification (TSS0017:
// discriminated unions over CBOR did not compile), so every format arrives as unknown and is cast, like __any's.
export function __jsonField(input: unknown, name: string): unknown {
  const reader = input as SerdeReader;
  const state = reader.openMap();
  const table = new FieldTable([name]);
  let value: unknown;
  for (;;) {
    const fid = reader.mapNextField(state, table);
    if (fid === -2) return value;
    if (fid < 0) reader.skip();
    else if (reader.tag() === TAG_STRING) value = reader.readString();
    else if (reader.tag() === TAG_NUMBER) value = reader.readF64();
    else if (reader.tag() === TAG_INT) {
      // Binary formats (CBOR) report integers as TAG_INT: a safe integer is the number it equals, a wider one stays a bigint.
      const big = reader.readBigInt();
      const num = Number(big);
      value = Number.isSafeInteger(num) ? num : big;
    }
    else if (reader.tag() === TAG_BOOL) value = reader.readBool();
    else reader.skip();
  }
}
