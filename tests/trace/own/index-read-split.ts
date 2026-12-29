// index-read-split: an index read of number[] ($ArrayF64 storage) that is consumed only by comparison / undefined test / narrowing is read as f64 + in-bounds flag instead of boxed as number | undefined.
// Covers: out of range, negative index, fractional index, NaN index, NaN element, array modified after the read, value with another user (the rule must not apply), two reads compared with each other, relational comparison.

function build(n: number): number[] {
  const a: number[] = [];
  for (let i = 0; i < n; i++) a.push(i % 3 === 0 ? -1 : i * 1.5);
  return a;
}

// comparison with a constant (dmp's `v[k] !== -1`), the guard says n rather than a.length: out-of-range ones are undefined !== -1
function countNotMinus(a: number[], from: number, n: number): number {
  let c = 0;
  for (let k = from; k < n; k++) if (a[k] !== -1) c++;
  return c;
}

// strict equality with a constant
function countEq(a: number[], v: number, n: number): number {
  let c = 0;
  for (let k = -2; k < n; k++) if (a[k] === v) c++;
  return c;
}

// read into a local, tested for undefined, then used as a number (the compiler's `const v = map[i]; if (v === undefined) …; use(v)`)
function sumDefined(a: number[], idx: number[]): number {
  let s = 0;
  for (let j = 0; j < idx.length; j++) {
    const v = a[idx[j]!];
    if (v === undefined) {
      s += 1000;
      continue;
    }
    s += v * 2;
  }
  return s;
}

// `??`
function orZero(a: number[], i: number): number {
  return a[i] ?? 0;
}

// `== null` / `!= null`
function isNullish(a: number[], i: number): boolean {
  return a[i] == null;
}

// read into a local, use `!` after comparing (dmp's `let x1 = v1[k]; … x1!`)
function mirror(a: number[], k: number, n: number, base: number): number {
  if (k >= 0 && k < n && a[k] !== -1) {
    const x = a[k];
    const y = base + x! - k;
    if (x! >= y) return x!;
    return y;
  }
  return -7;
}

// the array is modified after the read: both values are those at the time of the read
function readThenMutate(a: number[], i: number): string {
  const x = a[i];
  if (i < a.length) a[i] = 1234;
  a.push(5);
  const has = x !== undefined;
  a.pop();
  a.pop();
  return has + " " + (x === undefined ? "u" : String(x! + 1)) + " " + a.length;
}

// the value has another user: passed to a function (the rule must not apply, boxed as before), the result must be right
function show(x: number | undefined): string {
  return x === undefined ? "undef" : "num " + x;
}
function extraUse(a: number[], i: number): string {
  const x = a[i];
  if (x === undefined) return "none " + show(x);
  return show(x) + " " + (x + 1);
}

// the value flows into a merge point (phi): not split
function viaPhi(a: number[], i: number, alt: boolean): number {
  let x = a[i];
  if (alt) x = a[i + 1];
  if (x === undefined) return -1;
  return x;
}

// two reads compared with each other: when both are out of range, undefined === undefined
function sameAt(a: number[], b: number[], i: number, j: number): boolean {
  return a[i] === b[j];
}

// relational comparison (after narrowing): a NaN element is neither greater nor smaller than anything
function countLess(a: number[], lim: number): number {
  let c = 0;
  for (let i = 0; i < a.length + 2; i++) {
    const v = a[i];
    if (v !== undefined && v < lim) c++;
  }
  return c;
}

class Buf {
  buf: number[] = [];
  at(i: number): number {
    return this.buf[i] ?? -1;
  }
}

const a = build(12);
console.log("notMinus", countNotMinus(a, 0, 12), countNotMinus(a, 0, 20), countNotMinus(a, -5, 3));
console.log("eq", countEq(a, -1, 15), countEq(a, 3, 15), countEq(a, 99, 15));
console.log("sumDefined", sumDefined(a, [0, 1, 2, 11, 12, -1, 30]));
console.log("orZero", orZero(a, 2), orZero(a, 12), orZero(a, -1), orZero(a, 1.5), orZero(a, NaN), orZero(a, -0));
console.log("isNullish", isNullish(a, 0), isNullish(a, 100), isNullish(a, 2.5));
console.log("mirror", mirror(a, 1, 12, 3), mirror(a, 3, 12, 3), mirror(a, 13, 12, 3), mirror(a, 2, 12, -100));
console.log("mutate", readThenMutate(a, 4), readThenMutate(a, 40), a[4]);
console.log("extra", extraUse(a, 5), extraUse(a, 50));
console.log("phi", viaPhi(a, 1, false), viaPhi(a, 11, true), viaPhi(a, 2, true));
const b = build(3);
console.log("same", sameAt(a, b, 1, 1), sameAt(a, b, 20, 30), sameAt(a, b, 0, 3), sameAt(a, b, 2, 2));

// NaN elements: `!== -1` is true, `=== undefined` is false, `??` takes the element
const n: number[] = [];
n.push(0 / 0);
n.push(-1);
n.push(Infinity);
console.log("nan", countNotMinus(n, 0, 3), countNotMinus(n, 0, 5), countEq(n, NaN, 3), isNullish(n, 0), orZero(n, 0), sumDefined(n, [0, 2, 5]));
console.log("less", countLess(n, 0), countLess(a, 5));

