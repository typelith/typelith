// The few D-Bus wire helpers the Transport reads and writes itself over @typelith/bindgen-runtime/bincode-le:
// a cursor over a request, the reply envelope, and `skip` / `skipValue`, which step over the Bincode-LE of a D-Bus
// signature (crates/lith-dbus src/bincode.rs mapping) so an execBatch program can be cut into its operations.
// Pure: no native import, so node tests run it as is.
import {
  Reader, Writer,
  readBool, readF64, readI32, readI64, readU8, readU32, readU64,
  writeBool, writeBytes, writeF64, writeI32, writeI64, writeStr, writeU8, writeU32, writeU64,
} from "@typelith/bindgen-runtime/bincode-le";

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }); // a leading U+FEFF is part of the string

export class Cursor {
  private readonly r: Reader;
  constructor(bytes: Uint8Array, at = 0) {
    this.r = new Reader(bytes);
    this.r.at = at;
  }
  get bytes(): Uint8Array { return this.r.bytes; }
  get at(): number { return this.r.at; }
  set at(value: number) { this.r.at = value; }
  private need(n: number): number {
    if (n < 0) throw new RangeError("dbus transport: a request ends early");
    return this.r.need(n);
  }
  u8(): number { return readU8(this.r); }
  u32(): number { return readU32(this.r); }
  u64(): bigint { return readU64(this.r); }
  i32(): number { return readI32(this.r); }
  i64(): bigint { return readI64(this.r); }
  f64(): number { return readF64(this.r); }
  bool(): boolean { return readBool(this.r); }
  /** A u64-counted byte string (`ay`). */
  blob(): Uint8Array {
    const n = this.count(1);
    const at = this.need(n);
    return this.bytes.subarray(at, at + n);
  }
  /** A u64 count that must fit the rest of the input at `min` bytes per item. */
  count(min: number): number {
    const n = this.u64();
    if (n > BigInt(this.bytes.length - this.at) / BigInt(min > 0 ? min : 1)) throw new RangeError("dbus transport: a count exceeds the request");
    return Number(n);
  }
  str(): string {
    const n = this.count(1);
    const at = this.need(n);
    return utf8.decode(this.bytes.subarray(at, at + n));
  }
  skip(n: number): void { this.need(n); }
  rest(): Uint8Array { return this.bytes.subarray(this.need(this.bytes.length - this.at)); }
  end(): void { this.r.end(); }
}

export class Out {
  private readonly w = new Writer();
  bytes(b: Uint8Array): void {
    const at = this.w.take(b.length);
    this.w.bytes.set(b, at);
  }
  u8(v: number): void { writeU8(this.w, v); }
  u32(v: number): void { writeU32(this.w, v); }
  u64(v: bigint): void { writeU64(this.w, v); }
  i32(v: number): void { writeI32(this.w, v); }
  i64(v: bigint): void { writeI64(this.w, v); }
  f64(v: number): void { writeF64(this.w, v); }
  bool(v: boolean): void { writeBool(this.w, v); }
  blob(v: Uint8Array): void { writeBytes(this.w, v); }
  str(s: string): void { writeStr(this.w, s); }
  finish(): Uint8Array { return this.w.finish(); }
}

/** A reply envelope with a handle result (u8 0, handle tag 0, u64). */
export function handleReply(handle: bigint): Uint8Array {
  const o = new Out();
  o.u8(0);
  o.u8(0);
  o.u64(handle);
  return o.finish();
}

/** An error reply envelope (u8 1 + code + message). */
export function errorReply(code: string, message: string): Uint8Array {
  const o = new Out();
  o.u8(1);
  o.str(code);
  o.str(message);
  return o.finish();
}

/** The index just past the single complete type starting at `i` of `sig`. */
export function typeEnd(sig: string, i: number): number {
  const c = sig[i];
  if (c === undefined) throw new RangeError(`dbus transport: signature "${sig}" ends early`);
  if (c === "a") {
    if (sig[i + 1] === "{") {
      const v = typeEnd(sig, i + 2);
      const end = typeEnd(sig, v);
      if (sig[end] !== "}") throw new RangeError(`dbus transport: bad dict entry in "${sig}"`);
      return end + 1;
    }
    return typeEnd(sig, i + 1);
  }
  if (c === "(") {
    let j = i + 1;
    while (sig[j] !== ")") j = typeEnd(sig, j);
    return j + 1;
  }
  if ("ybnqiuxtdsogvh".includes(c)) return i + 1;
  throw new RangeError(`dbus transport: "${c}" in "${sig}" has no Bincode form`);
}

