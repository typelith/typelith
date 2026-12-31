// RFC 8949. The cursor owns no decoded object tree. Definite byte strings are
// views into the input, and a map key is decoded only if key() is requested.
import {
  failSerde, TAG_ARRAY, TAG_BOOL, TAG_BYTES, TAG_INT, TAG_MAP, TAG_NULL, TAG_NUMBER, TAG_STRING,
  type FieldTable, type SerdeReader, type SerdeWriter,
} from "./serde-cursor.js";

export class CborByteReader implements SerdeReader {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  private pos = 0;
  // Stack of open arrays/maps. Counts refer to items or pairs, respectively.
  private readonly starts: number[] = [];
  private readonly counts: number[] = [];
  private keyStart = 0;
  private keyEnd = 0;
  private chunkedKey = "";

  constructor(input: Uint8Array) {
    this.bytes = input;
    this.view = new DataView(input.buffer, input.byteOffset, input.byteLength);
  }

  private fail(expected: string): never {
    return failSerde("$", expected, this.pos);
  }

  saveMark(): number { return this.pos; }

  // A mark denotes the start of one value, before any of its children.
  // Preserve the frame that already admitted this value in the parent.
  restoreMark(mark: number): void {
    if (mark < 0 || mark > this.pos || !Number.isInteger(mark)) this.fail("CBOR mark");
    while (this.starts.length && this.starts[this.starts.length - 1]! >= mark) {
      this.starts.pop();
      this.counts.pop();
    }
    this.pos = mark;
  }

  finish(): void {
    if (this.starts.length || this.pos !== this.bytes.length) this.fail("end of CBOR item");
  }

  private peek(): number {
    if (this.pos >= this.bytes.length) this.fail("CBOR item");
    return this.bytes[this.pos]!;
  }

  private take(size: number): number {
    if (size > this.bytes.length - this.pos) this.fail("complete CBOR item");
    const at = this.pos;
    this.pos += size;
    return at;
  }

  tag(): number {
    const b = this.peek();
    switch (b >> 5) {
      case 0: case 1: return TAG_INT;
      case 2: return TAG_BYTES;
      case 3: return TAG_STRING;
      case 4: return TAG_ARRAY;
      case 5: return TAG_MAP;
      case 6: {
        const mark = this.pos;
        const tag = this.length(6);
        this.pos = mark;
        if (tag === 2 || tag === 3) return TAG_INT;
        return this.fail("CBOR bignum tag");
      }
      default:
        if (b === 0xf4 || b === 0xf5) return TAG_BOOL;
        if (b === 0xf6) return TAG_NULL;
        if (b >= 0xf9 && b <= 0xfb) return TAG_NUMBER;
        return this.fail("CBOR scalar");
    }
  }

  // All arguments except full-width integers must fit the actual input.
  // Never coerce a 64-bit integer to double on the bigint path.
  private length(major: number): number {
    const head = this.peek();
    if ((head >> 5) !== major) this.fail("CBOR major type " + major);
    this.pos++;
    const code = head & 31;
    if (code < 24) return code;
    if (code === 24) return this.bytes[this.take(1)]!;
    if (code === 25) return this.view.getUint16(this.take(2));
    if (code === 26) return this.view.getUint32(this.take(4));
    if (code === 27) {
      const offset = this.take(8);
      const n = this.view.getUint32(offset) * 4294967296 + this.view.getUint32(offset + 4);
      if (!Number.isSafeInteger(n)) this.fail("safe CBOR length or integer");
      return n;
    }
    return this.fail("definite CBOR length or integer");
  }

  readNull(): null {
    if (this.peek() !== 0xf6) this.fail("null");
    this.pos++;
    return null;
  }

  readBool(): boolean {
    const b = this.peek();
    if (b !== 0xf4 && b !== 0xf5) this.fail("boolean");
    this.pos++;
    return b === 0xf5;
  }

  readInteger(bits: 8 | 16 | 32, signed: boolean): number;
  readInteger(bits?: 64, signed?: boolean): bigint;
  readInteger(bits?: number): number | bigint { return bits === undefined || bits === 64 ? this.readBig() : this.readFloat(64); }
  private readBig(): bigint {
    const head = this.peek();
    const major = head >> 5;
    if (major === 6) {
      const tag = this.length(6);
      if (tag !== 2 && tag !== 3) this.fail("CBOR bignum tag");
      const data = this.readBytes();
      let magnitude = 0n;
      for (let i = 0; i < data.length; i++) magnitude = (magnitude << 8n) | BigInt(data[i]!);
      return tag === 2 ? magnitude : -1n - magnitude;
    }
    if (major > 1) this.fail("bigint");
    let magnitude: bigint;
    if ((head & 31) === 27) {
      this.pos++;
      const offset = this.take(8);
      magnitude = (BigInt(this.view.getUint32(offset)) << 32n) | BigInt(this.view.getUint32(offset + 4));
    } else {
      magnitude = BigInt(this.length(major));
    }
    return major === 0 ? magnitude : -1n - magnitude;
  }

