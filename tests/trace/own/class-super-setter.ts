// `super.x = v` calls the base class's setter on `this` (it used to be TSS8001 "expression SuperKeyword"). The
// assignment's value is the assigned value; `super.x op= v` and `super.x++` call the base getter, then its setter.
// Setter-only bases, getter + setter, a chain of three classes, arrows inside methods, static accessors.

// setter only: the base declares just `set`
class Log {
  protected lines: string[] = [];
  set entry(s: string) { this.lines.push("[" + s + "]"); }
  dump(): string { return this.lines.join(""); }
}
class TimedLog extends Log {
  private t: number = 0;
  override set entry(s: string) { this.t++; super.entry = this.t + ":" + s; }
  add(s: string): string { return super.entry = s + "!"; } // the value of the assignment
}
const lg = new TimedLog();
lg.entry = "a";
lg.entry = "b";
console.log(lg.add("c"), lg.dump());

// getter + setter, the example from the report
class A {
  private b: number = 1;
  get v(): number { return this.b; }
  set v(x: number) { this.b = x; }
}
class B extends A {
  override get v(): number { return super.v + 1; }
  override set v(x: number) { super.v = x * 3; }
  bump(): number { super.v += 10; return super.v; }
  inc(): number { const old = super.v++; return old * 100 + super.v; }
  pre(): number { return ++super.v; }
  later(): (n: number) => number { return (n: number): number => (super.v = n) + super.v; }
  chain(n: number): number { const r = super.v = super.v * 2 + n; return r; }
}
const o = new B();
o.v = 2;
console.log(o.v);
console.log(o.bump(), o.v);
console.log(o.inc(), o.pre(), o.v);
console.log(o.later()(5), o.v);
console.log(o.chain(1), o.v);

// a chain of three classes: each setter goes to the next base up; S (no own w) writes through R, R through Q, Q through P
class P {
  protected hist: number[] = [];
  private _w: number = 0;
  get w(): number { return this._w; }
  set w(x: number) { this.hist.push(x); this._w = x; }
  get h(): string { return this.hist.join(","); }
}
class Q extends P {
  override set w(x: number) { super.w = x + 1; }
  override get w(): number { return super.w * 10; }
}
class R extends Q {
  override set w(x: number) { super.w = x * 2; }
  override get w(): number { return super.w + 0.5; }
  twice(x: number): number { super.w = x; super.w *= 2; return super.w; }
}
const r = new R();
r.w = 3;
console.log(r.w, r.h);
console.log(r.twice(4), r.w, r.h);
class S extends R {
  skip(x: number): number { return super.w = x; }
}
const s = new S();
console.log(s.skip(7), s.w, s.h);

// string accessors and compound concatenation
class T1 {
  private _s: string = "";
  get s(): string { return this._s; }
  set s(x: string) { this._s = x.slice(0, 12); }
}
class T2 extends T1 {
  push(x: string): string { super.s += x; return super.s; }
}
const t2 = new T2();
t2.push("ab");
console.log(t2.push("cdefghijklmnop"), t2.s);

// static accessors through super
class SA {
  static _n: number = 1;
  static get n(): number { return SA._n; }
  static set n(x: number) { SA._n = x; }
}
class SB extends SA {
  static put(x: number): number { const v = (super.n = x + 1); super.n += 100; return v * 1000 + super.n; }
}
console.log(SB.put(4), SA.n);

// a generic base class: the setter's parameter is the erased T, the constructor writes through super too
class G<T> {
  private _v: T;
  constructor(v: T) { this._v = v; }
  get v(): T { return this._v; }
  set v(x: T) { this._v = x; }
}
class H extends G<number> {
  constructor() { super(1); super.v = 40; super.v++; }
  override get v(): number { return super.v; }
  override set v(x: number) { super.v = x + 1; super.v *= 2; }
}
const h = new H();
console.log(h.v);
h.v = 3;
console.log(h.v);
class GS extends G<string> {
  add(s: string): string { return (super.v += s) + "|" + (super.v = "z"); }
}
const gs = new GS("a");
console.log(gs.add("b"), gs.v);
