// AUTO-GENERATED from tools/wire/sab-runtime.ts (lith::sab). DO NOT EDIT.
// Regenerate: node tools/gen.mjs --only sab

// Shared TypeScript runtime micro-kernel for `lith::sab` SharedArrayBuffer protocols.
// Pure erasable TypeScript: strict types, zero `any`, validated SegWire headers, pools, slot CAS, and seqlock readers.

export const SAB_SLOT_FREE = 0;
export const SAB_SLOT_WRITING = 1;
export const SAB_SLOT_READY = 2;
export const SAB_SLOT_CONTROL = 64;
export const SAB_MIRROR_DATA = 8;
export const SAB_MIRROR_RETRIES = 8;
export const HANDLE_HIGH_MULT = 16777216;

/** A pool section: `count` byte strings, read in place. */
export class BytePool {
  readonly count: number;
  readonly #ends: Uint32Array;
  readonly #bytes: Uint8Array;
  constructor(buffer: ArrayBufferLike, at: number, count: number, bytes: number) {
    const data = 4 * (count + 1);
    if (data > bytes) throw new RangeError("invalid pool section");
    this.count = count;
    this.#ends = new Uint32Array(buffer, at, count + 1);
    this.#bytes = new Uint8Array(buffer, at + data, bytes - data);
    let last = 0;
    for (let i = 0; i <= count; i++) {
      const end = this.#ends[i]!;
      if (end < last || (i === 0 && end !== 0)) throw new RangeError("invalid pool section");
      last = end;
    }
    if (last !== bytes - data) throw new RangeError("invalid pool section");
  }
  item(i: number): Uint8Array {
    if (!(i >= 0 && i < this.count)) throw new RangeError("pool index out of range");
    return this.#bytes.subarray(this.#ends[i]!, this.#ends[i + 1]!);
  }
}

export interface SabSectionSpec { readonly name: string; readonly stride: number }

