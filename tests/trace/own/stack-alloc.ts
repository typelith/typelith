// Stack allocation: non-escaping new objects, closures, small array literals and number boxes go into the current frame.
// Covers: callees that only read / write number fields / write reference fields (must not be on the stack) / store into a global (must not be on the stack), closure calls, callbacks changing captured
// number variables, a new object in each loop iteration, exceptions from a callee unwinding through a frame with stack objects, recursive functions (not on the stack) and the frame budget. Output must match Node line by line
// (also run under LITH_GC_STRESS / verify-stack; the decisions themselves are checked by tools/test/stack-alloc.test.mjs).
class Vec {
  constructor(public x: number, public y: number) {}
}
class Holder {
  ref: Vec | null = null;
  name: string = "";
  n = 0;
}
class Counter {
  n = 0;
}
let sink: Vec | null = null;

function readVec(v: Vec): number { return v.x * 3 + v.y; }
function setRef(h: Holder, v: Vec): void { h.ref = v; }
function setName(h: Holder, s: string): void { h.name = s; }
function bump(c: Counter, k: number): void { c.n += k; }
function keep(v: Vec): void { sink = v; }
function apply(xs: number[], f: (n: number) => number): number {
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += f(xs[i] as number);
  return s;
}
const saved: ((n: number) => number)[] = [];
function save(f: (n: number) => number): void { saved.push(f); }
function sumArr(a: number[]): number { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] as number; return s; }

// a read-only callee: on the stack
function useRead(i: number): number {
  const v = new Vec(i, i + 1);
  return readVec(v);
}
// the callee writes a reference / string field (WREF): not on the stack; writing only number fields: on the stack
function useWref(i: number): number {
  const h = new Holder();
  setRef(h, new Vec(i, 2));
  const g = new Holder();
  setName(g, "n" + i);
  const c = new Counter();
  bump(c, i);
  bump(c, 1);
  return (h.ref !== null ? h.ref.x : 0) + g.name.length + c.n;
}
// stored into a global: not on the stack
function useKeep(i: number): number {
  const v = new Vec(i, 0);
  keep(v);
  return v.x;
}
// a recursive strongly connected component: not on the stack
function rec(n: number): number {
  const v = new Vec(n, n);
  if (n <= 0) return readVec(v);
  return rec(n - 1) + readVec(v);
}
// frame budget: 24 bytes per Vec, 256 bytes hold 10
function many(i: number): number {
  const a0 = new Vec(i, 0); const a1 = new Vec(i, 1); const a2 = new Vec(i, 2); const a3 = new Vec(i, 3);
  const a4 = new Vec(i, 4); const a5 = new Vec(i, 5); const a6 = new Vec(i, 6); const a7 = new Vec(i, 7);
  const a8 = new Vec(i, 8); const a9 = new Vec(i, 9); const a10 = new Vec(i, 10); const a11 = new Vec(i, 11);
  return readVec(a0) + readVec(a1) + readVec(a2) + readVec(a3) + readVec(a4) + readVec(a5) + readVec(a6) + readVec(a7) +
    readVec(a8) + readVec(a9) + readVec(a10) + readVec(a11);
}
// closures and boxes: a callback that is only called goes on the stack and so does the box of the number it captures; a stored callback does not; a box holding a string does not
function useClosure(xs: number[], i: number): number {
  let cnt = 0;
  let label = "";
  const r = apply(xs, (k) => { cnt += k; label = label + k; return k * i; });
  const q = apply(xs, (k) => k + i);
  save((k) => k - i);
  return r + q + cnt + label.length;
}
// a new object per loop iteration (one stack slot reused), read-only array literals
function useLoop(n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const v = new Vec(i, s);
    s += readVec(v) + sumArr([i, s, 1]);
  }
  return s;
}
// exception unwinding through a frame with stack objects
function boom(v: Vec): number {
  if (v.x > 3) throw new Error("big " + v.x);
  return v.x;
}
function useThrow(i: number): number {
  const v = new Vec(i % 7, 1);
  try {
    return boom(v);
  } catch (e) {
    return v.y + 100;
  }
}

let acc = 0;
const xs = [1, 2, 3];
for (let i = 0; i < 3000; i++) {
  acc += useRead(i) + useWref(i) + useKeep(i) + rec(i % 5) + many(i) + useClosure(xs, i) + useLoop(i % 9) + useThrow(i);
  const sv = sink as Vec | null;
  if (sv !== null) acc += sv.x;
}
console.log(acc, saved.length, saved[3]!(10));
