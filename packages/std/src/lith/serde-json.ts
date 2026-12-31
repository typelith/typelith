// The JSON text of lith:serde and of the global JSON: a reader over the tape of the runtime and a writer into one buffer.
import { arr, bytes, is, str } from "lith:internal:core";
import { objectOmitKey, jsonQuote, jsonOpen, jsonNext, jsonKeyHash, jsonNumber, jsonString, jsonMatch, jsonKind, jsonRead, jsonNumbers } from "lith:internal:runtime";
import { SyntaxError, TypeError } from "../values/errors.js";
import { __numberToAscii, __numberToString } from "../numbers/numconv.js";
import { __objSet } from "../values/object.js";
import { __StrBuf } from "../values/util.js";
import {
  FieldTable, TAG_ARRAY, TAG_BOOL, TAG_INT, TAG_MAP, TAG_NULL, TAG_NUMBER, TAG_STRING, base64, failSerde, readNumeric, parseBigIntText, unbase64, type SerdeReader, type SerdeWriter,
} from "./serde-cursor.js";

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

/** `strict`: what is not finite is null. `gap` is what one level is indented by. */
export class JsonStringWriter implements SerdeWriter<string> {
  private readonly buf = new __StrBuf(16);
  private readonly strict: boolean;
  private readonly gap: string;
  private readonly hasGap: boolean;
  private indent = "";
  private depth = 0;
  /** Something stands before the next item of the container. */
  private follows = false;
  /** The next value belongs to a key. */
  private keyed = false;
  constructor(strict: boolean = true, gap: string = "") {
    this.strict = strict;
    this.gap = gap;
    this.hasGap = str.len(gap) > 0;
  }

  private newline(): void {
    this.buf.put(10);
    this.buf.puts(this.indent);
  }
  private item(): void {
    if (this.keyed) {
      this.keyed = false;
      return;
    }
    if (this.follows) this.buf.put(44);
    this.follows = true;
    if (this.hasGap && this.depth > 0) this.newline();
  }
  private begin(bracket: number): void {
    this.item();
    this.buf.put(bracket);
    this.follows = false;
    this.depth++;
    if (this.hasGap) this.indent = str.concat(this.indent, this.gap);
  }
  // A container completes an item of the one around it, also when it is empty.
  private end(bracket: number): void {
    this.depth--;
    if (this.hasGap) {
      this.indent = str.slice(this.indent, 0, str.len(this.indent) - str.len(this.gap));
      if (this.follows) this.newline();
    }
    this.buf.put(bracket);
    this.follows = true;
  }

  writeNull(): void { this.item(); this.buf.puts("null"); }
  writeBool(value: boolean): void { this.item(); this.buf.puts(value ? "true" : "false"); }
  writeFloat(value: number, _bits: 32 | 64): void {
    this.item();
    if (value - value === 0) putFiniteNumber(this.buf, value);
    else this.buf.puts(this.strict ? "null" : __numberToString(value));
  }
  writeInteger(value: number, bits: 8 | 16 | 32, signed: boolean): void;
  writeInteger(value: bigint, bits?: 64, signed?: boolean): void;
  writeInteger(value: number | bigint): void {
    // No JSON number holds every bigint
    if (typeof value === "bigint") this.writeString(String(value));
    else this.writeFloat(value, 64);
  }
  writeString(value: string): void { this.item(); quoteInto(this.buf, value); }
  writeBytes(value: Uint8Array): void { this.writeString(base64(value)); }
  beginArray(_size: number): void { this.begin(91); }
  endArray(): void { this.end(93); }
  beginMap(_size: number): void { this.begin(123); }
  endMap(): void { this.end(125); }
  writeKey(key: string): void {
    this.item();
    quoteInto(this.buf, key);
    this.buf.put(58);
    if (this.hasGap) this.buf.put(32);
    this.keyed = true;
  }
  writeKeyRaw(quotedKeyAndColon: string): void {
    this.item();
    this.buf.puts(quotedKeyAndColon);
    this.keyed = true;
  }
  finish(): string { return this.buf.done(); }
}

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
  /** The source and its index: a position is local to it and never an address. */
  private tape: unknown[] = arr.alloc(0);
  private at = 0;
  private last = 0;
  private serde: boolean;
  constructor(text: string, serde: boolean = false) {
    this.serde = serde;
    const error = jsonOpen(text, this.tape);
    if (!is.string(error)) return;
    if (serde) failSerde("$", error as string, 0);
    throw new SyntaxError(error as string);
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
  readFloat(_bits: 32 | 64): number {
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
  readInteger(bits: 8 | 16 | 32, signed: boolean): number;
  readInteger(bits?: 64, signed?: boolean): bigint;
  readInteger(bits?: number): number | bigint {
    if (bits !== undefined && bits !== 64) return this.readFloat(64);
    const at = this.at;
    // Other programs write 64 bits as a number: one that is exact is accepted
    if (bits === 64 && this.tag() === TAG_NUMBER) {
      const x = this.readFloat(64);
      return Number.isSafeInteger(x) ? BigInt(x) : failSerde("$", "bigint", at);
    }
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
    else if (reader.tag() === TAG_NUMBER) value = reader.readFloat(64);
    else if (reader.tag() === TAG_INT) value = readNumeric(reader);
    else if (reader.tag() === TAG_BOOL) value = reader.readBool();
    else reader.skip();
  }
}
