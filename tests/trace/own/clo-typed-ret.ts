// clo-typed-ret: closures with a declared number / boolean result have a typed entry that returns natively; call sites TFA resolves directly
// take the native result, while the unified entry (table slot, general calls, method values) boxes. Covers both entries, single target / multiple targets / general calls, integer / fractional / boolean,
// and target sets mixing closures and function declarations.

class P {
  constructor(readonly k: number, readonly j: number) {}
}

function isort(a: P[], cmp: (x: P, y: P) => number): number {
  let n = 0;
  for (let i = 1; i < a.length; i++) {
    const v = a[i] as P;
    let j = i - 1;
    while (j >= 0 && cmp(a[j] as P, v) > 0) {
      a[j + 1] = a[j] as P;
      j--;
      n++;
    }
    a[j + 1] = v;
  }
  return n;
}

function make(n: number, frac: number): P[] {
  const out: P[] = [];
  let s = 12345;
  for (let i = 0; i < n; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    out.push(new P(Math.floor(s / 65536) % 1000 + frac * (i % 3), i));
  }
  return out;
}

function keys(a: P[]): string {
  const parts: string[] = [];
  for (const p of a) parts.push(String(p.k));
  return parts.join(",");
}

let scale = 1;
const byK = (x: P, y: P): number => (x.k - y.k) * scale; // fractional result (boxing allocates)
const byJ = (x: P, y: P): number => y.j - x.j; // integer result
function byKDecl(x: P, y: P): number {
  return x.k - y.k;
}

// single target (each clone / call site has only one closure)
const a1 = make(12, 0.25);
console.log(isort(a1, byK), keys(a1));
const a2 = make(12, 0);
console.log(isort(a2, byJ), keys(a2));
// a target set with both closures and function declarations
const cmps: ((x: P, y: P) => number)[] = [byK, byJ, byKDecl];
for (let i = 0; i < cmps.length; i++) {
  const a = make(10, 0.5);
  console.log(i, isort(a, cmps[i] as (x: P, y: P) => number), keys(a));
}
scale = 1.5;
const a3 = make(8, 0.125);
console.log(isort(a3, byK), keys(a3));

// a run-time sort callback (the closure result is the comparison value)
const xs = [3.5, -1.25, 2, 10, 0.5, 2];
xs.sort((p, q) => p - q);
console.log(xs.join(" "));
xs.sort((p, q) => (q - p) / 4);
console.log(xs.join(" "));

// boolean results: filter / some / own higher-order function
function countIf(a: number[], pred: (x: number) => boolean): number {
  let n = 0;
  for (const x of a) if (pred(x)) n++;
  return n;
}
const lim = 2;
const big = (x: number): boolean => x > lim;
const odd = (x: number): boolean => x % 2 === 1;
console.log(countIf([1, 2, 3, 4, 5], big), countIf([1, 2, 3, 4, 5], odd));
console.log([1, 2, 3, 4, 5, 6].filter((x) => x % 3 === 0).join(","), [1, 2, 3].some((x) => x > 2));

// the result is not used numerically at the call site (stored as a value, concatenated to a string, typeof)
const half = (x: number): number => x / 2;
const vals: unknown[] = [half(3), half(4)];
console.log(vals.length, typeof vals[0], "" + half(5), half(1) === 0.5);

// more than 4 targets: a general call through the unified entry, the result must still be boxed as a number
const fs: ((x: number) => number)[] = [];
for (let i = 0; i < 6; i++) {
  if (i % 3 === 0) fs.push((x) => x + i);
  else if (i % 3 === 1) fs.push((x) => x * 0.5 + i);
  else fs.push((x) => -x);
}
fs.push((x) => x * x);
fs.push((x) => x - 0.75);
fs.push((x) => x / 3);
let acc = 0;
for (const f of fs) acc += f(3);
console.log(acc.toFixed(6), fs.map((f) => f(2)).join(" "));

// method values: closures in object literals called as method values (unified entry)
const ops = {
  add: (x: number, y: number): number => x + y,
  less: (x: number, y: number): boolean => x < y,
};
console.log(ops.add(0.5, 0.25), ops.less(1, 2), ops.less(2, 1));

// recursive closures and captured variables
let depth = 0;
const fib = (n: number): number => {
  depth++;
  return n < 2 ? n : fib(n - 1) + fib(n - 2);
};
console.log(fib(15), depth);

// return with finally, early return, exception path
const safeDiv = (x: number, y: number): number => {
  try {
    if (y === 0) throw new Error("div0");
    return x / y;
  } catch (e) {
    return -1;
  } finally {
    depth = -depth;
  }
};
console.log(safeDiv(1, 4), safeDiv(1, 0), depth);
