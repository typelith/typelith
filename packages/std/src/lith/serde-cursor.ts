export const TAG_NULL = 1;
export const TAG_BOOL = 2;
export const TAG_NUMBER = 3;
export const TAG_INT = 4;
export const TAG_STRING = 5;
export const TAG_BYTES = 6;
export const TAG_ARRAY = 7;
export const TAG_MAP = 8;

export class SerdeError extends Error {
  readonly path: string;
  readonly expected: string;
  readonly offset: number;
  constructor(path: string, expected: string, offset: number) {
    super(path + " expected " + expected + " at " + offset);
    this.name = "SerdeError";
    this.path = path;
    this.expected = expected;
    this.offset = offset;
  }
}

// Keep construction behind a never-returning call, even when a cursor read is inlined.
export function failSerde(path: string, expected: string, offset: number): never {
  throw new SerdeError(path, expected, offset);
}

// Wire contract for a bigint carried as text: an optional sign and decimal digits only.
// ECMAScript StringToBigInt would also accept "", blank text, surrounding white space and 0x / 0o / 0b prefixes.
export function parseBigIntText(text: string, offset: number): bigint {
  if (!/^[+-]?[0-9]+$/.test(text)) failSerde("$", "bigint", offset);
  return BigInt(text);
}

export function base64(bytes: Uint8Array): string {
  return bytes.toBase64();
}
export function unbase64(text: string): Uint8Array {
  try {
    return Uint8Array.fromBase64(text);
  } catch {
    throw new DOMException("The string to be decoded is not correctly encoded.", "InvalidCharacterError");
  }
}

function bucket(b: Uint8Array, start: number, end: number, mask: number): number {
  let h = 5381;
  for (let i = start; i < end; i++) h = (h * 33 + b[i]!) | 0;
  return h & mask;
}

export class FieldTable {
  private keys: Uint8Array[] = [];
  private slots: readonly number[];
  readonly names: readonly string[];
  probe(hash: number): number { return this.slots[hash & (this.slots.length - 1)]! - 1; }
  constructor(names: readonly string[], layout?: readonly number[]) {
    this.names = names;
    let capacity = 2;
    while (capacity < names.length * 2) capacity *= 2;
    // Compiled tables already have the probe layout. Third-party callers
    // constructing a table directly get the same layout from their names.
    const slots: number[] = [];
    if (layout === undefined) {
      for (let i = 0; i < capacity; i++) slots.push(0);
    } else if (layout.length !== capacity || !layout.includes(0)) {
      failSerde("$", "open field table", 0);
    }
    this.slots = layout ?? slots;
    const encoder = new TextEncoder();
    for (let i = 0; i < names.length; i++) {
      const b = encoder.encode(names[i]!);
      if (layout === undefined) {
        let at = bucket(b, 0, b.length, capacity - 1);
        while (slots[at] !== 0) at = (at + 1) & (capacity - 1);
        slots[at] = i + 1;
      }
      this.keys.push(b);
    }
  }
  lookup(bytes: Uint8Array, start: number, end: number): number {
    const mask = this.slots.length - 1;
    let at = bucket(bytes, start, end, mask);
    while (this.slots[at] !== 0) {
      const id = this.slots[at]! - 1;
      const key = this.keys[id]!;
      if (key.length === end - start) {
        let j = 0;
        while (j < key.length && bytes[start + j] === key[j]) j++;
        if (j === key.length) return id;
      }
      at = (at + 1) & mask;
    }
    return -1;
  }
  find(key: string): number {
    const b = new TextEncoder().encode(key);
    return this.lookup(b, 0, b.length);
  }
}

// Marks refer to value boundaries. A map step leaves the cursor on the value,
// including for an unknown key. The caller must consume or skip that value.
export interface SerdeReader {
  tag(): number;
  saveMark(): number;
  restoreMark(mark: number): void;
  skip(): void;
  readNull(): null;
  readBool(): boolean;
  /** A number, or a whole number of a format that tells the two apart. `bits` is the precision of the declared type. */
  readFloat(bits: 32 | 64): number;
  /** A whole number of a declared width; the caller checks that it is one and in range. Without a width it has any size. */
  readInteger(bits: 8 | 16 | 32, signed: boolean): number;
  readInteger(bits?: 64, signed?: boolean): bigint;
  readString(): string;
  readBytes(): Uint8Array;
  openArray(): number;
  openMap(): number;
  arrayNext(state: number): boolean;
  mapNextField(state: number, table: FieldTable): number;
  key(): string;
  finish(): void;
  readF64Array?(): number[];
}

export interface SerdeWriter<Out> {
  writeNull(): void;
  writeBool(value: boolean): void;
  writeFloat(value: number, bits: 32 | 64): void;
  writeString(value: string): void;
  writeBytes(value: Uint8Array): void;
  writeInteger(value: number, bits: 8 | 16 | 32, signed: boolean): void;
  writeInteger(value: bigint, bits?: 64, signed?: boolean): void;
  /** `size` is negative when it is not known. */
  beginMap(size: number): void;
  endMap(): void;
  writeKey(key: string): void;
  writeKeyRaw?(quoted: string): void;
  beginArray(size: number): void;
  endArray(): void;
  finish(): Out;
}

type Scalar = null | string | boolean | number | bigint;