  readFloat(_bits: 32 | 64): number {
    const b = this.peek();
    if (b < 32) return this.length(0);
    if (b < 64 || (b >> 5) === 6) {
      const value = b < 64 ? -1 - this.length(1) : Number(this.readBig());
      if (!Number.isSafeInteger(value)) this.fail("safe integer");
      return value;
    }
    if (b < 0xf9 || b > 0xfb) this.fail("number");
    this.pos++;
    if (b === 0xf9) return this.view.getFloat16(this.take(2));
    if (b === 0xfa) return this.view.getFloat32(this.take(4));
    return this.view.getFloat64(this.take(8));
  }

  private chunk(major: number): Uint8Array {
    const offset = this.take(this.length(major));
    return this.bytes.subarray(offset, this.pos);
  }

  readBytes(): Uint8Array {
    if (this.peek() !== 0x5f) return this.chunk(2);
    this.pos++;
    // Discontiguous chunks cannot be represented by one subarray.
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (this.peek() !== 0xff) {
      const chunk = this.chunk(2);
      chunks.push(chunk);
      size += chunk.length;
    }
    this.pos++;
    const result = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) {
      result.set(chunk, at);
      at += chunk.length;
    }
    return result;
  }

  private text(bytes: Uint8Array): string {
    try { return this.decoder.decode(bytes); }
    catch { return this.fail("valid UTF-8"); }
  }

  readString(): string {
    if (this.peek() !== 0x7f) return this.text(this.chunk(3));
    this.pos++;
    let result = "";
    // Each chunk must independently be valid UTF-8 (§3.2.3).
    while (this.peek() !== 0xff) result += this.text(this.chunk(3));
    this.pos++;
    return result;
  }

  private begin(major: number): number {
    const start = this.pos;
    let count = -1;
    if (this.peek() === ((major << 5) | 31)) this.pos++;
    else count = this.length(major);
    if (this.starts.length >= 512) this.fail("CBOR nesting at most 512");
    this.starts.push(start);
    this.counts.push(count);
    return this.starts.length - 1;
  }

  openArray(): number { return this.begin(4); }
  openMap(): number { return this.begin(5); }

  arrayNext(state: number): boolean {
    if (state !== this.counts.length - 1 || state < 0) this.fail("open CBOR container");
    const remaining = this.counts[state]!;
    if (remaining > 0) {
      this.counts[state] = remaining - 1;
      return true;
    }
    if (remaining < 0) {
      if (this.peek() !== 0xff) return true;
      this.pos++;
    }
    this.counts.pop();
    this.starts.pop();
    return false;
  }

  mapNextField(state: number, table: FieldTable): number {
    if (!this.arrayNext(state)) return -2;
    if (this.peek() === 0x7f) {
      this.keyStart = -1;
      this.chunkedKey = this.readString();
      return table.find(this.chunkedKey);
    }
    this.keyStart = this.take(this.length(3));
    this.keyEnd = this.pos;
    return table.lookup(this.bytes, this.keyStart, this.keyEnd);
  }

  key(): string {
    return this.keyStart < 0 ? this.chunkedKey : this.text(this.bytes.subarray(this.keyStart, this.keyEnd));
  }

  // CBOR maps/arrays store counts rather than byte lengths. Walk their
  // headers, skipping definite strings in constant time without decoding.
  skip(): void {
    const head = this.peek();
    const major = head >> 5;
    if (major === 4 || major === 5) {
      const state = this.begin(major);
      while (this.arrayNext(state)) {
        this.skip();
        if (major === 5) this.skip();
      }
    } else if (major === 2 || major === 3) {
      if ((head & 31) === 31) {
        this.pos++;
        while (this.peek() !== 0xff) this.take(this.length(major));
        this.pos++;
      } else this.take(this.length(major));
    } else if (major === 6) {
      const tag = this.length(6);
      if ((tag !== 2 && tag !== 3) || this.peek() >> 5 !== 2) this.fail("CBOR bignum");
      this.skip();
    } else if (major === 7) {
      this.tag();
      this.take(head < 0xf9 ? 1 : 1 + (1 << (head - 0xf8)));
    } else if ((head & 31) === 27) this.take(9);
    else this.length(major);
  }
}

export class CborByteWriter implements SerdeWriter<Uint8Array> {
  private bytes = new Uint8Array(128);
  private view = new DataView(this.bytes.buffer);
  private pos = 0;
  private readonly encoder = new TextEncoder();
  private readonly indefinite: boolean[] = [];

