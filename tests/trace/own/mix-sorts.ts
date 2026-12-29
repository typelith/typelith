// Sorting algorithms on pseudo-random data, verified against each other.
let seed = 42;
function rnd(): number {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % 1000;
}
function data(n: number): number[] {
  const xs: number[] = [];
  for (let i = 0; i < n; i++) xs.push(rnd());
  return xs;
}
function bubble(a: number[]): number[] {
  const xs = a.slice();
  for (let i = 0; i < xs.length; i++)
    for (let j = 0; j + 1 < xs.length - i; j++)
      if (xs[j]! > xs[j + 1]!) {
        const t = xs[j]!;
        xs[j] = xs[j + 1]!;
        xs[j + 1] = t;
      }
  return xs;
}
function insertion(a: number[]): number[] {
  const xs = a.slice();
  for (let i = 1; i < xs.length; i++) {
    const v = xs[i]!;
    let j = i - 1;
    while (j >= 0 && xs[j]! > v) {
      xs[j + 1] = xs[j]!;
      j--;
    }
    xs[j + 1] = v;
  }
  return xs;
}
function mergeSort(a: number[]): number[] {
  if (a.length <= 1) return a.slice();
  const mid = a.length >> 1;
  const l = mergeSort(a.slice(0, mid));
  const r = mergeSort(a.slice(mid));
  const out: number[] = [];
  let i = 0;
  let j = 0;
  while (i < l.length && j < r.length) out.push(l[i]! <= r[j]! ? l[i++]! : r[j++]!);
  while (i < l.length) out.push(l[i++]!);
  while (j < r.length) out.push(r[j++]!);
  return out;
}
function quick(a: number[]): number[] {
  const xs = a.slice();
  const go = (lo: number, hi: number): void => {
    if (lo >= hi) return;
    const p = xs[(lo + hi) >> 1]!;
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (xs[i]! < p) i++;
      while (xs[j]! > p) j--;
      if (i <= j) {
        const t = xs[i]!;
        xs[i] = xs[j]!;
        xs[j] = t;
        i++;
        j--;
      }
    }
    go(lo, j);
    go(i, hi);
  };
  go(0, xs.length - 1);
  return xs;
}
function heap(a: number[]): number[] {
  const xs = a.slice();
  const n = xs.length;
  const sift = (start: number, end: number): void => {
    let root = start;
    while (2 * root + 1 < end) {
      let child = 2 * root + 1;
      if (child + 1 < end && xs[child]! < xs[child + 1]!) child++;
      if (xs[root]! >= xs[child]!) return;
      const t = xs[root]!;
      xs[root] = xs[child]!;
      xs[child] = t;
      root = child;
    }
  };
  for (let s = (n >> 1) - 1; s >= 0; s--) sift(s, n);
  for (let end = n - 1; end > 0; end--) {
    const t = xs[0]!;
    xs[0] = xs[end]!;
    xs[end] = t;
    sift(0, end);
  }
  return xs;
}
function counting(a: number[]): number[] {
  const counts: number[] = [];
  for (let i = 0; i < 1000; i++) counts.push(0);
  for (const x of a) counts[x] = counts[x]! + 1;
  const out: number[] = [];
  counts.forEach((c, v) => {
    for (let k = 0; k < c; k++) out.push(v);
  });
  return out;
}
const input = data(300);
const ref = input.slice().sort((x, y) => x - y);
const algos: { name: string; f: (a: number[]) => number[] }[] = [
  { name: "bubble", f: bubble },
  { name: "insertion", f: insertion },
  { name: "merge", f: mergeSort },
  { name: "quick", f: quick },
  { name: "heap", f: heap },
  { name: "counting", f: counting },
];
for (const a of algos) {
  const out = a.f(input);
  let same = out.length === ref.length;
  for (let i = 0; same && i < out.length; i++) if (out[i] !== ref[i]) same = false;
  console.log(a.name, same, out[0], out[150], out[299]);
}
console.log(input.slice(0, 10).join(","));
console.log(ref.slice(0, 10).join(","));
