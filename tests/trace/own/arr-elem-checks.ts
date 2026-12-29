// array.get / array.set bounds, negative indices, empty arrays, null elements.
// Various element widths: number[] (f64), Uint8Array (i8), Int16Array (i16), Int32Array (i32), Float64Array (f64),
// string[] / (T | null)[] (references).
function readNum(a: number[], i: number): string {
  const v = a[i];
  return v === undefined ? "u" : String(v);
}
function readBytes(a: Uint8Array, i: number): string {
  const v = a[i];
  return v === undefined ? "u" : String(v);
}
function readStr(a: string[], i: number): string {
  const v = a[i];
  return v === undefined ? "u" : v;
}
function readNullable(a: (string | null)[], i: number): string {
  const v = a[i];
  if (v === undefined) return "u";
  return v === null ? "null" : v;
}

const nums = [10, 20, 30];
const empty: number[] = [];
const out: string[] = [];
for (const i of [-2, -1, 0, 1, 2, 3, 4, 100, 65536, 2147483647, 4294967295, 4294967296, 1.5, NaN]) {
  out.push(readNum(nums, i) + "/" + readNum(empty, i));
}
console.log(out.join(" "));

const bytes = new Uint8Array(5);
const noBytes = new Uint8Array(0);
for (let i = -1; i < 8; i++) bytes[i] = i * 40;
for (let i = -1; i < 3; i++) noBytes[i] = 7;
const bs: string[] = [];
for (let i = -2; i < 8; i++) bs.push(readBytes(bytes, i) + "/" + readBytes(noBytes, i));
console.log(bs.join(" "), bytes.length, noBytes.length);

const i16 = new Int16Array(3);
const i32 = new Int32Array(3);
const f64 = new Float64Array(3);
for (let i = -1; i < 5; i++) {
  i16[i] = 1000 * i;
  i32[i] = 100000 * i;
  f64[i] = i / 4;
}
console.log(i16.join(","), i32.join(","), f64.join(","));
console.log(i16[3] === undefined, i32[-1] === undefined, f64[3] === undefined, i16[2], i32[2], f64[2]);

const strs = ["a", "bb", "ccc"];
const nulls: (string | null)[] = ["x", null, "z"];
const noStrs: string[] = [];
const ss: string[] = [];
for (let i = -1; i < 5; i++) ss.push(readStr(strs, i) + "/" + readNullable(nulls, i) + "/" + readStr(noStrs, i));
console.log(ss.join(" "));
nulls[1] = "y";
nulls[0] = null;
console.log(readNullable(nulls, 0), readNullable(nulls, 1), readNullable(nulls, 2));

// write then read, covering the last element and the index right after it.
const big = new Array<number>(1000);
for (let i = 0; i < big.length; i++) big[i] = i * 2;
console.log(big[0], big[999], big[1000], big[-1], big.length);
let total = 0;
for (let i = 0; i < big.length; i++) total += big[i]!;
console.log(total);

// null array reference: read, write and length must all throw.
function maybe(flag: boolean): number[] | null {
  return flag ? [1, 2, 3] : null;
}
for (const flag of [true, false]) {
  try {
    const a = maybe(flag)!;
    a[0] = 5;
    console.log("ok", a[0], a[2], a[3], a.length);
  } catch (e) {
    console.log("threw");
  }
}
