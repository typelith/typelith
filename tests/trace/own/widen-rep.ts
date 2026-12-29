// widen-rep: the rest elements of Array$push<unknown> are widenings of number / boolean to unknown,
// which are no longer boxed and unboxed when the storage is f64 / i32. Output matches Node; covers one / several elements, integers / fractions / big numbers / NaN / Infinity, boolean arrays,
// number[] of unknown storage, unknown[] (still boxed), evaluation order and the returned length.
function ints(n: number): number[] {
  const a: number[] = [];
  for (let i = 0; i < n; i++) a.push(i * 3);
  return a;
}
function fracs(n: number): number[] {
  const a: number[] = [];
  for (let i = 0; i < n; i++) a.push(i / 4, i * 0.5 + 0.25);
  return a;
}
function wide(): number[] {
  const a: number[] = [];
  a.push(2147483647, -2147483648, 1073741824, -1073741825, 4294967296, 1e300, -1e-300);
  a.push(0 / 0, 1 / 0, -1 / 0);
  return a;
}
function flags(n: number): boolean[] {
  const b: boolean[] = [];
  for (let i = 0; i < n; i++) b.push(i % 3 === 0);
  b.push(true, false, n > 2);
  return b;
}
// evaluation order: all elements are evaluated first, then written in turn
let log = "";
function note(tag: string, v: number): number {
  log += tag;
  return v;
}
function ordered(): number[] {
  const a: number[] = [];
  const len = a.push(note("a", 1), note("b", 2.5), note("c", 3));
  log += ":" + len;
  return a;
}
// storage depends on the caller (a parameter), and the result of push takes part in arithmetic
function append(a: number[], x: number): number {
  return a.push(x, x + 0.5) * 10;
}
function mixed(): unknown[] {
  const u: unknown[] = [];
  u.push(1, 1.5, true, "s");
  return u;
}
class Acc {
  vals: number[] = [];
  bits: boolean[] = [];
  add(x: number): void {
    this.vals.push(x * 1.25);
    this.bits.push(x > 1);
  }
}

console.log(ints(5).join(","));
console.log(fracs(4).join(","));
console.log(wide().join(","));
console.log(flags(5).join(","));
console.log(ordered().join(","), log);
const xs: number[] = [1];
console.log(append(xs, 2), append(xs, 3.75), xs.join(","));
console.log(mixed().join(","));
const acc = new Acc();
for (let i = 0; i < 4; i++) acc.add(i);
console.log(acc.vals.join(","), acc.bits.join(","));
let sum = 0;
const big = fracs(1000);
for (let i = 0; i < big.length; i++) sum += big[i] ?? 0;
console.log(sum);
