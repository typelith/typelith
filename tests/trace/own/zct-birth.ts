// When the compiler proves a new object will certainly be stored into the heap (or returned to a caller that adds it to the table), it is not born into the zero count table.
// Covers each way of "storing into the heap" (field, array element, push, global, box, closure capture, literal element,
// argument of a constructor / method / function that stores it), storing after a block-argument merge, returning to the caller (which stores it / does not / only reads it), recursion, loops,
// and the path where the proof fails (throwing after allocation and before the store). If an object is freed early, later reads see another object (wrong checksum, or abort in GC verify mode);
// objects missed are collected by cycle collection (tools/test/zct-birth.test.mjs checks that the zero-count garbage of LITH_GC=stats does not exceed the number of throws and that wasted sweep entries drop).

class Leaf {
  v: number;
  constructor(v: number) {
    this.v = v;
  }
}
class Pair {
  a: Leaf | null;
  b: Leaf | null;
  constructor(a: Leaf | null, b: Leaf | null) {
    this.a = a;
    this.b = b;
  }
}
class Holder {
  items: Leaf[] = [];
  last: Leaf | null = null;
  names: string[] = [];
  add(x: Leaf): void {
    this.items.push(x);
    this.last = x;
  }
  maybe(x: Leaf, keep: boolean): void {
    if (keep) this.last = x; // stored on only one path: not "certainly stored"
  }
  name(s: string): void {
    this.names.push(s);
  }
}

let check = 0;
const mix = (x: number): void => {
  check = (check * 31 + x) % 1000000007;
};
let global: Leaf | null = null;

// binary tree: the constructor stores its arguments, the function returns a new object (the caller adds it to the table), the top-level tree is only read
function tree(d: number): Pair {
  return d > 0 ? new Pair(tree(d - 1).a, tree(d - 1).b) : new Pair(new Leaf(d), new Leaf(d + 1));
}
function deep(d: number): Pair {
  if (d === 0) return new Pair(new Leaf(1), null);
  const l = deep(d - 1);
  const r = deep(d - 1);
  return new Pair(l.a, r.a);
}
function sum(p: Pair | null): number {
  if (p === null) return 0;
  return (p.a === null ? 0 : p.a.v) + (p.b === null ? 0 : p.b.v);
}
for (let i = 0; i < 2000; i++) mix(sum(tree(i % 7)) + sum(deep(i % 6)));
console.log("trees", check);

// every way of storing
const h = new Holder();
const arr: (Leaf | null)[] = [null, null, null, null];
for (let i = 0; i < 30000; i++) {
  const a = new Leaf(i);
  if (i % 3 === 0) {
    arr[i % 4] = a; // array element
  } else if (i % 3 === 1) {
    h.last = a; // field
  } else {
    global = a; // global
  }
  h.add(new Leaf(i * 2)); // the argument is stored by the method (push + field)
  const lit = { leaf: new Leaf(i + 1), n: i }; // element of a literal
  const xs = [new Leaf(i + 2), new Leaf(i + 3)];
  mix(lit.leaf.v + xs[1]!.v + (global === null ? 0 : global.v) + (h.last === null ? 0 : h.last.v));
  h.maybe(new Leaf(i + 4), i % 5 === 0); // stored on only one path
  if (i % 16 === 0) h.name("n" + i + ":" + (i % 17)); // a fresh run-time string (enters the table as usual), stored into an array
  if (h.items.length > 100) h.items.length = 0;
  if (h.names.length > 50) h.names = [];
  let acc = 0;
  for (const it of h.items) acc += it.v;
  mix(acc + h.names.length);
}
console.log("stores", check, h.items.length, h.names.length);

// merge: each of two paths allocates one, stored after the merge
let slot: Leaf | null = null;
for (let i = 0; i < 20000; i++) {
  const x = i % 2 === 0 ? new Leaf(i) : new Leaf(-i);
  slot = x;
  let y: Leaf;
  if (i % 3 === 0) y = new Leaf(1);
  else y = new Leaf(2);
  if (i % 7 === 0) arr[0] = y; // stored on only one path after the merge
  mix(slot.v + y.v + (arr[0] ? arr[0].v : 0));
}
console.log("joins", check);

// closure capture, mutable capture (box)
const fns: (() => number)[] = [];
for (let i = 0; i < 20000; i++) {
  let c = new Leaf(i);
  const f = (): number => {
    c = new Leaf(c.v + 1);
    return c.v;
  };
  fns.push(f);
  if (fns.length > 16) fns.length = 0;
  let s = 0;
  for (const g of fns) s += g();
  mix(s);
}
console.log("closures", check);

// throwing after allocation and before the store: the path where the proof fails (the object is left to cycle collection)
function check97(i: number): void {
  if (i % 97 === 0) throw new Error("no " + i);
}
function risky(i: number): Leaf {
  const x = new Leaf(i);
  check97(i); // x is not stored when it throws (not in the table; cycle collection takes it)
  h.last = x;
  return x;
}
let caught = 0;
for (let i = 0; i < 20000; i++) {
  try {
    mix(risky(i).v);
  } catch (e) {
    caught++;
  }
}
console.log("throws", check, caught);

// repeated allocation in a loop: the previous object is not stored before looping back to the allocation
const kept: Leaf[] = [];
for (let i = 0; i < 20000; i++) {
  let t = new Leaf(i);
  for (let k = 0; k < 3; k++) {
    if (k === 2 && i % 4 === 0) kept.push(t);
    t = new Leaf(t.v + k);
  }
  mix(t.v);
  if (kept.length > 32) kept.length = 0;
}
console.log("loops", check, kept.length);

// a function returning a new array, the result stored into a field and elements replaced
class Grid {
  rows: number[][] = [];
}
function row(n: number): number[] {
  const r: number[] = [];
  for (let i = 0; i < n; i++) r.push(i);
  return r;
}
const g = new Grid();
for (let i = 0; i < 5000; i++) {
  g.rows.push(row(i % 9));
  if (g.rows.length > 20) g.rows = [row(1)];
  let s = 0;
  for (const r of g.rows) s += r.length;
  mix(s);
}
console.log("rows", check, g.rows.length);
