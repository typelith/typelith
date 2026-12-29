// PERF3 (m3-narrow-int): numbers the release pipeline proves are integers in [-2^53, 2^53] are i64. Every
// case here sits on an edge where i64 arithmetic would differ from f64 unless the proof is right: counters that reach 2^53
// (f64 rounds 2^53 + 1 back to 2^53), -0 from `0 * negative`, `-4 % 2` and negation, uint32 results of `>>>`, sums past
// 2^32, array indexes that are negative or past the end, and loop bounds that are parameters, fields or lengths.
function stepPast(n: number): string {
  const seen: number[] = [];
  let x = 9007199254740989;
  for (let k = 0; k < n; k++) {
    x = x + 1;
    seen.push(x);
  }
  let y = -9007199254740989;
  for (let k = 0; k < n; k++) y = y - 1;
  let z = 9007199254740989;
  for (let k = 0; k < n; k++) z++;
  return seen.join(",") + " " + y + " " + z + " " + (z - 1);
}
console.log(stepPast(6));
console.log(stepPast(2));

function negZero(n: number): string {
  const out: string[] = [];
  for (let i = -2; i <= n; i++) {
    const p = i * 0;
    const q = 0 * i;
    const m = i % 2;
    const neg = -i;
    out.push(`${Object.is(p, -0)}/${Object.is(q, -0)}/${Object.is(m, -0)}/${Object.is(neg, -0)}`);
  }
  return out.join(" ");
}
console.log(negZero(2));

function unsigned(a: number, b: number): string {
  let s = 0;
  let h = 0x811c9dc5;
  for (let i = 0; i < 8; i++) {
    const u = (a >>> 0) + (b >>> 0) + i;
    s = (s + u) >>> 0;
    h = Math.imul(h ^ (u & 0xff), 0x01000193) >>> 0;
    s = (s + (h >>> (i & 31))) >>> 0;
  }
  return `${s} ${h} ${(a >>> 0) + (b >>> 0)} ${(a | 0) - (b | 0)} ${~a} ${a >> 3} ${-1 >>> 0}`;
}
console.log(unsigned(-1, 0xfffffffe));
console.log(unsigned(0x7fffffff, 1));

function indexes(xs: number[], from: number): string {
  const out: string[] = [];
  for (let i = from; i < xs.length + 2; i++) out.push(String(xs[i]));
  let sum = 0;
  for (let i = xs.length - 1; i >= 0; i--) sum += xs[i]! * (i + 1);
  return out.join(",") + " " + sum;
}
console.log(indexes([5, 6, 7], -2));

class Counter {
  limit: number;
  constructor(limit: number) { this.limit = limit; }
  run(): number {
    let n = 0;
    for (let i = 0; i < this.limit; i++) n += i & 3;
    return n;
  }
}
console.log(new Counter(1000).run(), new Counter(0.5).run(), new Counter(-3).run());

function fractional(step: number): string {
  let x = 0;
  const out: number[] = [];
  for (let i = 0; i < 4; i++) {
    x = x + step;
    out.push(x, x * 2, x % 1);
  }
  return out.join(",");
}
console.log(fractional(0.25), fractional(1));

function bigCounter(near: boolean): string {
  const start = near ? 9007199254740990 : 1;
  let i = start;
  let steps = 0;
  while (i < 2 ** 53 + 10 && steps < 5) {
    i++;
    steps++;
  }
  return `${i} ${steps} ${i - start}`;
}
console.log(bigCounter(true), bigCounter(false));

const flags: boolean[] = [];
for (let i = 0; i < 20; i++) flags.push(i % 3 === 0);
let count = 0;
for (let i = 1; i <= flags.length; i++) if (flags[i - 1]) count += i;
console.log(count);
