// PERF: the inline ToInt32 fast path (|x| < 2^63 → fptosi + truncate; NaN, ±Infinity and larger numbers go
// out of line), typed-array element reads / writes lowered to direct loads and stores behind one window check, module-level
// literal constants read as constants (TDZ checks kept), and the inline stack-limit check.
const EDGES = [0, -0, 1, -1, 1.5, -1.5, 0.9999, -0.9999, 2147483647, 2147483648, -2147483648, -2147483649, 4294967295, 4294967296,
  4294967297, -4294967297, 9007199254740991, -9007199254740991, 1e20, -1e20, 9223372036854775807, -9223372036854775808,
  18446744073709551616, 1.8e19, 1e300, -1e300, 5e-324, NaN, Infinity, -Infinity];

let line = "";
for (const x of EDGES) line += `${x | 0},${x >>> 0},${x >> 1},${x << 3},${~x},${x ^ 0x5a5a5a5a},${x & 0xffff},${Math.imul(x, 3)} `;
console.log(line);

// chains that stay in 32 bits
function rotr(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}
let h = 0x811c9dc5;
for (let i = 0; i < 1000; i++) h = (rotr(h ^ i, 7) + Math.imul(h, 16777619)) >>> 0;
console.log("hash", h, h | 0, -h >>> 0);
console.log(Math.imul(2 ** 32 + 3, -1.9), Math.imul(-2147483648, -1), Math.imul(NaN, Infinity));

// typed arrays: kinds, edge indices, stores per kind, views with an offset
const KEYS = [0, -0, 1, 3, -1, 1.5, NaN, 4, 2147483647, 2147483648, 4294967296, -Infinity, Infinity];
const VALUES = [0, -1, 255.5, 254.5, 65535.7, -32769, 2147483648, 4294967295, 1e20, 1 / 3, NaN, Infinity, -Infinity, -0];
function show(x: number | undefined): string {
  return x === undefined ? "u" : Object.is(x, -0) ? "-0" : String(x);
}
const buf = new ArrayBuffer(48);
const u8 = new Uint8Array(buf);
for (let i = 0; i < u8.length; i++) u8[i] = i * 37 + 11;
type TA = Uint8Array | Int8Array | Uint8ClampedArray | Int16Array | Uint16Array | Int32Array | Uint32Array | Float32Array | Float64Array;
function reads(name: string, v: TA): void {
  let s = "";
  for (const k of KEYS) s += show(v[k]) + " ";
  console.log("read", name, s);
}
function readU32(v: Uint32Array): string {
  let s = "";
  for (const k of KEYS) s += show(v[k]) + " ";
  return s;
}
reads("u8", new Uint8Array(buf, 3, 4));
reads("i8", new Int8Array(buf, 3, 4));
reads("u8c", new Uint8ClampedArray(buf, 3, 4));
reads("i16", new Int16Array(buf, 2, 4));
reads("u16", new Uint16Array(buf, 2, 4));
reads("i32", new Int32Array(buf, 4, 4));
reads("u32", new Uint32Array(buf, 4, 4));
reads("f32", new Float32Array(buf, 4, 4));
reads("f64", new Float64Array(buf, 8, 4));
console.log("u32 static", readU32(new Uint32Array(buf, 4, 4)));
function stores(a: TA): string {
  let s = "";
  for (const x of VALUES) {
    a[1] = x;
    s += show(a[1]) + " ";
  }
  for (const k of KEYS) a[k] = 9;
  return s + "| " + Array.from(a).join(",");
}
function storesI16(a: Int16Array): string {
  let s = "";
  for (const x of VALUES) {
    a[1] = x;
    s += show(a[1]) + " ";
  }
  for (const k of KEYS) a[k] = 9;
  return s + "| " + Array.from(a).join(",");
}
console.log("i16 static", storesI16(new Int16Array(3)));
console.log("u8 ", stores(new Uint8Array(3)));
console.log("i8 ", stores(new Int8Array(3)));
console.log("u8c", stores(new Uint8ClampedArray(3)));
console.log("i16", stores(new Int16Array(3)));
console.log("u16", stores(new Uint16Array(3)));
console.log("i32", stores(new Int32Array(3)));
console.log("u32", stores(new Uint32Array(3)));
console.log("f32", stores(new Float32Array(3)));
console.log("f64", stores(new Float64Array(3)));

// statically typed hot loops (the direct element path)
const w = new Uint32Array(64);
for (let i = 0; i < 64; i++) w[i] = Math.imul(i, 0x9e3779b9) >>> 0;
let acc = 0;
for (let i = 16; i < 64; i++) {
  const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
  w[i] = (w[i - 16]! + s0 + w[i - 7]!) >>> 0;
  acc = (acc + w[i]!) >>> 0;
}
console.log("w", acc, w[63], w[64]);
const f = new Float64Array(8);
for (let i = 0; i < 8; i++) f[i] = i / 4;
let fs = 0;
for (let i = 0; i < 8; i++) fs += f[i]! * f[7 - i]!;
console.log("f", fs, f[8], f[-1]);

// module-level literal constants: folded reads after initialization, TDZ before it
function early(): number { return LATE * 2; }
try {
  console.log(early());
} catch (e) {
  console.log("tdz", e instanceof ReferenceError);
}
const LATE = 21;
const TAG = "t";
const ON = true;
console.log(early(), TAG + LATE, ON && LATE > 20);

// deep (non-tail) recursion still works with the inline stack check
function depth(n: number): number { return n === 0 ? 0 : 1 + depth(n - 1); }
console.log("depth", depth(3000));

// % with an int32 fast path (srem; -0 when the dividend is negative and the remainder 0) and fmod for everything else
const MODS = [7, -7, 0, -0, 6, -6, 7.5, NaN, Infinity, -Infinity, 2147483647, -2147483648, 2147483648, 1e20];
let ml = "";
for (const a of MODS) for (const b of [3, -3, 1, -1, 0, -0, 0.5, Infinity, 2147483647, -2147483648]) ml += show(a % b) + ",";
console.log("mod", ml);
