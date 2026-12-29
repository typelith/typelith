import { reflect } from "lith:reflect";

class Base {
  n = 2;
  @reflect get doubled(): number { return this.n * 2; }
  @reflect get pair(): number { return this.n; }
  @reflect set pair(v: number) { this.n = v; }
  @reflect accessor cell = 3;
  @reflect method(): number { return this.n; }

  static n = 5;
  @reflect static get doubled(): number { return this.n * 2; }
  @reflect static get pair(): number { return this.n; }
  @reflect static set pair(v: number) { this.n = v; }
  @reflect static accessor cell = 6;
  @reflect static method(): number { return this.n; }
}
class Child extends Base {}

type Bag = Record<string, unknown>;
function optional(o: Bag | null, k: string): unknown { return o?.[k]; }
function probe(target: object, k: string): void {
  const o = target as Bag;
  console.log(k, o[k], optional(o, k), Reflect.get<unknown>(o, k), Reflect.has(o, k));
  if (k === "pair" || k === "cell") {
    o[k] = 11;
    console.log(Reflect.get<unknown>(o, k), Reflect.set(o, k, 12), o[k]);
  }
}
function run(target: object, m: string): void {
  for (const k of ["doubled", "pair", "cell", "absent"]) probe(target, k);
  console.log(typeof (target as Bag)[m], typeof Reflect.get<unknown>(target, m));
}
run(new Base(), "method");
run(new Child(), "method");
run(Base, "method");
run(Child, "method");
console.log(optional(null, "pair"));
