// @deviation: #28 — Reflect with a computed key: only plain data fields are readable on any class member; writing a field, calling an accessor and taking a method need @reflect (lith:reflect), otherwise TypeError (V8JS reads / writes / calls them), and a write to a @reflect member is checked against its declared type (TypeError; V8JS stores anything), also for a readonly field (TypeError; V8JS writes it). Static members through a class value follow the same rule.
import { reflect } from "lith:reflect";

class Q {
  x = 1;
  @reflect readonly r = 5;
  @reflect n = 1;
  @reflect s: string | null = "a";
  get g(): number { return this.x; }
  m(a: number, b: number): number { return a + b; } // only int arguments: an int32 signature, no generic entry
  @reflect m2(a: number, b: number): number { return a + b; }
  static k = 3;
  @reflect static readonly kr = 4;
}

function tryIt(label: string, f: () => unknown): void {
  try {
    console.log(label, f());
  } catch (e) {
    console.log(label, "threw", (e as Error).name);
  }
}

const names = ["x", "r", "n", "s", "g", "m", "m2", "k", "kr"];
const key = (i: number): string => names[i] as string;
const q = new Q();
console.log(q.m(1, 2), q.m(3, 4), q.m2(5, 6), q.g, Q.k);
tryIt("get x", () => Reflect.get<number>(q, key(0)));
tryIt("set x", () => Reflect.set(q, key(0), 2));
tryIt("get r", () => Reflect.get<number>(q, key(1)));
tryIt("set r", () => Reflect.set(q, key(1), 6));
tryIt("set n string", () => Reflect.set(q, key(2), "one"));
tryIt("set n", () => [Reflect.set(q, key(2), 1.5), q.n]);
tryIt("set s null", () => [Reflect.set(q, key(3), null), q.s]);
tryIt("set s number", () => Reflect.set(q, key(3), 5));
tryIt("get g", () => Reflect.get<number>(q, key(4)));
tryIt("get m", () => typeof Reflect.get<unknown>(q, key(5)));
tryIt("has", () => [Reflect.has(q, key(0)), Reflect.has(q, key(4)), Reflect.has(q, key(5))]);
const C: unknown = Q;
tryIt("static get k", () => Reflect.get<number>(C, key(7)));
tryIt("static set k", () => Reflect.set(C, key(7), 1));
tryIt("static get kr", () => Reflect.get<number>(C, key(8)));
tryIt("static set kr", () => Reflect.set(C, key(8), 1));
tryIt("static has", () => [Reflect.has(C, key(7)), Reflect.has(C, key(8))]);
const lit: unknown = { a: 1 };
const la = names[0] === "x" ? "a" : "b";
tryIt("literal get", () => Reflect.get<number>(lit, la));
tryIt("literal set", () => Reflect.set(lit, la, 2));
