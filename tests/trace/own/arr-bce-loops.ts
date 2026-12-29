// Bounds-check elimination (packages/compiler-core/src/mir/bce.ts) and inline out-of-bounds slow paths (codegen/fn/arrays.ts):
// loops whose `i < a.length` test proves the access in range, and the cases that must keep the check —
// length changes inside the loop (push, pop, length assignment), an alias modified through a callee,
// out-of-bounds reads (undefined / holes), growth by writing at `length`, stale hoisted lengths.

function sumF(a: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]!;
  return s;
}

function prefix(p: number[]): void {
  for (let i = 1; i < p.length; i++) p[i] = p[i]! + p[i - 1]!;
}

function scanTo(p: number[], r: number): number {
  let k = 0;
  while (k < p.length - 1 && p[k]! < r) k++;
  return k;
}

function pairs(a: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    for (let j = i + 1; j < a.length; j++) s += a[i]! * a[j]!;
  }
  return s;
}

function lastLe(a: number[]): number {
  let s = 0;
  for (let i = 0; i <= a.length - 1; i++) s = s * 3 + a[i]!;
  return s;
}

function countDown(a: string[]): string {
  let s = "";
  for (let i = a.length - 1; i >= 0; i--) s += a[i];
  return s;
}

// length grows inside the loop: the loop must see the pushed elements (and terminate by the cap)
function growing(a: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) {
    s += a[i]!;
    if (a.length < 12) a.push(i * 10);
  }
  return s;
}

// length shrinks inside the loop after the test: the read after pop is out of bounds
function shrinking(a: (number | undefined)[]): string {
  const out: string[] = [];
  for (let i = 0; i < a.length; i++) {
    a.pop();
    out.push(String(a[i]));
  }
  return out.join(",");
}

function truncating(a: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < a.length; i++) {
    if (i === 2) a.length = 1;
    out.push(String(a[i]));
  }
  return out.join(",");
}

// the length is read once before the loop (hoisted), a callee then shrinks the same array through an alias
let alias: number[] = [];
function shrinkAlias(): void {
  alias.length = alias.length - 1;
}
function viaCallee(a: number[]): string {
  alias = a;
  const n = a.length;
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    out.push(String(a[i]));
    shrinkAlias();
  }
  return out.join(",");
}

// a callee that only reads arrays does not block the proof
function peek(a: number[], i: number): number {
  return a[i]! * 2;
}
function viaReader(a: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += peek(a, i) + a[i]!;
  return s;
}

// writes at index `length` append (grow); writes inside the proven range do not
function fillGrow(n: number): number[] {
  const a: number[] = [];
  for (let i = 0; i < n; i++) a[i] = i * i;
  return a;
}
function squareInPlace(a: number[]): void {
  for (let i = 0; i < a.length; i++) a[i] = a[i]! * a[i]!;
}

// out-of-bounds and hole reads produce undefined without a slow-path call (`a[i]!` reads of a missing
// element throw a TypeError instead: packages/compiler-frontend/test/mir-bce.test.mjs)
function oob(a: (string | undefined)[], k: number): string {
  const out: string[] = [];
  for (let i = -1; i <= a.length + k; i++) out.push(String(a[i]));
  return out.join(",");
}
function generic<T>(a: T[], i: number): string {
  return String(a[i]);
}

// different arrays: the length test of one does not prove the other
function twoArrays(a: number[], b: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < a.length; i++) out.push(String(b[i]));
  return out.join(",");
}

// the index changes between the test and the access
function stale(a: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < a.length; ) {
    i++;
    out.push(String(a[i]));
  }
  return out.join(",");
}

const xs = [1, 2, 3, 4, 5];
console.log(sumF(xs), pairs(xs), lastLe(xs), countDown(["a", "b", "c"]));
const ps = [0.5, 1, 2, 3, 4];
prefix(ps);
console.log(ps.join(","), scanTo(ps, 3), scanTo(ps, 100), scanTo([], 1));
console.log(growing([1, 2, 3]));
console.log(shrinking([1, 2, 3, 4, 5, 6]));
console.log(truncating([7, 8, 9, 10]));
console.log(viaCallee([4, 5, 6, 7, 8]));
console.log(viaReader([1, 2, 3]));
const fg = fillGrow(6);
squareInPlace(fg);
console.log(fg.join(","), fg.length);
const holes: (string | undefined)[] = ["p", undefined, "q"];
console.log(oob(holes, 1), oob([], 0));
console.log(generic([1, 2], 1), generic([1.5], 3), generic([true, false], 1), generic(["x"], 1), generic([true], 2));
console.log(twoArrays([1, 2, 3, 4], [9, 8]));
console.log(stale([1, 2, 3]));