export class SabPacket {
  readonly #buffer: ArrayBufferLike;
  readonly #base: number;
  readonly header: Uint32Array;
  readonly at: Uint32Array;
  readonly counts: Uint32Array;
  readonly bytes: Uint32Array;
  constructor(buffer: ArrayBufferLike, base: number, header: Uint32Array, at: Uint32Array, counts: Uint32Array, bytes: Uint32Array) {
    this.#buffer = buffer; this.#base = base; this.header = header; this.at = at; this.counts = counts; this.bytes = bytes;
  }
  headerWord(index: number): number { return this.header[2 + index]!; }
  rowsAt(index: number): number { return this.#base + this.at[index]!; }
  rowsCount(index: number): number { return this.counts[index]!; }
  fixedU8(index: number): Uint8Array { return new Uint8Array(this.#buffer, this.#base + this.at[index]!, this.counts[index]!); }
  fixedU32(index: number): Uint32Array { return new Uint32Array(this.#buffer, this.#base + this.at[index]!, this.counts[index]!); }
  fixedF64(index: number): Float64Array { return new Float64Array(this.#buffer, this.#base + this.at[index]!, this.counts[index]!); }
  fixedI64(index: number): Int32Array { return new Int32Array(this.#buffer, this.#base + this.at[index]!, this.counts[index]! * 2); }
  pool(index: number): BytePool { return new BytePool(this.#buffer, this.#base + this.at[index]!, this.counts[index]!, this.bytes[index]!); }
}

export function openSabPacket(
  buffer: ArrayBufferLike, base: number, name: string, magic: number, version: number, sections: readonly SabSectionSpec[],
): SabPacket {
  const n = sections.length, headerBytes = 32 + 16 * n;
  if (base < 0 || buffer.byteLength - base < headerBytes) throw new RangeError(`invalid ${name} packet`);
  const h = new Uint32Array(buffer, base, headerBytes / 4), total = h[7]!;
  if (h[0] !== magic || h[1] !== version || h[6] !== n || total > buffer.byteLength - base) throw new RangeError(`invalid ${name} packet`);
  const at = new Uint32Array(n), counts = new Uint32Array(n), bytes = new Uint32Array(n);
  let after = headerBytes;
  for (let i = 0; i < n; i++) {
    const spec = sections[i]!, d = 8 + 4 * i, count = h[d + 1]!, start = h[d + 2]!, len = h[d + 3]!;
    if (h[d] !== i + 1 || start % 8 !== 0 || start < after || start + len > total || count * spec.stride > len) {
      throw new RangeError(`invalid ${name} section ${spec.name}`);
    }
    at[i] = start; counts[i] = count; bytes[i] = len; after = start + len;
  }
  return new SabPacket(buffer, base, h, at, counts, bytes);
}

type SabFixedPayload =
  | { readonly kind: "u8"; readonly data: Uint8Array }
  | { readonly kind: "u32"; readonly data: Uint32Array }
  | { readonly kind: "f64"; readonly data: Float64Array }
  | { readonly kind: "i64"; readonly data: Int32Array };

export interface SabSlotPoolInput { readonly ends: readonly number[]; readonly bytes: Uint8Array }
export type SabPacketSection = SabFixedPayload | { readonly kind: "pool"; readonly items: readonly Uint8Array[] };
export type SabSlotSection =
  | SabFixedPayload
  | { readonly kind: "rows"; readonly rowWords: number; readonly words: readonly number[] }
  | { readonly kind: "pool"; readonly name: string; readonly pool: SabSlotPoolInput };
type AnySection = SabFixedPayload
  | { readonly kind: "rows"; readonly rowWords: number; readonly words: readonly number[] }
  | { readonly kind: "poolItems"; readonly items: readonly Uint8Array[] }
  | { readonly kind: "poolSlot"; readonly name: string; readonly pool: SabSlotPoolInput };

function encodePacketInto(
  existing: SharedArrayBuffer | null, base: number, name: string, magic: number, version: number,
  headerWords: readonly number[], sections: readonly AnySection[],
): SharedArrayBuffer {
  const n = sections.length, counts: number[] = [], at: number[] = [], bytes: number[] = [];
  let cursor = 32 + 16 * n;
  for (let i = 0; i < n; i++) {
    const sec = sections[i]!;
    at.push(cursor);
    let len = 0;
    if (sec.kind === "rows") { counts.push(sec.words.length / sec.rowWords); len = sec.words.length * 4; }
    else if (sec.kind === "poolItems") {
      len = 4 * (sec.items.length + 1);
      for (let j = 0; j < sec.items.length; j++) len += sec.items[j]!.length;
      counts.push(sec.items.length);
    } else if (sec.kind === "poolSlot") {
      const c = sec.pool.ends.length - 1;
      counts.push(c); len = 4 * (c + 1) + sec.pool.ends[c]!;
    } else { counts.push(sec.kind === "i64" ? sec.data.length / 2 : sec.data.length); len = sec.data.byteLength; }
    bytes.push(len); cursor = Math.ceil((cursor + len) / 8) * 8;
  }
  if (cursor > 0xffffffff) throw new RangeError(`${name} packet too large`);
  if (existing !== null && base + cursor > existing.byteLength) throw new RangeError(`${name} packet exceeds its slot`);
  const buffer = existing ?? new SharedArrayBuffer(base + cursor);
  const h = new Uint32Array(buffer, base, 8 + 4 * n);
  h[0] = magic; h[1] = version;
  h[2] = headerWords[0] ?? 0; h[3] = headerWords[1] ?? 0; h[4] = headerWords[2] ?? 0; h[5] = headerWords[3] ?? 0;
  h[6] = n; h[7] = cursor;
  for (let i = 0; i < n; i++) {
    const d = 8 + 4 * i, sec = sections[i]!, offset = base + at[i]!;
    h[d] = i + 1; h[d + 1] = counts[i]!; h[d + 2] = at[i]!; h[d + 3] = bytes[i]!;
    if (sec.kind === "u8") new Uint8Array(buffer, offset, sec.data.length).set(sec.data);
    else if (sec.kind === "u32") new Uint32Array(buffer, offset, sec.data.length).set(sec.data);
    else if (sec.kind === "f64") new Float64Array(buffer, offset, sec.data.length).set(sec.data);
    else if (sec.kind === "i64") new Int32Array(buffer, offset, sec.data.length).set(sec.data);
    else if (sec.kind === "rows") new Uint32Array(buffer, offset, sec.words.length).set(sec.words);
    else if (sec.kind === "poolItems") {
      const count = counts[i]!, head = 4 * (count + 1);
      const ends = new Uint32Array(buffer, offset, count + 1), pool = new Uint8Array(buffer, offset + head, bytes[i]! - head);
      let end = 0;
      for (let j = 0; j < count; j++) { const p = sec.items[j]!; pool.set(p, end); end += p.length; ends[j + 1] = end; }
    } else {
      const count = counts[i]!, lastEnd = sec.pool.ends[count]!, head = 4 * (count + 1);
      if (sec.pool.bytes.length < lastEnd) throw new RangeError(`${name}: ${sec.name}.bytes is shorter than its last end`);
      new Uint32Array(buffer, offset, count + 1).set(sec.pool.ends);
      new Uint8Array(buffer, offset + head, bytes[i]! - head).set(sec.pool.bytes.subarray(0, lastEnd));
    }
  }
  return buffer;
}

export function writeSabPacket(
  name: string, magic: number, version: number, control: boolean,
  headerWords: readonly number[], sections: readonly SabPacketSection[],
): SharedArrayBuffer {
  const mapped: AnySection[] = sections.map((s) => (s.kind === "pool" ? { kind: "poolItems", items: s.items } : s));
  const buffer = encodePacketInto(null, control ? SAB_SLOT_CONTROL : 0, name, magic, version, headerWords, mapped);
  if (control) Atomics.store(new Int32Array(buffer, 0, 1), 0, SAB_SLOT_READY);
  return buffer;
}

export function writeSabSlotPacket(
  buffer: SharedArrayBuffer, name: string, magic: number, version: number,
  build: () => { readonly header: readonly number[]; readonly sections: readonly SabSlotSection[] },
): void {
  const control = new Int32Array(buffer, 0, 1);
  if (Atomics.compareExchange(control, 0, SAB_SLOT_FREE, SAB_SLOT_WRITING) !== SAB_SLOT_FREE) throw new Error(`${name} slot busy`);
  try {
    const built = build();
    const mapped: AnySection[] = built.sections.map((s) => (s.kind === "pool" ? { kind: "poolSlot", name: s.name, pool: s.pool } : s));
    encodePacketInto(buffer, SAB_SLOT_CONTROL, name, magic, version, built.header, mapped);
  } catch (error) {
    Atomics.store(control, 0, SAB_SLOT_FREE);
    throw error;
  }
  Atomics.store(control, 0, SAB_SLOT_READY);
}

export class SabSeqlockReader {
  readonly words: Uint32Array;
  readonly #scratch = new Uint32Array(2);
  readonly #f64 = new Float64Array(this.#scratch.buffer);
  readonly #f32 = new Float32Array(this.#scratch.buffer);
  constructor(buffer: SharedArrayBuffer, base: number, wordCount: number, expectedVersion: number, name: string) {
    this.words = new Uint32Array(buffer, base, wordCount);
    if (Atomics.load(this.words, 1) !== expectedVersion) throw new RangeError(`${name} schema version mismatch`);
  }
  loadU32(source: Uint32Array, index: number): number { return Atomics.load(source, index); }
  loadBool(source: Uint32Array, index: number): boolean { return Atomics.load(source, index) !== 0; }
  loadF32(source: Uint32Array, index: number): number { this.#scratch[0] = Atomics.load(source, index); return this.#f32[0]!; }
  loadF64(source: Uint32Array, index: number): number {
    this.#scratch[0] = Atomics.load(source, index); this.#scratch[1] = Atomics.load(source, index + 1); return this.#f64[0]!;
  }
  loadHandle(source: Uint32Array, index: number): number {
    return Atomics.load(source, index) + HANDLE_HIGH_MULT * Atomics.load(source, index + 1);
  }
  stable(version: number): boolean { return Atomics.load(this.words, 0) === version; }
  read(fn: (words: Uint32Array, version: number) => boolean): boolean {
    const w = this.words;
    for (let attempt = 0; attempt < SAB_MIRROR_RETRIES; attempt++) {
      const version = Atomics.load(w, 0);
      if ((version & 1) !== 0) continue;
      if (fn(w, version)) return true;
    }
    return false;
  }
}
