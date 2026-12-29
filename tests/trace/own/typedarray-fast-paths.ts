// TypedArray fast paths: per-kind element reads / writes on the receiver's own window (abi/rtwindow.ts), the length
// getter, and for-of over a statically known kind (compiler-core W0.5 forOfTyped). Index edges (-0, NaN, fractions,
// negatives, huge values), views with an offset, store conversions per kind, and a detached buffer.
const KEYS = [0, -0, 1, 3, -1, 1.5, -0.5, 4, 5, 2147483647, 2147483648, 4294967295, 4294967296, 9007199254740992, NaN, Infinity, -Infinity];

function show(x: number | undefined): string {
  return x === undefined ? "u" : String(x);
}

// Reads through each static kind (getX), the `!` read of a present element (numX), writes of numbers (setX).
function u8(a: Uint8Array): string {
  let s = "";
  for (const k of KEYS) s += show(a[k]) + " ";
  return s;
}
function i8(a: Int8Array): string { let s = ""; for (const k of KEYS) s += show(a[k]) + " "; return s; }
function u8c(a: Uint8ClampedArray): string { let s = ""; for (const k of KEYS) s += show(a[k]) + " "; return s; }
function i16(a: Int16Array): string { let s = ""; for (const k of KEYS) s += show(a[k]) + " "; return s; }
function u16(a: Uint16Array): string { let s = ""; for (const k of KEYS) s += show(a[k]) + " "; return s; }
function i32(a: Int32Array): string { let s = ""; for (const k of KEYS) s += show(a[k]) + " "; return s; }
function u32(a: Uint32Array): string { let s = ""; for (const k of KEYS) s += show(a[k]) + " "; return s; }
function f32(a: Float32Array): string { let s = ""; for (const k of KEYS) s += show(a[k]) + " "; return s; }
function f64(a: Float64Array): string { let s = ""; for (const k of KEYS) s += show(a[k]) + " "; return s; }

const VALUES = [0, 1, -1, 127, 128, 255, 256, 254.5, 255.5, 1.5, 2.5, -3.7, 65535, 65536, 70000, -32769, 2147483648, 4294967295, -4294967297, 1e20, 1 / 3, NaN, Infinity, -Infinity];

function storesU8(): string {
  const a = new Uint8Array(new ArrayBuffer(12), 4, 5);
  let s = "";
  for (const x of VALUES) { a[1] = x; s += a[1]! + " "; }
  for (const k of KEYS) { a[k] = 9; }
  return s + "| " + a.join(",") + " " + a.length;
}
function storesI8(): string { const a = new Int8Array(5); let s = ""; for (const x of VALUES) { a[2] = x; s += a[2]! + " "; } return s; }
function storesU8C(): string { const a = new Uint8ClampedArray(5); let s = ""; for (const x of VALUES) { a[2] = x; s += a[2]! + " "; } return s; }
function storesI16(): string { const a = new Int16Array(5); let s = ""; for (const x of VALUES) { a[2] = x; s += a[2]! + " "; } return s; }
function storesU16(): string { const a = new Uint16Array(5); let s = ""; for (const x of VALUES) { a[2] = x; s += a[2]! + " "; } return s; }
function storesI32(): string { const a = new Int32Array(5); let s = ""; for (const x of VALUES) { a[2] = x; s += a[2]! + " "; } return s; }
function storesU32(): string { const a = new Uint32Array(5); let s = ""; for (const x of VALUES) { a[2] = x; s += a[2]! + " "; } return s; }
function storesF32(): string { const a = new Float32Array(5); let s = ""; for (const x of VALUES) { a[2] = x; s += a[2]! + " "; } return s; }
function storesF64(): string { const a = new Float64Array(5); let s = ""; for (const x of VALUES) { a[2] = x; s += a[2]! + " "; } return s; }