const buf = new Buf();
for (let i = 0; i < 5; i++) buf.buf.push(i * i);
let t = 0;
for (let i = -2; i < 8; i++) t += buf.at(i);
console.log("buf", t, buf.at(0.5), buf.at(4));

// fractional / negative / huge indices in a loop
let c = 0;
for (let k = -3; k < 30; k++) {
  const i = k / 2;
  if (a[i] !== -1) c++;
  if (a[i] === undefined) c += 100;
}
console.log("frac", c);

// -- two reads compared with each other (idx.eq), reread after comparing, a read used as a condition --

// read each again when the two reads differ (big.js long division `if (b[i] !== r[i]) { cmp = b[i]! > r[i]! ? 1 : -1; }`); r is (number | undefined)[]
function cmpDigits(b: number[], r: (number | undefined)[], n: number): number {
  let cmp = 0;
  for (let i = 0; i < n; i++) {
    if (b[i] !== r[i]) {
      cmp = b[i]! > r[i]! ? 1 : -1;
      break;
    }
  }
  return cmp;
}

// any combination of the two sides: number / NaN / undefined element / out of range
function pairEq(x: (number | undefined)[], y: (number | undefined)[], i: number, j: number): string {
  return (x[i] === y[j] ? "e" : "n") + (x[i] !== y[j] ? "N" : "E");
}
function pairMixed(x: number[], y: (number | undefined)[], i: number, j: number): string {
  return (x[i] === y[j] ? "e" : "n") + (y[j] !== x[i] ? "N" : "E");
}

// a read as a condition (truthiness): 0 / NaN / undefined / out of range are all false
function countTruthy(x: (number | undefined)[], n: number): number {
  let c = 0;
  for (let i = -1; i < n; i++) if (x[i]) c++;
  return c;
}
function countTruthyNum(x: number[], n: number): number {
  let c = 0;
  for (let i = -1; i < n; i++) if (x[i]) c++;
  return c;
}

// dropping trailing zeros (the shape `for (; ri && r[--ri] === 0;) r.pop()`) and testing the first position
function trimZeros(r: (number | undefined)[]): string {
  let ri = r.length;
  for (; ri && r[--ri] === 0;) r.pop();
  return r.length + ":" + (r[0] !== undefined ? "has" : "empty") + ":" + (r[0] ? "nz" : "z");
}

// the array changes between rereads: the second read must see the new value (the rule must not merge them). The index is written under another name (j): with the same name the checker narrows r[i] to number,
// and the read after modifying the array becomes a checked narrowing, which is not what is tested here
function rereadAfterWrite(r: (number | undefined)[], i: number): string {
  let s = "";
  const j = i;
  if (r[i] !== 7) {
    r[i] = 7;
    s += r[j]! + 1;
  }
  if (r[i] !== undefined) {
    r.length = 0;
    s += " " + (r[j] === undefined);
  }
  return s;
}

// the reread is past a loop back edge (another iteration): not merged
function rereadLoop(r: (number | undefined)[]): number {
  let s = 0;
  let i = 0;
  while (r[i] !== undefined) {
    s += r[i]!;
    r[i] = undefined;
    i++;
  }
  return s;
}

const dB: number[] = [1, 2, 3, 4];
const dR: (number | undefined)[] = [1, 2, 5, 4];
console.log("cmpDigits", cmpDigits(dB, dR, 4), cmpDigits(dB, dR, 2), cmpDigits([1, 9], dR, 2), cmpDigits(dB, [1, 2, 3, 4], 4));
const px: (number | undefined)[] = [1, undefined, 0 / 0, 0, -0];
const py: (number | undefined)[] = [1, undefined, 0 / 0, -0, 2];
const pn: number[] = [1, 0 / 0, 0, -0];
let ps = "";
for (let i = -1; i < 6; i++) for (let j = -1; j < 6; j++) ps += pairEq(px, py, i, j);
console.log("pairEq", ps);
ps = "";
for (let i = -1; i < 5; i++) for (let j = -1; j < 6; j++) ps += pairMixed(pn, py, i, j);
console.log("pairMixed", ps);
console.log("pairFrac", pairEq(px, py, 0.5, 1), pairEq(px, py, 1, 0.5), pairMixed(pn, py, 1.5, 9), pairMixed(pn, py, 0, 0));
console.log("truthy", countTruthy(px, 7), countTruthy(py, 7), countTruthyNum(pn, 6), countTruthyNum([3, 0, 0 / 0, -1, Infinity], 9));
console.log("trim", trimZeros([1, 2, 0, 0]), trimZeros([0, 0]), trimZeros([]), trimZeros([0, undefined, 0]), trimZeros([5]));
console.log("rereadW", rereadAfterWrite([1, 2, 3], 1), rereadAfterWrite([7], 0), rereadAfterWrite([4, 5, 6, 8], 3));
console.log("rereadL", rereadLoop([1, 2, 3, undefined, 9]), rereadLoop([]), rereadLoop([0 / 0, 1]));
