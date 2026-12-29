// SPDX-License-Identifier: MIT
// Bincode-LE: the one encoding of `lith bindgen`'s nested values, byte for byte Rust `bincode` 1.x's default
// (`bincode::serialize`: little-endian, fixed-width integers). bool / Option tag = u8 (0 | 1); integers and floats fixed
// width LE (64-bit ones as bigint); str / bytes / seq / map = u64 count + items; enum = u32 variant index + fields; a
// struct / tuple is its fields in order (no header). Large byte buffers can travel beside the stream: `writeAttach` writes
// a u32 index into `Writer.attachments` (the (ptr, len) table a thunk passes next to the buffer). Readers refuse a count
// whose minimum wire size exceeds what is left (no allocation from a corrupt count), nesting deeper than 64, bad tags and
// invalid UTF-8. This file is shipped verbatim next to generated `.gen.ts` modules (driver bindgen command).
export type Write<T> = (w: Writer, v: T) => void;
export type Read<T> = (r: Reader) => T;
export const MAX_DEPTH = 64;
const utf8 = new TextEncoder();
const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }); // a leading U+FEFF is part of the string

export interface Mark { readonly length: number; readonly depth: number; readonly attachments: number; readonly late: number }
export class Writer {
  bytes = new Uint8Array(256);
  view = new DataView(this.bytes.buffer);
  length = 0;
  depth = 0;
  readonly attachments: Uint8Array[] = [];
  /** Room for `n` more bytes; the offset to write them at (read `view` / `bytes` after this call: it may grow them). */
  take(n: number): number {
    if (this.length + n > this.bytes.length) {
      const grown = new Uint8Array(Math.max(this.bytes.length * 2, this.length + n));
      grown.set(this.bytes.subarray(0, this.length));
      this.bytes = grown;
      this.view = new DataView(grown.buffer);
    }
    const at = this.length;
    this.length += n;
    return at;
  }
  /** 64-bit values made only once everything is written (`writeLate`). */
  readonly late: Array<{ readonly at: number; readonly make: () => bigint }> = [];
  /** Where the writer stands: `rewind` takes back everything written after it. */
  mark(): Mark { return { length: this.length, depth: this.depth, attachments: this.attachments.length, late: this.late.length }; }
  rewind(to: Mark): void {
    this.length = to.length;
    this.depth = to.depth;
    this.attachments.length = to.attachments;
    this.late.length = to.late;
  }
  finish(): Uint8Array {
    for (const { at, make } of this.late.splice(0)) this.view.setBigUint64(at, make(), true);
    return this.bytes.slice(0, this.length);
  }
}

