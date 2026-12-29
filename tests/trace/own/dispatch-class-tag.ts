// Class tags (class-tag), reuse of set shape casts, complete exact-cast ladders (cast-exact-closed): output must match Node.
// Positive: several accesses on one receiver share one type test; negative: the tag must not carry across reassignment, sibling branches, loop iterations or null / undefined receivers.
type P = { x: number; y: number };
type P3 = { x: number; y: number; z: number };
type Q = { y: number; x: number };

function touch(p: P, k: number): number {
  p.x = p.x + k;
  p.y = p.y - k;
  return p.x * 2 + p.y;
}
function merged(a: P, b: P, c: boolean): number {
  let p = a;
  const u = p.x + p.y;
  if (c) p = b;
  return u + p.x - p.y;
}
function branches(p: P, c: boolean): number {
  if (c) {
    return p.x + p.y;
  }
  return p.y - p.x + p.x;
}
function after(p: P, c: boolean): number {
  let n = 0;
  if (c) n += p.x + p.y;
  return n + p.x - p.y;
}
function loop(ps: P[]): number {
  let n = 0;
  for (let i = 0; i < ps.length; i++) {
    const p = ps[i]!;
    n += p.x + p.y;
    n += p.y - p.x;
  }
  return n;
}
function four(p: P, k: number): number {
  p.x = p.x + k;
  p.y = p.y - k;
  return p.x + p.y;
}

const a: P = { x: 1, y: 2 };
const b: Q = { y: 10, x: 20 };
const d: P3 = { x: 100, y: 200, z: 5 };
console.log(touch(a, 1), touch(b, 2), touch(d, 3), touch(a, 4));
console.log(merged(a, b, false), merged(a, b, true), merged(b, d, true), merged(d, a, true));
console.log(branches(a, true), branches(b, false), branches(d, true), branches(d, false));
console.log(after(a, true), after(b, false), after(d, true), after(b, true));
console.log(loop([a, b, d, a, d, b]));
for (const bad of [null, undefined]) {
  try {
    console.log(four(bad as unknown as P, 1));
  } catch (e) {
    console.log(e instanceof TypeError);
  }
}

// an invokem chain + field reads of the same receiver
class A {
  w: number;
  constructor(w: number) {
    this.w = w;
  }
  f(k: number): number {
    return this.w + k;
  }
}
class B {
  h: number;
  w: number;
  constructor(w: number) {
    this.h = 5;
    this.w = w;
  }
  f(k: number): number {
    return this.h * k;
  }
}
class C {
  s: string;
  w: number;
  constructor(w: number) {
    this.s = "c";
    this.w = w;
  }
  f(k: number): number {
    return this.w - k;
  }
}
type U = A | B | C;
function run(objs: U[], n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const o = objs[i % 6]!;
    s += o.f(i & 15) + o.w;
  }
  return s;
}
const objs: U[] = [];
for (let i = 0; i < 6; i++) objs.push(i % 3 === 0 ? new A(i) : i % 3 === 1 ? new B(i) : new C(i));
console.log(run(objs, 600));
try {
  console.log(run([null as unknown as U], 1));
} catch (e) {
  console.log(e instanceof TypeError);
}

// exact cast ladder: array elements of an abstract base, the leaf class set proven by TFA
abstract class Shape {
  a: number;
  constructor(a: number) {
    this.a = a;
  }
  abstract area(k: number): number;
}
class S0 extends Shape {
  area(k: number): number {
    return this.a * k + 1;
  }
}
class S1 extends Shape {
  b: number;
  constructor(a: number) {
    super(a);
    this.b = a + 3;
  }
  area(k: number): number {
    return this.a + this.b * k;
  }
}
class S3 extends S1 {
  override area(k: number): number {
    return this.b - this.a + k * 2;
  }
}
function runShapes(xs: Shape[], n: number): number {
  let s = 0;
  for (let i = 0; i < n; i++) {
    const o = xs[i & 3]!;
    s += o.area(i & 7) + o.a;
  }
  return s;
}
console.log(runShapes([new S0(1), new S1(2), new S0(3), new S1(4)], 100));
console.log(runShapes([new S0(1), new S3(2), new S1(3), new S3(4)], 100));
function maybe(xs: (Shape | null)[], i: number): number {
  const o = xs[i]!;
  return o.area(i) + o.a;
}
const xs: (Shape | null)[] = [new S0(1), null, new S1(2)];
for (let i = 0; i < 3; i++) {
  try {
    console.log(maybe(xs, i));
  } catch (e) {
    console.log(e instanceof TypeError);
  }
}
