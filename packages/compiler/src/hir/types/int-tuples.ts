import { splitF64 } from "../tree/ops.ts";

export function growI32(src: Int32Array, minCap: number, initialCapacity = 32): Int32Array {
  let cap = src.length === 0 ? initialCapacity : src.length;
  while (cap < minCap) cap <<= 1;
  const next = new Int32Array(cap);
  next.set(src);
  return next;
}

export class IntVec {
  buf: Int32Array;
  len: number;

  constructor(initialCap = 64) {
    this.buf = new Int32Array(initialCap);
    this.len = 0;
  }

  clear(): void {
    this.len = 0;
  }

  get length(): number { return this.len; }

  push(v: number): number {
    if (this.len >= this.buf.length) {
      this.buf = growI32(this.buf, this.len + 1);
    }
    this.buf[this.len] = v | 0;
    return this.len++;
  }

  get(i: number): number {
    if (i < 0 || i >= this.len) this.outOfBounds(i);
    return this.buf[i]!;
  }

  set(i: number, v: number): void {
    if (i < 0 || i >= this.len) this.outOfBounds(i);
    this.buf[i] = v | 0;
  }

  /** Apart from get and set, which stay small enough to inline. */
  private outOfBounds(i: number): never {
    throw new RangeError(`IntVec index ${i} out of bounds ${this.len}`);
  }

  pushF64(val: number): void {
    const bits = splitF64(val);
    this.push(bits.lo);
    this.push(bits.hi);
  }

  toTrimmed(): Int32Array {
    return this.buf.slice(0, this.len);
  }
}

// ---- 2. Interning of integer tuples in hash buckets over one Int32Array (compared exactly: a collision is harmless) ----