export class Reader {
  readonly bytes: Uint8Array;
  readonly attachments: readonly Uint8Array[];
  readonly view: DataView;
  at = 0;
  depth = 0;
  constructor(bytes: Uint8Array, attachments: readonly Uint8Array[] = []) {
    this.bytes = bytes;
    this.attachments = attachments;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  /** `n` more bytes are there; the offset to read them at. */
  need(n: number): number {
    if (n > this.bytes.length - this.at) throw new RangeError("bincode: unexpected end of input");
    const at = this.at;
    this.at += n;
    return at;
  }
  /** The input is used up (a thunk's reply has no trailing bytes). */
  end(): void { if (this.at !== this.bytes.length) throw new RangeError("bincode: trailing bytes"); }
}

/** A `DataView` store wraps and truncates: an integer outside its type is refused instead. */
function int(v: number, min: number, max: number): number {
  if (!Number.isInteger(v) || v < min || v > max) throw new RangeError("bincode: " + v + " is not an integer in " + min + " .. " + max);
  return v;
}
function big(v: bigint, fits: bigint): bigint {
  if (v !== fits) throw new RangeError("bincode: " + v + " does not fit in 64 bits");
  return v;
}
export const writeU8: Write<number> = (w, v) => { const at = w.take(1); w.view.setUint8(at, int(v, 0, 0xff)); };
export const writeU16: Write<number> = (w, v) => { const at = w.take(2); w.view.setUint16(at, int(v, 0, 0xffff), true); };
export const writeU32: Write<number> = (w, v) => { const at = w.take(4); w.view.setUint32(at, int(v, 0, 0xffffffff), true); };
export const writeU64: Write<bigint> = (w, v) => { const at = w.take(8); w.view.setBigUint64(at, big(v, BigInt.asUintN(64, v)), true); };
/** A u64 made by `finish`: a callback is registered only when no later argument can fail (else nothing would ever drop it). */
export const writeLate: Write<() => bigint> = (w, make) => { w.late.push({ at: w.take(8), make }); };
export const writeI8: Write<number> = (w, v) => { const at = w.take(1); w.view.setInt8(at, int(v, -0x80, 0x7f)); };
export const writeI16: Write<number> = (w, v) => { const at = w.take(2); w.view.setInt16(at, int(v, -0x8000, 0x7fff), true); };
export const writeI32: Write<number> = (w, v) => { const at = w.take(4); w.view.setInt32(at, int(v, -0x80000000, 0x7fffffff), true); };
export const writeI64: Write<bigint> = (w, v) => { const at = w.take(8); w.view.setBigInt64(at, big(v, BigInt.asIntN(64, v)), true); };
export const writeF32: Write<number> = (w, v) => { const at = w.take(4); w.view.setFloat32(at, v, true); };
export const writeF64: Write<number> = (w, v) => { const at = w.take(8); w.view.setFloat64(at, v, true); };
export const writeBool: Write<boolean> = (w, v) => writeU8(w, v ? 1 : 0);
export const writeTag: Write<number> = writeU32;
/** Bytes inline (Rust Vec<u8> / &[u8]): one copy, no per-element calls. */
export const writeBytes: Write<Uint8Array> = (w, v) => { writeU64(w, BigInt(v.length)); const at = w.take(v.length); w.bytes.set(v, at); };
export const writeStr: Write<string> = (w, v) => writeBytes(w, v.isWellFormed() ? utf8.encode(v) : wtf8(v));
/** An unpaired surrogate takes the three bytes its code would (WTF-8), where TextEncoder would write U+FFFD: a UTF-16 platform
 *  (Java, WinRT) gets the string as it is, and a UTF-8 one refuses the bytes. */
function wtf8(v: string): Uint8Array {
  const out: number[] = [];
  for (const c of v) {
    const u = c.charCodeAt(0);
    if (c.length === 1 && u >= 0xd800 && u <= 0xdfff) out.push(0xed, 0x80 | ((u >> 6) & 0x3f), 0x80 | (u & 0x3f));
    else for (const b of utf8.encode(c)) out.push(b);
  }
  return new Uint8Array(out);
}
function unWtf8(b: Uint8Array): string {
  let out = "", from = 0;
  for (let i = 0; i + 2 < b.length; i++) {
    if (b[i] !== 0xed || (b[i + 1]! & 0xe0) !== 0xa0 || (b[i + 2]! & 0xc0) !== 0x80) continue;
    out += strict.decode(b.subarray(from, i)) + String.fromCharCode(0xd800 | ((b[i + 1]! & 0x1f) << 6) | (b[i + 2]! & 0x3f));
    from = i + 3;
    i += 2;
  }
  return out + strict.decode(b.subarray(from)); // anything else that is not UTF-8 throws here
}
/** Bytes beside the stream: the u32 index of the attachment (zero-copy: the thunk gets the buffer's pointer). */
export const writeAttach: Write<Uint8Array> = (w, v) => { writeU32(w, w.attachments.length); w.attachments.push(v); };

function nest<T>(s: { depth: number }, f: () => T): T {
  if (++s.depth > MAX_DEPTH) throw new RangeError("bincode: nesting deeper than " + MAX_DEPTH);
  const v = f();
  s.depth--;
  return v;
}
export function writeOpt<T>(w: Writer, v: T | undefined, f: Write<T>): void {
  if (v === undefined) writeU8(w, 0);
  else { writeU8(w, 1); nest(w, () => f(w, v)); }
}
export function writeArr<T>(w: Writer, v: readonly T[], f: Write<T>): void {
  writeU64(w, BigInt(v.length));
  nest(w, () => { for (const x of v) f(w, x); });
}
export function writeMap<K, V>(w: Writer, v: ReadonlyMap<K, V>, fk: Write<K>, fv: Write<V>): void {
  writeU64(w, BigInt(v.size));
  nest(w, () => { for (const [k, x] of v) { fk(w, k); fv(w, x); } });
}

export const readU8: Read<number> = (r) => r.view.getUint8(r.need(1));
export const readU16: Read<number> = (r) => r.view.getUint16(r.need(2), true);
export const readU32: Read<number> = (r) => r.view.getUint32(r.need(4), true);
export const readU64: Read<bigint> = (r) => r.view.getBigUint64(r.need(8), true);
export const readI8: Read<number> = (r) => r.view.getInt8(r.need(1));
export const readI16: Read<number> = (r) => r.view.getInt16(r.need(2), true);
export const readI32: Read<number> = (r) => r.view.getInt32(r.need(4), true);
export const readI64: Read<bigint> = (r) => r.view.getBigInt64(r.need(8), true);
export const readF32: Read<number> = (r) => r.view.getFloat32(r.need(4), true);
export const readF64: Read<number> = (r) => r.view.getFloat64(r.need(8), true);
export const readTag: Read<number> = readU32;
function flag(r: Reader, what: string): boolean {
  const b = readU8(r);
  if (b > 1) throw new RangeError("bincode: invalid " + what + " tag " + b);
  return b === 1;
}
export const readBool: Read<boolean> = (r) => flag(r, "bool");
/** A count of items at least `min` (>= 1) wire bytes each that fit in what is left (checked before anything is allocated). */
function count(r: Reader, min: number): number {
  const n = readU64(r);
  if (min < 1) throw new RangeError("bincode: zero-size elements have no count bound");
  if (n * BigInt(min) > BigInt(r.bytes.length - r.at)) throw new RangeError("bincode: count " + n + " exceeds the input");
  return Number(n);
}
export const readBytes: Read<Uint8Array> = (r) => { const n = count(r, 1); const at = r.need(n); return r.bytes.slice(at, at + n); };
export const readStr: Read<string> = (r) => {
  const b = readBytes(r);
  try {
    return strict.decode(b);
  } catch {
    return unWtf8(b);
  }
};
export const readAttach: Read<Uint8Array> = (r) => {
  const i = readU32(r);
  const v = r.attachments[i];
  if (v === undefined) throw new RangeError("bincode: no attachment " + i);
  return v;
};
export function readOpt<T>(r: Reader, f: Read<T>): T | undefined {
  return flag(r, "option") ? nest(r, () => f(r)) : undefined;
}
/** `min`: the least wire bytes of one element (bindgen computes it from the element type and rejects zero-size ones). */
export function readArr<T>(r: Reader, min: number, f: Read<T>): T[] {
  const n = count(r, min);
  return nest(r, () => { const out: T[] = []; for (let i = 0; i < n; i++) out.push(f(r)); return out; });
}
export function readMap<K, V>(r: Reader, min: number, fk: Read<K>, fv: Read<V>): Map<K, V> {
  const n = count(r, min);
  return nest(r, () => { const out = new Map<K, V>(); for (let i = 0; i < n; i++) { const k = fk(r); out.set(k, fv(r)); } return out; });
}
