// The fast free path computes the block size from the object itself (class instances by type, strings by length, capture boxes 16 bytes, no page header read); closures and capture boxes take the fast path too.
// Here objects of many sizes die in bulk and blocks are reused: classes with 0 / 1 / 2 / many fields (reference and numeric slots mixed), classes whose field count crosses a 16-byte size class,
// ASCII and UTF-16 strings whose length crosses 16-byte classes, closures with 0 / 1 / several captures (a mutable number and a mutable object: two kinds of box), closures capturing closures,
// whole structures dying together (cascading free), dead structures holding subobjects still referenced from the stack. A wrong block size aborts under LITH_GC=stress / LITH_GC=verify;
// in release a wrong free list makes later allocations overwrite each other and the checksums are wrong.

class Empty {}
class One {
  a: number;
  constructor(a: number) {
    this.a = a;
  }
}
class Two {
  l: Two | null;
  r: Two | null;
  constructor(l: Two | null, r: Two | null) {
    this.l = l;
    this.r = r;
  }
}
class Mixed {
  n: number;
  s: string;
  o: One | null;
  m: number;
  t: string | null;
  constructor(n: number, s: string, o: One | null) {
    this.n = n;
    this.s = s;
    this.o = o;
    this.m = n * 2;
    this.t = n % 3 === 0 ? s + "!" : null;
  }
}
class Wide {
  f0 = 0; f1 = 1; f2 = 2; f3 = 3; f4 = 4; f5 = 5; f6 = 6; f7 = 7; f8 = 8; f9 = 9;
  g0: string = "g"; g1: One | null = null; g2: number[] = [];
  sum(): number {
    return this.f0 + this.f1 + this.f2 + this.f3 + this.f4 + this.f5 + this.f6 + this.f7 + this.f8 + this.f9 + this.g0.length + this.g2.length;
  }
}

function tree(d: number): Two {
  return d === 0 ? new Two(null, null) : new Two(tree(d - 1), tree(d - 1));
}
function count(t: Two | null): number {
  return t === null ? 0 : 1 + count(t.l) + count(t.r);
}

let check = 0;
const keep: unknown[] = [];

// class instances: various sizes, half kept a while before being dropped
for (let i = 0; i < 20000; i++) {
  const e = new Empty();
  const o = new One(i);
  const m = new Mixed(i, "s" + (i % 97), i % 2 === 0 ? o : null);
  const w = new Wide();
  w.g1 = o;
  w.g2.push(i, i + 1);
  check = (check + o.a + m.m + (m.t === null ? 0 : m.t.length) + w.sum()) % 1000000007;
  if (i % 7 === 0) keep.push(m, e);
  if (keep.length > 64) keep.length = 0;
}
console.log("classes", check);

// strings: ASCII and UTF-16 of length 0–40 (crossing every 16-byte class), dropped after concatenation and slicing
const units = ["a", "bc", "é", "中", "xyz0123456789"];
for (let i = 0; i < 20000; i++) {
  let s = "";
  const n = i % 41;
  for (let k = 0; k < n; k++) s += units[(i + k) % units.length]![0];
  const t = s.slice(1, 1 + (i % 17));
  const u = t + s;
  check = (check + s.length * 3 + t.length + u.length + (u.length > 0 ? u.charCodeAt(u.length - 1) : 0)) % 1000000007;
  if (i % 11 === 0) keep.push(u);
  if (keep.length > 64) keep.length = 0;
}
console.log("strings", check);

// closures: 0 / 1 / several captures; capturing a mutable number (number box), a mutable object (Value box), closures capturing closures
function make(i: number): () => number {
  let c = i; // mutable: number box
  let o: One = new One(i); // mutable: Value box
  const label = "k" + (i % 13);
  const inc = (): number => {
    c++;
    o = new One(o.a + c);
    return o.a + label.length;
  };
  const twice = (): number => inc() + inc();
  return i % 2 === 0 ? twice : inc;
}
const noCapture = (x: number): number => x * 2;
for (let i = 0; i < 20000; i++) {
  const f = make(i);
  const g = (): number => f() + noCapture(i);
  check = (check + g() + (i % 5 === 0 ? g() : 0)) % 1000000007;
  if (i % 13 === 0) keep.push(g);
  if (keep.length > 64) keep.length = 0;
}
console.log("closures", check);

// whole structures die together; sometimes a subtree is held on the stack first
for (let i = 0; i < 300; i++) {
  const t = tree(i % 9);
  const left = i % 3 === 0 ? t.l : null;
  check = (check + count(t)) % 1000000007;
  if (left !== null) check = (check + count(left) * 7) % 1000000007;
}
console.log("trees", check);

// an array holding freshly built objects, dropped as a whole
for (let i = 0; i < 2000; i++) {
  const xs: Mixed[] = [];
  for (let k = 0; k < (i % 23); k++) xs.push(new Mixed(k, "m" + k, new One(k)));
  let s = 0;
  for (const x of xs) s += x.n + x.s.length + (x.o === null ? 0 : x.o.a);
  check = (check + s) % 1000000007;
}
console.log("arrays", check, keep.length);
