// @reflect members through computed-key Reflect (the same metadata as lith:managed): annotated fields, accessors,
// methods and statics behave as in JS, and the compiler keeps the declared types for them (an unknown caller / writer).
import { reflect } from "lith:reflect";

class Point {
  @reflect x = 1;
  @reflect y = 2;
  @reflect tag = 7; // never written by the program: without @reflect the summary would fold it
  @reflect kind: number | string = 0; // only numbers written by the program
  @reflect get norm(): number { return Math.sqrt(this.x * this.x + this.y * this.y); }
  @reflect set norm(v: number) {
    const n = this.norm;
    this.x = (this.x * v) / n;
    this.y = (this.y * v) / n;
  }
  @reflect add(a: number, b: number): number { return a + b + this.x; } // only int arguments at the call sites
  @reflect scale(f: number): number {
    this.x *= f;
    this.y *= f;
    return this.x + this.y;
  }
  @reflect static count = 0;
  @reflect static limit = 7; // never written by the program
  @reflect static make(a: number, b: number): Point {
    Point.count++;
    const p = new Point();
    p.x = a;
    p.y = b;
    return p;
  }
  @reflect static get total(): number { return Point.count * 10 + Point.limit; }
}

class P3 extends Point {
  @reflect z = 3;
  override scale(f: number): number { // inherits @reflect
    this.z *= f;
    return super.scale(f) + this.z;
  }
}

function tryIt(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "threw", (e as Error).name);
  }
}

const keys = ["x", "y", "tag", "kind", "norm", "add", "scale", "z", "missing"];
const key = (i: number): string => keys[i] as string;
const p = new Point();
const q = new P3();
console.log(p.add(1, 2), p.add(3, 4), q.add(5, 6), p.tag, p.kind);

for (let i = 0; i < keys.length; i++) tryIt("get " + key(i), () => typeof Reflect.get<unknown>(p, key(i)));
tryIt("get x", () => Reflect.get<number>(p, key(0)));
tryIt("set x", () => [Reflect.set(p, key(0), 3), p.x]);
tryIt("set tag", () => [Reflect.set(p, key(2), 8), p.tag]);
tryIt("set kind", () => [Reflect.set(p, key(3), "k"), typeof p.kind, p.kind]);
tryIt("get norm", () => Math.round(Reflect.get<number>(p, key(4)) * 1000));
tryIt("set norm", () => [Reflect.set(p, key(4), 10), Math.round(p.norm)]);
tryIt("q.z", () => [Reflect.get<number>(q, key(7)), Reflect.set(q, key(7), 30), q.z]);
tryIt("has", () => [Reflect.has(p, key(0)), Reflect.has(p, key(4)), Reflect.has(p, key(6)), Reflect.has(p, key(8))]);

// statics through the class value
const C: unknown = Point;
const skeys = ["count", "limit", "make", "total"];
const skey = (i: number): string => skeys[i] as string;
tryIt("static count", () => Reflect.get<number>(C, skey(0)));
const make = Reflect.get<unknown>(C, skey(2));
tryIt("static make", () => {
  const r = Reflect.apply<Point>(make, undefined, [4.5, 6]);
  return [r.x, r.y, Point.count];
});
tryIt("set limit", () => [Reflect.set(C, skey(1), 9), Point.limit, Point.total]);
tryIt("set count", () => [Reflect.set(C, skey(0), 5), Point.count, Reflect.get<number>(C, skey(3))]);
tryIt("static has", () => [Reflect.has(C, skey(0)), Reflect.has(C, skey(2)), Reflect.has(C, "nope")]);
console.log(p.add(1, 2), p.tag, Point.total);

// a key that is not ASCII (a UTF-16 string in the runtime)
class Größe {
  @reflect "maß" = 3;
}
const g = new Größe();
const mass = ["maß", "mass"];
tryIt("utf16 key", () => [Reflect.get<number>(g, mass[0] as string), Reflect.set(g, mass[0] as string, 4), g["maß"], Reflect.has(g, mass[1] as string)]);
