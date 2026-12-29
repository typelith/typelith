// The guarded fast versions of counted array and byte loops (emit/functions/m5-array-loop.ts, emit/functions/m5-byte-loop.ts) against the
// general loop. Each hot function has the shape the emitter versions; its twin does the same steps through a callback,
// which is never versioned. Inputs cover both sides of every guard: element kinds, frozen, empty, seeds, views, overlap.
type Step = (i: number) => void;
function each(n: () => number, step: Step): void {
  for (let i = 0; i < n(); i++) step(i);
}

function scale(xs: number[], k: number): number {
  for (let i = 0; i < xs.length; i++) xs[i] = xs[i]! * k;
  let sum = 0;
  for (let i = 0; i < xs.length; i++) sum += xs[i]!;
  return sum;
}
function scaleTwin(xs: number[], k: number): number {
  each(() => xs.length, (i) => { xs[i] = xs[i]! * k; });
  let sum = 0;
  each(() => xs.length, (i) => { sum += xs[i]!; });
  return sum;
}
function shift(xs: number[], k: number): void {
  for (let i = 0; i < xs.length; i++) xs[i] = xs[i]! + k;
  for (let i = 0; i < xs.length; i++) xs[i] = xs[i]! - 0.1;
}
function shiftTwin(xs: number[], k: number): void {
  each(() => xs.length, (i) => { xs[i] = xs[i]! + k; });
  each(() => xs.length, (i) => { xs[i] = xs[i]! - 0.1; });
}
function sumFrom(xs: number[], seed: number): number {
  for (let i = 0; i < xs.length; i++) seed += xs[i]!;
  return seed;
}
function sumFromTwin(xs: number[], seed: number): number {
  each(() => xs.length, (i) => { seed += xs[i]!; });
  return seed;
}
const reduce = (xs: number[], seed: number): number => xs.reduce((a, b) => a + b, seed);

const show = (x: unknown): string => Object.is(x, -0) ? "-0" : String(x);
function outcome(f: () => unknown): string {
  try {
    return show(f());
  } catch (e) {
    return (e as Error).name;
  }
}
function same(what: string, a: string, b: string): void {
  console.log(what, a === b ? "same" : "DIFFERENT " + b, a);
}

const grown: number[] = [];
for (let i = 0; i < 9; i++) grown.push(i / 4);
const popped = [1, 2, 3, 4];
popped.pop();
const arrays: [string, number[]][] = [
  ["empty", []], ["one", [-0]], ["integers", [1, 2, 3]], ["fractions", [0.1, 0.2, 0.3, 1e308, 1e308]],
  ["special", [NaN, -0, Infinity, -Infinity, 5e-324]], ["order", [1e16, 1, -1e16, 1]], ["grown", grown], ["popped", popped],
];
for (const [name, xs] of arrays) {
  for (const k of [2, -0.5, NaN]) {
    const [a, b] = [xs.slice(), xs.slice()];
    same(`scale ${name} ${k}`, show(scale(a, k)) + " " + a.map(show).join(), show(scaleTwin(b, k)) + " " + b.map(show).join());
    shift(a, k);
    shiftTwin(b, k);
    same(`shift ${name} ${k}`, a.map(show).join(), b.map(show).join());
  }
  for (const seed of [0, -0, 0.5, NaN]) {
    same(`sum ${name} ${show(seed)}`, show(sumFrom(xs, seed)) + " " + show(reduce(xs, seed)), show(sumFromTwin(xs, seed)) + " " + show(sumFromTwin(xs, seed)));
  }
}
const frozen = Object.freeze([1, 2, 3]) as number[];
same("scale frozen", outcome(() => scale(frozen, 2)), outcome(() => scaleTwin(frozen, 2)));
same("frozen kept", frozen.join(), "1,2,3");
same("sum frozen", show(sumFrom(frozen, 1)), show(sumFromTwin(frozen, 1)));

function sumBytes(v: Uint8Array, n: number, acc: number): number {
  for (let i = 0; i < n; i++) acc = (acc + v[i]!) | 0;
  return acc;
}
function sumBytesTwin(v: Uint8Array, n: number, acc: number): number {
  each(() => n, (i) => { acc = (acc + v[i]!) | 0; });
  return acc;
}
function xorBytes(src: Uint8Array, dst: Uint8Array, n: number, mask: number, acc: number): number {
  for (let i = 0; i < n; i++) {
    const b = (src[i]! ^ mask) & 0xff;
    dst[i] = b;
    acc = (acc + b) | 0;
  }
  return acc;
}
function xorBytesTwin(src: Uint8Array, dst: Uint8Array, n: number, mask: number, acc: number): number {
  each(() => n, (i) => {
    const b = (src[i]! ^ mask) & 0xff;
    dst[i] = b;
    acc = (acc + b) | 0;
  });
  return acc;
}
function memory(shared: boolean): Uint8Array {
  const all = shared ? new Uint8Array(new SharedArrayBuffer(24)) : new Uint8Array(24);
  for (let i = 0; i < 24; i++) all[i] = i * 37 + 200;
  return all;
}
// [source offset, destination offset, count]: whole, empty, disjoint, equal, and overlapping both ways
const windows: [number, number, number][] = [[0, 0, 24], [3, 9, 0], [0, 12, 12], [5, 5, 7], [0, 1, 16], [1, 0, 16], [4, 7, 9]];
for (const shared of [false, true]) {
  for (const [from, to, n] of windows) {
    const name = `${shared ? "shared" : "private"} ${from}>${to}x${n}`;
    for (const acc of [0, -1, 2147483600, 0.5, 4294967296, NaN]) {
      const v = memory(shared).subarray(from, from + n);
      same(`bytes ${name} ${acc}`, show(sumBytes(v, n, acc)), show(sumBytesTwin(v, n, acc)));
    }
    for (const mask of [0, 0x5a, 255, 256 + 3, -1]) {
      const [a, b] = [memory(shared), memory(shared)];
      const x = xorBytes(a.subarray(from, from + n), a.subarray(to, to + n), n, mask, 2147483000);
      const y = xorBytesTwin(b.subarray(from, from + n), b.subarray(to, to + n), n, mask, 2147483000);
      same(`xor ${name} ${mask}`, x + " " + a.join(), y + " " + b.join());
    }
  }
}
// Counts the views do not cover, down to an empty view (a detached one also has length 0). Reading past the end is a TypeError in lith and undefined in Node
// (the checked `!`), so the two loops are compared with each other and the outcome is not printed.
function agree(what: string, a: string, b: string): void {
  console.log(what, a === b ? "same" : "DIFFERENT " + a + " / " + b);
}
const small = memory(false).subarray(2, 6);
for (const n of [3, 4, 5, 2.5, -1]) agree(`bytes short ${n}`, outcome(() => sumBytes(small, n, 7)), outcome(() => sumBytesTwin(small, n, 7)));
const [p, q] = [memory(false), memory(false)];
agree("xor short", outcome(() => xorBytes(p, p.subarray(20), 9, 1, 0)) + " " + p.join(), outcome(() => xorBytesTwin(q, q.subarray(20), 9, 1, 0)) + " " + q.join());
const none = memory(false).subarray(3, 3);
agree("bytes empty", outcome(() => sumBytes(none, 4, 3)), outcome(() => sumBytesTwin(none, 4, 3)));
