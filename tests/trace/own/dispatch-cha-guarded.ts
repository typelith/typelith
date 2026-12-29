// CHA devirtualization by selector: GUARDED / CHAIN and the dispatch fallback on interface / shape / unknown receivers.
// A failed guard (a value converted through as that is not among the candidates) must go through the dispatch table, with the same result as V8.

interface Point {
  x: number;
  y: number;
}

// only one class implements Area: GUARDED
interface Area {
  area(): number;
  readonly label: string;
}
class Rect implements Area {
  constructor(public w: number, public h: number) {}
  area(): number {
    return this.w * this.h;
  }
  get label(): string {
    return "rect " + this.w + "x" + this.h;
  }
}
function totalArea(xs: Area[]): number {
  let s = 0;
  for (const a of xs) s += a.area();
  return s;
}
console.log(totalArea([new Rect(2, 3), new Rect(1.5, 4)]), new Rect(1, 2).label);

// several shapes and classes flow into one interface parameter: CHAIN (shape + class, f64 fields read and written directly)
class P3 {
  z = 0;
  constructor(public x: number, public y: number) {}
}
class PolarPoint {
  constructor(private r: number, private t: number) {}
  get x(): number {
    return Math.round(this.r * Math.cos(this.t) * 1000) / 1000;
  }
  set x(v: number) {
    this.r = v;
  }
  get y(): number {
    return Math.round(this.r * Math.sin(this.t) * 1000) / 1000;
  }
}
function norm1(p: Point): number {
  return Math.abs(p.x) + Math.abs(p.y);
}
function shift(p: Point, d: number): Point {
  p.x = p.x + d;
  return p;
}
const pts: Point[] = [{ x: 1, y: 2 }, new P3(3, -4), { x: -5, y: 6 }, new PolarPoint(2, 0)];
for (const p of pts) console.log(norm1(p), norm1(shift(p, 0.5)));

// a value missing a member converted through as, after the guard fails: the typed read throws TypeError at the check, see guard-fail-missing.ts

// an object literal with extra members (another shape) flowing into Point
const wide = { x: 10, y: 20, z: 30 };
console.log(norm1(wide), shift(wide, 1).x, wide.z);

// methods read as values (this not bound), function-typed fields called as methods
interface Greeter {
  greet(n: string): string;
}
class Hello implements Greeter {
  greet(n: string): string {
    return "hello " + n;
  }
}
const lit: Greeter = { greet: (n: string): string => "hi " + n };
const gs: Greeter[] = [new Hello(), lit];
for (const g of gs) console.log(g.greet("ts"));

// more than 4 implementations: DISPATCH
interface Named {
  name(): string;
}
class N1 { name(): string { return "n1"; } }
class N2 { name(): string { return "n2"; } }
class N3 { name(): string { return "n3"; } }
class N4 { name(): string { return "n4"; } }
class N5 { name(): string { return "n5"; } }
const ns: Named[] = [new N1(), new N2(), new N3(), new N4(), new N5()];
let all = "";
for (const n of ns) all += n.name();
console.log(all);

// an unknown receiver through a structural view: length of arrays / strings
function len(o: { length: number }): number {
  return o.length;
}
console.log(len([1, 2, 3]), len("abcd"), len({ length: 42 }));

// a class with an inconsistent subtree (the subclass overrides but is not instantiated): exact descriptor check
class Base0 {
  v(): number {
    return 1;
  }
}
class Over0 extends Base0 {
  override v(): number {
    return 2;
  }
}
interface HasV {
  v(): number;
}
function callV(h: HasV): number {
  return h.v();
}
const b0 = new Base0();
console.log(callV(b0), b0.v());
