// Interprocedural escape summaries: local-free relies on the callee's parameter summary to treat a fresh object as "closed"
// (values defined later cannot be it). These are the cases where the summary must say "escapes": the callee stores the argument into a global / field / array and another call takes it back,
// returns it as is, throws it, keeps it through a callback or dispatch, the constructor registers this, only stores it in recursion, or hands back the original string from a full slice. Each follows one shape: the value w taken back
// is live, the heap reference is cleared first (count back to 0), the original object is used one last time, then w is used; if the summary wrongly said "does not escape" the original object would be freed at its last use
// and w would dangle. Output must match Node line by line (also run under LITH_GC_STRESS / verify-stack).

class Vec {
  constructor(public x: number, public y: number) {}
  len2(): number {
    return this.x * this.x + this.y * this.y;
  }
}

// 1. stored into a global, taken back by another call
let stash: Vec | null = null;
function keep(v: Vec): number {
  stash = v;
  return v.x;
}
function takeBack(): Vec {
  const v = stash as Vec;
  stash = null;
  return v;
}
function viaGlobal(i: number): number {
  const a = new Vec(i, i + 1);
  const r = keep(a);
  const b = takeBack();
  const s = r + a.y;
  return s + b.len2();
}

// 2. returned as is (RET): the result is the argument
function same(v: Vec): Vec {
  return v.len2() > 1e9 ? new Vec(0, 0) : v;
}
function viaReturn(i: number): number {
  const a = new Vec(i, 2);
  const b = same(a);
  b.x += 1;
  return a.x + b.y;
}

// 3. the argument is thrown and read after the caller catches it
function fail(v: Vec): number {
  if (v.x >= 0) throw v;
  return 0;
}
function viaThrow(i: number): number {
  const a = new Vec(i, 3);
  try {
    return fail(a);
  } catch (e) {
    return (e as Vec).len2();
  }
}

// 4. callback: a higher-order function stores the callback in an array and calls it later
const saved: ((n: number) => number)[] = [];
function each(xs: number[], f: (n: number) => number): number {
  let s = 0;
  for (const x of xs) s += f(x);
  if (xs.length > 2) saved.push(f);
  return s;
}
function viaCallback(i: number): number {
  const k = i * 2;
  const f = (n: number): number => n * k;
  const r = each([1, 2, 3], f);
  const g = saved.pop();
  const s = r + f(1);
  return s + (g !== undefined ? g(10) : 0);
}

// 5. read-only callback (summary none): freed as usual, result unchanged
function sum(xs: number[], f: (n: number) => number): number {
  let s = 0;
  for (const x of xs) s += f(x);
  return s;
}
function viaPureCallback(i: number): number {
  const k = i + 1;
  return sum([4, 5, 6], (n) => n + k);
}

// 6. dispatch to several implementations, one of which registers the receiver
abstract class Shape {
  abstract area(): number;
}
const registry: Shape[] = [];
class Sq extends Shape {
  constructor(public s: number) {
    super();
  }
  area(): number {
    return this.s * this.s;
  }
}
class Tracked extends Shape {
  constructor(public r: number) {
    super();
  }
  area(): number {
    registry.push(this);
    return 3 * this.r * this.r;
  }
}
function viaDispatch(i: number): number {
  const s: Shape = i % 2 === 0 ? new Sq(i) : new Tracked(i);
  const a = s.area();
  const last = registry.length > 0 ? registry[registry.length - 1]! : null;
  registry.length = 0;
  const b = a + s.area();
  registry.length = 0;
  return b + (last !== null ? last.area() : 0);
}
function viaTracked(i: number): number {
  const t = new Tracked(i);
  const a = t.area();
  const back = registry.pop() as Tracked;
  const b = a + t.r;
  return b + back.r;
}

// 7. the constructor registers this
const all: Node2[] = [];
class Node2 {
  next: Node2 | null = null;
  constructor(public v: number) {
    all.push(this);
  }
}
function viaCtor(i: number): number {
  const n = new Node2(i);
  const m = all.pop() as Node2;
  const s = n.v + 1;
  return s + m.v;
}

// 8. stored only in recursion (the summary inside the SCC must rise to heap)
let deep: Vec | null = null;
function down(v: Vec, n: number): number {
  if (n === 0) {
    deep = v;
    return v.x;
  }
  return up(v, n - 1) + 1;
}
function up(v: Vec, n: number): number {
  return down(v, n) + v.y;
}
function viaRecursion(i: number): number {
  const a = new Vec(i, 1);
  const r = up(a, 3);
  const d = deep as Vec;
  deep = null;
  const s = r + a.x;
  return s + d.len2();
}

// 9. a full slice hands back the original string: the result is the argument and must not be freed as a new string
function whole(s: string): string {
  const t = s.slice(0);
  return t.length > 100 ? "" : t;
}
function viaSlice(i: number): string {
  const s = "k" + i + ":" + (i * 7);
  const t = whole(s);
  const u = t + "|";
  return s + u;
}

// 10. a method returns a new object and the caller only reads fields (cd's InsertResult): freed as usual
class Res {
  constructor(public fresh: boolean, public old: Vec | null) {}
}
class Tree {
  slot: Vec | null = null;
  insert(v: Vec): Res {
    const old = this.slot;
    this.slot = v;
    return old === null ? new Res(true, null) : new Res(false, old);
  }
  put(v: Vec): Vec | null {
    const r = this.insert(v);
    if (!r.fresh) return r.old;
    return null;
  }
}
function viaInsert(t: Tree, i: number): number {
  const old = t.put(new Vec(i, i));
  return old !== null ? old.x : -1;
}

let total = 0;
let text = "";
const tree = new Tree();
for (let i = 0; i < 2000; i++) {
  total += viaGlobal(i) + viaReturn(i) + viaThrow(i) + viaCallback(i) + viaPureCallback(i) + viaDispatch(i) + viaTracked(i) + viaCtor(i) + viaRecursion(i) + viaInsert(tree, i);
  const s = viaSlice(i);
  if (i % 400 === 0) text += s + ";";
}
console.log(total);
console.log(text);
console.log(viaGlobal(3), viaReturn(3), viaThrow(3), viaCallback(3), viaPureCallback(3), viaDispatch(3), viaDispatch(4), viaTracked(3), viaCtor(3), viaRecursion(3), viaSlice(3), viaInsert(tree, 5));