const FIXED: Readonly<Record<string, number>> = { y: 1, b: 1, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, h: 4 };

/** Steps over the Bincode-LE of the type at `i` of `sig`; returns the index past it in `sig`. */
function skipType(sig: string, i: number, r: Cursor, depth: number, fds?: number[]): number {
  if (depth > 64) throw new RangeError("dbus transport: nesting deeper than 64");
  const c = sig[i]!;
  if (c === "h" && fds !== undefined) {
    fds.push(r.u32());
    return i + 1;
  }
  const fixed = FIXED[c];
  if (fixed !== undefined) {
    r.skip(fixed);
    return i + 1;
  }
  if (c === "s" || c === "o" || c === "g") {
    r.skip(r.count(1));
    return i + 1;
  }
  if (c === "v") {
    skipValue(r, depth + 1, fds);
    return i + 1;
  }
  if (c === "(") {
    let j = i + 1;
    while (sig[j] !== ")") j = skipType(sig, j, r, depth + 1, fds);
    return j + 1;
  }
  // "a"
  const end = typeEnd(sig, i);
  if (sig[i + 1] === "{") {
    const n = r.count(2);
    for (let k = 0; k < n; k++) skipType(sig, skipType(sig, i + 2, r, depth + 1, fds), r, depth + 1, fds);
  } else if (sig[i + 1] === "y") {
    r.skip(r.count(1));
  } else {
    const n = r.count(1);
    for (let k = 0; k < n; k++) skipType(sig, i + 1, r, depth + 1, fds);
  }
  return end;
}

const VALUE_FIXED = [1, 1, 2, 2, 4, 4, 8, 8, 8];

/** Steps over one `DBusValue` (crates/lith-dbus VARIANT_CASES order). */
export function skipValue(r: Cursor, depth = 0, fds?: number[]): void {
  if (depth > 64) throw new RangeError("dbus transport: nesting deeper than 64");
  const tag = r.u32();
  const fixed = VALUE_FIXED[tag];
  if (fixed !== undefined) {
    r.skip(fixed);
    return;
  }
  switch (tag) {
    case 17:
      if (fds !== undefined) fds.push(r.u32());
      else r.skip(4);
      return; // fd handle
    case 9: case 10: case 11: case 12:
      r.skip(r.count(1));
      return;
    case 13: {
      r.skip(r.count(1));
      const n = r.count(4);
      for (let k = 0; k < n; k++) skipValue(r, depth + 1, fds);
      return;
    }
    case 14: {
      r.skip(r.count(1));
      r.skip(r.count(1));
      const n = r.count(8);
      for (let k = 0; k < n; k++) {
        skipValue(r, depth + 1, fds);
        skipValue(r, depth + 1, fds);
      }
      return;
    }
    case 15: {
      const n = r.count(4);
      for (let k = 0; k < n; k++) skipValue(r, depth + 1, fds);
      return;
    }
    case 16: {
      const opt = r.u8();
      if (opt === 1) skipValue(r, depth + 1, fds);
      else if (opt !== 0) throw new RangeError("dbus transport: invalid option tag " + opt);
      return;
    }
  }
  throw new RangeError("dbus transport: invalid DBusValue tag " + tag);
}

/** Steps over the Bincode-LE of every type of `signature` (a method's in-arguments). */
export function skip(signature: string, r: Cursor): void {
  let i = 0;
  while (i < signature.length) i = skipType(signature, i, r, 0);
}

/** Collects every `h` file descriptor handle encoded in `bytes` for `signature`. */
export function collectFds(signature: string, bytes: Uint8Array): number[] {
  if (!signature.includes("h") && !signature.includes("v")) return [];
  const fds: number[] = [];
  const r = new Cursor(bytes);
  let i = 0;
  while (i < signature.length) i = skipType(signature, i, r, 0, fds);
  return fds;
}
