// TC-A0 mirrors lith-core/dev_cbor. The generic serde cursor accepts indefinite
// items and tags. Here authentication covers exactly one deterministic item.
export const maxDevBody = 16 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function invalid(): never { throw new Error("Invalid deterministic dev CBOR"); }

function text(value: string): Uint8Array {
  if (!value.isWellFormed()) invalid();
  return encoder.encode(value);
}

function compare(a: Uint8Array, b: Uint8Array): number {
  if (a.length !== b.length) return a.length - b.length;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

function width(n: number): number {
  return n < 24 ? n : n < 256 ? 24 : n < 65536 ? 25 : n <= 0xffffffff ? 26 : 27;
}

function floatWidth(n: number, scratch: DataView): number {
  if (!Number.isFinite(n)) invalid();
  scratch.setFloat16(0, n);
  if (scratch.getFloat16(0) === n) return 25;
  return Math.fround(n) === n ? 26 : 27;
}

class Writer {
  bytes = new Uint8Array(256);
  view = new DataView(this.bytes.buffer);
  pos = 0;

  take(n: number): number {
    const at = this.pos;
    this.pos += n;
    if (this.pos > maxDevBody) invalid();
    if (this.pos > this.bytes.length) {
      const next = new Uint8Array(Math.min(maxDevBody, Math.max(this.pos, this.bytes.length * 2)));
      next.set(this.bytes);
      this.bytes = next;
      this.view = new DataView(next.buffer);
    }
    return at;
  }

  head(kind: number, n: number): void {
    const w = width(n);
    const at = this.take(w < 24 ? 1 : 1 + (1 << (w - 24)));
    this.bytes[at] = (kind << 5) | w;
    if (w === 24) this.bytes[at + 1] = n;
    else if (w === 25) this.view.setUint16(at + 1, n);
    else if (w === 26) this.view.setUint32(at + 1, n);
    else if (w === 27) this.view.setBigUint64(at + 1, BigInt(n));
  }

  blob(kind: number, bytes: Uint8Array): void {
    this.head(kind, bytes.length);
    const at = this.take(bytes.length);
    this.bytes.set(bytes, at);
  }

  item(v: unknown, depth: number): void {
    if (v === null) this.head(7, 22);
    else if (typeof v === "boolean") this.head(7, v ? 21 : 20);
    else if (typeof v === "string") this.blob(3, text(v));
    else if (typeof v === "bigint") {
      const n = v < 0n ? -1n - v : v;
      if (n > 0xffffffffffffffffn) invalid();
      if (n <= 0xffffffffn) this.head(v < 0n ? 1 : 0, Number(n));
      else {
        const at = this.take(9);
        this.bytes[at] = v < 0n ? 0x3b : 0x1b;
        this.view.setBigUint64(at + 1, n);
      }
    } else if (typeof v === "number") {
      if (Number.isSafeInteger(v) && !Object.is(v, -0)) this.head(v < 0 ? 1 : 0, v < 0 ? -1 - v : v);
      else {
        const w = floatWidth(v, new DataView(new ArrayBuffer(2)));
        const at = this.take(1 + (1 << (w - 24)));
        this.bytes[at] = 0xe0 | w;
        if (w === 25) this.view.setFloat16(at + 1, v);
        else if (w === 26) this.view.setFloat32(at + 1, v);
        else this.view.setFloat64(at + 1, v);
      }
    } else if (v instanceof Uint8Array) this.blob(2, v);
    else if (Array.isArray(v)) {
      if (depth >= 64 && v.length) invalid();
      this.head(4, v.length);
      for (const item of v) this.item(item, depth + 1);
    } else if (typeof v === "object") {
      const map = v as Record<string, unknown>;
      const keys = Object.keys(map).filter(k => map[k] !== undefined).map(k => ({ k, bytes: text(k) }));
      if (depth >= 64 && keys.length) invalid();
      keys.sort((a, b) => compare(a.bytes, b.bytes));
      this.head(5, keys.length);
      let previous: Uint8Array | undefined;
      for (const key of keys) {
        if (previous && compare(previous, key.bytes) >= 0) invalid();
        previous = key.bytes;
        this.blob(3, key.bytes);
        this.item(map[key.k], depth + 1);
      }
    } else invalid();
  }
}

export function encodeCbor(value: unknown): Uint8Array {
  const writer = new Writer();
  writer.item(value, 0);
  return writer.bytes.subarray(0, writer.pos);
}

class Reader {
  readonly bytes: Uint8Array;
  readonly view: DataView;
  pos = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  take(n: number): number {
    const at = this.pos;
    this.pos += n;
    if (this.pos > this.bytes.length) invalid();
    return at;
  }

  item(depth: number): unknown {
    const h = this.bytes[this.take(1)]!;
    const kind = h >> 5;
    const w = h & 31;
    if (kind === 7) {
      if (w === 20 || w === 21) return w === 21;
      if (w === 22) return null;
      const x = w === 25 ? this.view.getFloat16(this.take(2)) : w === 26 ? this.view.getFloat32(this.take(4))
        : w === 27 ? this.view.getFloat64(this.take(8)) : invalid();
      if (floatWidth(x, new DataView(new ArrayBuffer(2))) !== w) invalid();
      return x;
    }
    if (w === 27) {
      const n = this.view.getBigUint64(this.take(8));
      if (kind > 1 || n <= 0xffffffffn) invalid();
      const x = kind === 0 ? n : -1n - n;
      return Number.isSafeInteger(Number(x)) ? Number(x) : x;
    }
    const n = w < 24 ? w : w === 24 ? this.bytes[this.take(1)]! : w === 25 ? this.view.getUint16(this.take(2))
      : w === 26 ? this.view.getUint32(this.take(4)) : invalid();
    if (width(n) !== w) invalid();
    if (kind === 0) return n;
    if (kind === 1) return -1 - n;
    if (kind === 2 || kind === 3) {
      const at = this.take(n);
      const data = this.bytes.subarray(at, at + n);
      return kind === 2 ? data : decoder.decode(data);
    }
    if (depth >= 64 && n) invalid();
    if (kind === 4) {
      if (n > this.bytes.length - this.pos) invalid();
      const values: unknown[] = [];
      for (let i = 0; i < n; i++) values.push(this.item(depth + 1));
      return values;
    }
    if (kind !== 5 || n * 2 > this.bytes.length - this.pos) invalid();
    let previous: Uint8Array | undefined;
    let map: Record<string, unknown> = {};
    for (let i = 0; i < n; i++) {
      const start = this.pos;
      const key = this.item(depth + 1);
      const encoded = this.bytes.subarray(start, this.pos);
      if (typeof key !== "string" || (previous && compare(previous, encoded) >= 0)) invalid();
      previous = encoded;
      const value = this.item(depth + 1);
      // Define a data property even on hosts with Object.prototype.__proto__.
      if (key === "__proto__") map = { ...map, ["__proto__"]: value };
      else map[key] = value;
    }
    return map;
  }
}

export function decodeCbor(bytes: Uint8Array): unknown {
  if (bytes.length > maxDevBody) invalid();
  const reader = new Reader(bytes);
  const value = reader.item(0);
  if (reader.pos !== bytes.length) invalid();
  return value;
}
