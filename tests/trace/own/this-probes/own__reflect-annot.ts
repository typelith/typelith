// The dynamic-`this` probes split out of reflect-annot.ts (methods read through Reflect.get and applied with a receiver);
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
const add = Reflect.get<unknown>(p, key(5));
tryIt("apply add ints", () => Reflect.apply<number>(add, p, [1, 2]));
tryIt("apply add fractions", () => Math.round(Reflect.apply<number>(add, p, [1.5, 2.25]) * 100));
tryIt("apply add big", () => Reflect.apply<number>(add, p, [2147483647, 2147483647]) - p.x);
tryIt("apply scale on P3", () => Reflect.apply<number>(Reflect.get<unknown>(q, key(6)), q, [2]));