function hashIntSlice(words: Int32Array, start: number, len: number): number {
  let h = 0x811c9dc5 | 0;
  for (let i = 0; i < len; i++) {
    h = Math.imul(h ^ words[start + i]!, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h | 0;
}

export class IntTupleInterner {
  private pool: Int32Array;
  private poolLen: number;
  private offsets: Int32Array;
  private hashes: Int32Array;
  private nextInBucket: Int32Array;
  private buckets: Int32Array;
  private tupleCount: number;

  constructor(expectedCount = 64) {
    let bucketCap = 16;
    while (bucketCap < expectedCount * 2) bucketCap <<= 1;
    const itemCap = Math.max(16, expectedCount + 1);
    this.pool = new Int32Array(itemCap * 4);
    this.poolLen = 1;
    this.offsets = new Int32Array(itemCap);
    this.hashes = new Int32Array(itemCap);
    this.nextInBucket = new Int32Array(itemCap);
    this.buckets = new Int32Array(bucketCap);
    this.tupleCount = 0;
  }

  get size(): number {
    return this.tupleCount;
  }

  reset(): void {
    this.poolLen = 1;
    this.tupleCount = 0;
    this.buckets.fill(0);
  }

  find(words: Int32Array, start: number, len: number): number {
    if (this.tupleCount === 0) return 0;
    const h = hashIntSlice(words, start, len);
    const mask = this.buckets.length - 1;
    let id = this.buckets[h & mask]!;
    while (id !== 0) {
      if (this.hashes[id] === h) {
        const off = this.offsets[id]!;
        if (this.pool[off] === len) {
          let eq = true;
          for (let k = 0; k < len; k++) {
            if (this.pool[off + 1 + k] !== words[start + k]) {
              eq = false;
              break;
            }
          }
          if (eq) return id;
        }
      }
      id = this.nextInBucket[id]!;
    }
    return 0;
  }

  intern(words: Int32Array, start: number, len: number): number {
    const h = hashIntSlice(words, start, len);
    const mask = this.buckets.length - 1;
    let id = this.buckets[h & mask]!;
    while (id !== 0) {
      if (this.hashes[id] === h) {
        const off = this.offsets[id]!;
        if (this.pool[off] === len) {
          let eq = true;
          for (let k = 0; k < len; k++) {
            if (this.pool[off + 1 + k] !== words[start + k]) {
              eq = false;
              break;
            }
          }
          if (eq) return id;
        }
      }
      id = this.nextInBucket[id]!;
    }

    const newId = ++this.tupleCount;
    if (newId >= this.offsets.length) {
      this.offsets = growI32(this.offsets, newId + 1);
      this.hashes = growI32(this.hashes, newId + 1);
      this.nextInBucket = growI32(this.nextInBucket, newId + 1);
    }
    const neededPool = this.poolLen + 1 + len;
    if (neededPool > this.pool.length) {
      this.pool = growI32(this.pool, neededPool);
    }

    const recOff = this.poolLen;
    this.pool[recOff] = len;
    for (let k = 0; k < len; k++) {
      this.pool[recOff + 1 + k] = words[start + k]!;
    }
    this.poolLen = neededPool;

    this.offsets[newId] = recOff;
    this.hashes[newId] = h;

    if (this.tupleCount * 4 > this.buckets.length * 3) {
      this.rehash(this.buckets.length << 1);
      return newId;
    }

    const bIdx = h & mask;
    this.nextInBucket[newId] = this.buckets[bIdx]!;
    this.buckets[bIdx] = newId;
    return newId;
  }

  private rehash(newBucketCap: number): void {
    const nextBuckets = new Int32Array(newBucketCap);
    const mask = newBucketCap - 1;
    for (let id = 1; id <= this.tupleCount; id++) {
      const bIdx = this.hashes[id]! & mask;
      this.nextInBucket[id] = nextBuckets[bIdx]!;
      nextBuckets[bIdx] = id;
    }
    this.buckets = nextBuckets;
  }
}

export class LocalStringTable {
  private readonly map = new Map<string, number>([["", 0]]);
  private nextId = 1;

  intern(s: string): number {
    const hit = this.map.get(s);
    if (hit !== undefined) return hit;
    const id = this.nextId++;
    this.map.set(s, id);
    return id;
  }
}

// Zero seeds, length in words.
const P1 = 0x9e3779b1 | 0;
const P2 = 0x85ebca77 | 0;
const P3 = 0xc2b2ae3d | 0;
const P4 = 0x27d4eb2f | 0;
const P5 = 0x165667b1 | 0;

export interface CanonHash64 {
  readonly hi: number;
  readonly lo: number;
}

export class CanonHasher {
  private lo = 0;
  private hi = 0;
  private length = 0;

  word(w: number): void {
    const x = (this.lo + Math.imul(w, P3)) | 0;
    const y = this.hi ^ Math.imul(w, P2);
    this.lo = Math.imul((x << 17) | (x >>> 15), P4);
    this.hi = Math.imul((y << 13) | (y >>> 19), P1);
    this.length++;
  }

  text(s: string): void {
    this.word(s.length);
    for (let i = 0; i < s.length; i++) this.word(s.charCodeAt(i));
  }

  row(words: Int32Array): void {
    this.word(words.length);
    for (const w of words) this.word(w);
  }

  // Non-destructive so every root can share the entire component prefix.
  finish(root: number): CanonHash64 {
    const lo = this.lo;
    const hi = this.hi;
    this.word(root);
    let a = this.lo ^ this.hi ^ this.length;
    let b = (this.hi + Math.imul(this.lo, P5) + this.length) | 0;
    this.lo = lo;
    this.hi = hi;
    this.length--;
    a = Math.imul(a ^ (a >>> 15), P2);
    a = Math.imul(a ^ (a >>> 13), P3);
    b = Math.imul(b ^ (b >>> 16), P4);
    b = Math.imul(b ^ (b >>> 13), P2);
    return { hi: (a ^ (a >>> 16)) >>> 0, lo: (b ^ (b >>> 16)) >>> 0 };
  }
}

export function sortAndDedupIntVec(vec: IntVec, start = 0): void {
  const n = vec.len;
  if (n <= start + 1) return;
  const b = vec.buf;
  // Insertion sort: unions and intersections usually have 2 to 16 members, and this allocates nothing
  for (let i = start + 1; i < n; i++) {
    const key = b[i]!;
    let j = i - 1;
    while (j >= start && b[j]! > key) {
      b[j + 1] = b[j]!;
      j--;
    }
    b[j + 1] = key;
  }
  let write = start + 1;
  for (let read = start + 1; read < n; read++) {
    const cur = b[read]!;
    if (cur !== b[write - 1]) {
      b[write++] = cur;
    }
  }
  vec.len = write;
}