const buf = new ArrayBuffer(64);
const bytes = new Uint8Array(buf);
for (let i = 0; i < bytes.length; i++) bytes[i] = i * 37 + 11;
console.log("u8 ", u8(new Uint8Array(buf, 3, 5)));
console.log("i8 ", i8(new Int8Array(buf, 3, 5)));
console.log("u8c", u8c(new Uint8ClampedArray(buf, 3, 5)));
console.log("i16", i16(new Int16Array(buf, 2, 5)));
console.log("u16", u16(new Uint16Array(buf, 2, 5)));
console.log("i32", i32(new Int32Array(buf, 4, 5)));
console.log("u32", u32(new Uint32Array(buf, 4, 5)));
console.log("f32", f32(new Float32Array(buf, 4, 5)));
console.log("f64", f64(new Float64Array(buf, 8, 5)));
console.log("set u8 ", storesU8());
console.log("set i8 ", storesI8());
console.log("set u8c", storesU8C());
console.log("set i16", storesI16());
console.log("set u16", storesU16());
console.log("set i32", storesI32());
console.log("set u32", storesU32());
console.log("set f32", storesF32());
console.log("set f64", storesF64());

// Assignment results are the assigned value, whatever is stored (or nothing for an invalid index).
const r = new Uint8Array(2);
const r1 = (r[0] = 300);
const r2 = (r[5] = 7);
console.log("assign", r1, r2, r.join(","));

// for-of: every element in order, the body's writes visible to later steps, break / continue, a subarray window.
function sumF64(a: Float64Array): number { let s = 0; for (const x of a) s += x; return s; }
function walkU8(a: Uint8Array): string {
  let s = "";
  for (const x of a) {
    if (x === 3) continue;
    if (x === 9) break;
    s += x + ",";
    if (x === 1) a[4] = 42;
  }
  return s;
}
function nested(a: Int16Array, b: Uint32Array): number {
  let n = 0;
  for (const x of a) for (const y of b) n += x * y;
  return n;
}
let assigned = 0;
function outerTarget(a: Int32Array): number {
  for (assigned of a) if (assigned < 0) break;
  return assigned;
}
const fa = new Float64Array([1.5, 2.25, -4, 1e10]);
console.log("for-of f64", sumF64(fa), sumF64(fa.subarray(1, 3)), sumF64(new Float64Array(0)));
console.log("for-of u8", walkU8(new Uint8Array([0, 1, 2, 3, 4, 5, 9, 7])), walkU8(new Uint8Array([5, 6, 7]).subarray(1)));
console.log("for-of nested", nested(new Int16Array([1, -2, 3]), new Uint32Array([10, 4294967295])));
console.log("for-of outer", outerTarget(new Int32Array([4, 5, -6, 7])), assigned);
const kinds = [new Uint8ClampedArray([1, 300]), new Int8Array([200, -1])];
for (const k of kinds) { let t = ""; for (const x of k) t += x + ";"; console.log("for-of union", t); }
let closures: (() => number)[] = [];
for (const x of new Float32Array([0.5, 1.5])) closures.push(() => x * 2);
console.log("for-of closures", closures.map(f => f()).join(","));

// A detached buffer: length 0, reads undefined, writes ignored; iterating it (values() / each next()) is a TypeError,
// also when the buffer is detached between two steps of a for-of.
function detach(buffer: ArrayBuffer): void {
  const rs = new ReadableStream({ start(c) { c.close(); }, type: "bytes" });
  rs.getReader({ mode: "byob" }).read(new Uint8Array(buffer));
}
function iterate(v: Uint16Array): string {
  let steps = "";
  try {
    for (const x of v) steps += x + ",";
    return steps + " done";
  } catch (e) {
    return steps + " " + (e instanceof TypeError ? "TypeError" : "other");
  }
}
const db = new ArrayBuffer(16);
const dv = new Uint16Array(db, 2, 4);
const df = new Float64Array(db, 8, 1);
dv[1] = 77;
console.log("before", dv.length, dv[1], df.length, iterate(dv));
let seen = "";
try {
  for (const x of dv) {
    seen += x + ",";
    if (seen.length > 3) detach(db);
  }
} catch (e) {
  seen += e instanceof TypeError ? " TypeError" : " other";
}
console.log("detached during for-of", seen);
dv[1] = 5;
df[0] = 1;
console.log("after", dv.length, show(dv[0]), show(dv[1]), df.length, show(df[0]), db.byteLength, iterate(dv));
let spread = "";
try { spread = String([...dv].length); } catch (e) { spread = e instanceof TypeError ? "TypeError" : "other"; }
console.log("spread", spread);
