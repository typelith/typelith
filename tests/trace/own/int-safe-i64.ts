// The i64 safe-integer representation (switch int-safe): numbers whose range is known (integers, |x| <= 2^53) but
// not int32 live in i64. A loop bounded by an array length has the range [0, 2^31 - 1 + step], so `i += 3` and `i <= len`
// are no longer int32; products of such values leave int32 too. Every result must match V8, including the 2^31 / 2^32 /
// 2^53 boundaries, ToInt32 / ToUint32 of the wide values, `%` signs and rounding once a value leaves the safe range.

function strided(xs: number[]): number {
  let s = 0;
  for (let i = 0; i < xs.length; i += 3) s += xs[i]! + i;
  return s;
}

function inclusive(xs: number[]): number {
  let s = 0;
  for (let i = 0; i <= xs.length; i++) s += i * 2;
  return s;
}

function downward(xs: number[]): number {
  let s = 0;
  for (let i = xs.length; i >= -5; i -= 4) s = s * 3 + i;
  return s;
}

// i * 100003 + r reaches past int32 in the range (not in this run); & 255 / | 0 / >>> 0 take ToInt32 / ToUint32 of it
function products(xs: number[], r: number): string {
  let a = 0;
  let b = 0;
  let c = 0;
  let d = 0;
  for (let i = 0; i < xs.length; i++) {
    const p = i * 100003 + r;
    a += p & 255;
    b ^= p | 0;
    c += (p * 40000) >>> 0;
    d += (p * 40000) % 7;
  }
  return a + " " + b + " " + c + " " + d;
}

// Values that really are past int32 (the loop counts in steps of 2^28)
function wide(xs: number[]): string {
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const big = i * 268435456;
    out.push(big, big | 0, big >>> 0, big >> 1, -big % 3, big % -5, big - 2147483648, big + 2147483647);
  }
  return out.join(",");
}

// Comparisons between i64 values, int32 values and doubles; equality and typeof of an i64 value
function compares(xs: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < xs.length; i += 2) {
    const w = i * 1073741824;
    out.push(String(w < 2147483648), String(w <= 2147483648), String(w > i), String(w >= 2.5), String(w === 2147483648), typeof w);
  }
  return out.join(" ");
}

// Products near 2^53: inside the safe range they are exact; outside, the range is unknown and the double rounds like V8
function near53(xs: number[]): string {
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const k = 94906264 + i;
    out.push(k * k, k * k + 1, k * k - 1, (k * k) % 1000, (k * k + 1) - k * k);
  }
  return out.join(",");
}

// A derived induction variable with a large step: p stays below 2^53 in its range
function derived(xs: number[]): number {
  let p = -7;
  for (let i = 0; i < xs.length; i++) p += 1000003;
  return p;
}

// Merges: one arm int32, the other wide; the value flows into a field, an array, a string and a closure
class Box {
  v = 0;
}
function merges(xs: number[]): string {
  const box = new Box();
  const arr: number[] = [];
  let acc = "";
  for (let i = 0; i < xs.length; i++) {
    const m = (i & 1) === 0 ? i : i * 3000000000;
    box.v += m;
    arr.push(m - 1);
    acc += m + ";";
  }
  const f = (): number => box.v * 2;
  return box.v + " " + arr.join(",") + " " + acc + " " + f();
}

const xs: number[] = [];
for (let k = 0; k < 10; k++) xs.push(k * k - 20);
console.log(strided(xs), inclusive(xs), downward(xs));
console.log(products(xs, 7), products(xs, -2147483000));
console.log(wide(xs));
console.log(compares(xs));
console.log(near53(xs));
console.log(derived(xs), derived([]));
console.log(merges(xs));

// Array indexes that are known integers but not int32 (i64 index path): negative, past the end, in-place writes, appends
function indexes(xs: number[]): string {
  const ys: number[] = xs.slice();
  const zs: (number | undefined)[] = [];
  let s = 0;
  for (let i = 0; i <= xs.length; i += 3) {
    const v = xs[i];
    zs.push(v);
    const w = xs[i - 4];
    zs.push(w);
    if (i + 2 <= ys.length) ys[i + 2] = i * 2; // writing past the end + 1 is a RangeError here (deviation #3)
    s += ys[i + 1] ?? -1;
  }
  const strs: string[] = ["a", "b", "c"];
  let t = "";
  for (let i = 0; i < strs.length + 3; i += 2) t += strs[i] ?? "-";
  return s + " " + ys.join(",") + " " + zs.join(",") + " " + t;
}
console.log(indexes(xs), indexes([]));