// Config formats emit a tape with exclusive subtree ends. No schema is
// needed to tokenize input or rewind an ambiguous array.
export class TokenReader implements SerdeReader {
  private tags: number[] = [];
  private values: Scalar[] = [];
  private ends: number[] = [];
  private stack: number[] = [];
  private at = 0;
  private last = "";
  private append(tag: number, value: Scalar): void {
    this.tags.push(tag);
    this.values.push(value);
    this.ends.push(this.tags.length);
  }
  scalar(value: Scalar): void {
    this.append(value === null ? TAG_NULL : typeof value === "boolean" ? TAG_BOOL :
      typeof value === "number" ? TAG_NUMBER : typeof value === "bigint" ? TAG_INT : TAG_STRING, value);
  }
  beginMap(): void { this.stack.push(this.tags.length); this.append(TAG_MAP, null); }
  beginArray(): void { this.stack.push(this.tags.length); this.append(TAG_ARRAY, null); }
  end(): void { this.ends[this.stack.pop()!] = this.tags.length; }
  tag(): number { return this.tags[this.at] ?? 0; }
  saveMark(): number { return this.at; }
  restoreMark(mark: number): void { this.at = mark; }
  skip(): void { this.at = this.ends[this.at]!; }
  private expect(tag: number, name: string): void {
    if (this.tag() !== tag) failSerde("$", name, this.at);
  }
  readNull(): null { this.expect(TAG_NULL, "null"); this.at++; return null; }
  readString(): string { this.expect(TAG_STRING, "string"); return this.values[this.at++] as string; }
  readFloat(_bits: 32 | 64): number { this.expect(TAG_NUMBER, "number"); return this.values[this.at++] as number; }
  readBool(): boolean { this.expect(TAG_BOOL, "boolean"); return this.values[this.at++] as boolean; }
  readInteger(bits: 8 | 16 | 32, signed: boolean): number;
  readInteger(bits?: 64, signed?: boolean): bigint;
  readInteger(bits?: number): number | bigint { return bits === undefined || bits === 64 ? this.readBig(bits === 64) : this.readFloat(64); }
  /** `sized`: the value is declared with 64 bits. */
  protected readBig(_sized: boolean): bigint {
    if (this.tag() === TAG_STRING) {
      const at = this.at;
      return parseBigIntText(this.readString(), at);
    }
    if (this.tag() === TAG_NUMBER && Number.isSafeInteger(this.values[this.at] as number)) return BigInt(this.readFloat(64));
    this.expect(TAG_INT, "bigint");
    return this.values[this.at++] as bigint;
  }
  readBytes(): Uint8Array { return unbase64(this.readString()); }
  openArray(): number { this.expect(TAG_ARRAY, "array"); return this.ends[this.at++]!; }
  openMap(): number { this.expect(TAG_MAP, "map"); return this.ends[this.at++]!; }
  arrayNext(state: number): boolean { return this.at < state; }
  mapNextField(state: number, table: FieldTable): number {
    if (this.at >= state) return -2;
    this.last = this.readString();
    return table.find(this.last);
  }
  key(): string { return this.last; }
  finish(): void {
    if (this.at !== this.tags.length) failSerde("$", "end of input", this.at);
  }
  readAny(): unknown {
    if (this.tag() === TAG_MAP) {
      const end = this.openMap();
      const result: Record<string, unknown> = {};
      while (this.at < end) {
        const key = this.readString();
        result[key] = this.readAny();
      }
      return result;
    }
    if (this.tag() === TAG_ARRAY) {
      const end = this.openArray();
      const result: unknown[] = [];
      while (this.at < end) result.push(this.readAny());
      return result;
    }
    return this.values[this.at++];
  }
}

// Shared by the specialized and interpreted readers and writers.
// TextDecoder drops a leading BOM, as a reader of UTF-8 bytes does.
export function inputText(input: string | Uint8Array): string {
  if (typeof input === "string") return input;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(input); }
  catch { return failSerde("$", "valid UTF-8", 0); }
}

export function rethrowAt(cause: unknown, path: string, offset: number): never {
  if (cause instanceof SerdeError) {
    return failSerde(path + cause.path.slice(1), cause.expected, cause.offset);
  }
  return failSerde(path, String(cause), offset);
}

const WIDTHS = "a whole number of ";
/** The number that a reader found for a value declared with fewer than 64 bits. */
/** An integer without a declared width: the number it equals when that is exact, so it compares with number literals. */
export function readNumeric(r: SerdeReader): number | bigint {
  const big = r.readInteger(), num = Number(big);
  return Number.isSafeInteger(num) ? num : big;
}
export function fitInteger(value: number, bits: number, signed: boolean, offset: number): number {
  const low = signed ? -(2 ** (bits - 1)) : 0;
  if (!Number.isInteger(value) || value < low || value >= low + 2 ** bits) failSerde("$", WIDTHS + bits + (signed ? " bits" : " bits without a sign"), offset);
  return value;
}
export function fitBigInt(value: bigint, signed: boolean, offset: number): bigint {
  if ((signed ? BigInt.asIntN(64, value) : BigInt.asUintN(64, value)) !== value) failSerde("$", WIDTHS + (signed ? "64 bits" : "64 bits without a sign"), offset);
  return value;
}
export function fitFloat(value: number, offset: number): number {
  const single = Math.fround(value);
  if (!Number.isFinite(single) && Number.isFinite(value)) failSerde("$", "a number in the range of f32", offset);
  return single;
}