  private reserve(n: number): number {
    const at = this.pos;
    const end = at + n;
    if (end > this.bytes.length) {
      const next = new Uint8Array(Math.max(this.bytes.length * 2, end));
      next.set(this.bytes);
      this.bytes = next;
      this.view = new DataView(next.buffer);
    }
    this.pos = end;
    return at;
  }

  private byte(b: number): void {
    const at = this.reserve(1);
    this.bytes[at] = b;
  }

  private header(major: number, value: number): void {
    const base = major << 5;
    if (value < 24) {
      this.byte(base + value);
    } else if (value <= 255) {
      this.byte(base + 24);
      this.byte(value);
    } else if (value <= 65535) {
      const at = this.reserve(3);
      this.bytes[at] = base + 25;
      this.view.setUint16(at + 1, value);
    } else if (value <= 0xffffffff) {
      const at = this.reserve(5);
      this.bytes[at] = base + 26;
      this.view.setUint32(at + 1, value);
    } else this.writeBig(major === 1 ? -1n - BigInt(value) : BigInt(value));
  }

  writeNull(): void { this.byte(0xf6); }
  writeBool(v: boolean): void { this.byte(v ? 0xf5 : 0xf4); }

  writeInteger(v: number, bits: 8 | 16 | 32, signed: boolean): void;
  writeInteger(v: bigint, bits?: 64, signed?: boolean): void;
  writeInteger(v: number | bigint): void {
    if (typeof v === "bigint") this.writeBig(v);
    else this.header(v < 0 ? 1 : 0, v < 0 ? -1 - v : v);
  }
  private writeBig(v: bigint): void {
    const magnitude = v < 0n ? -1n - v : v;
    const major = v < 0n ? 1 : 0;
    if (magnitude <= 0xffffffffn) {
      this.header(major, Number(magnitude));
    } else if (magnitude <= 0xffffffffffffffffn) {
      const at = this.reserve(9);
      this.bytes[at] = (major << 5) + 27;
      this.view.setUint32(at + 1, Number(magnitude >> 32n));
      this.view.setUint32(at + 5, Number(magnitude & 0xffffffffn));
    } else {
      this.byte(v < 0n ? 0xc3 : 0xc2);
      let n = 0;
      for (let x = magnitude; x > 0n; x >>= 8n) n++;
      this.header(2, n);
      const at = this.reserve(n);
      let x = magnitude;
      for (let i = n - 1; i >= 0; i--) {
        this.bytes[at + i] = Number(x & 255n);
        x >>= 8n;
      }
    }
  }

  writeFloat(v: number, _bits: 32 | 64): void {
    if (Number.isSafeInteger(v) && !Object.is(v, -0)) {
      this.header(v < 0 ? 1 : 0, v < 0 ? -1 - v : v);
      return;
    }
    // Prefer the shortest width that preserves the value, including -0.
    if (Math.fround(v) !== v && !Number.isNaN(v)) {
      const at = this.reserve(9);
      this.bytes[at] = 0xfb;
      this.view.setFloat64(at + 1, v);
      return;
    }
    const at = this.reserve(5);
    this.view.setFloat16(at + 1, v);
    if (Object.is(this.view.getFloat16(at + 1), v)) {
      this.bytes[at] = 0xf9;
      this.pos -= 2;
    } else {
      this.bytes[at] = 0xfa;
      this.view.setFloat32(at + 1, v);
    }
  }

  private blob(major: number, data: Uint8Array): void {
    this.header(major, data.length);
    const at = this.reserve(data.length);
    this.bytes.set(data, at);
  }

  writeBytes(v: Uint8Array): void { this.blob(2, v); }
  writeString(v: string): void { this.blob(3, this.encoder.encode(v)); }
  writeKey(key: string): void { this.writeString(key); }

  private begin(major: number, size: number): void {
    this.indefinite.push(size < 0);
    if (size < 0) this.byte((major << 5) + 31);
    else this.header(major, size);
  }

  private end(): void {
    if (this.indefinite.pop()) this.byte(0xff);
  }

  beginArray(size: number): void { this.begin(4, size); }
  beginMap(size: number): void { this.begin(5, size); }
  endArray(): void { this.end(); }
  endMap(): void { this.end(); }

  finish(): Uint8Array {
    if (this.indefinite.length) failSerde("$", "closed CBOR container", this.pos);
    return this.bytes.subarray(0, this.pos);
  }
}

export function cborReader(input: Uint8Array): CborByteReader { return new CborByteReader(input); }
export function cborWriter(): CborByteWriter { return new CborByteWriter(); }
