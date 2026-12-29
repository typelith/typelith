// this in static members (resolved to the declaring class), super calling base static methods / accessors, static fields, new this(…)
class Base {
  static n = 1;
  static #sec = 7;
  static make(k: number): number { return k * 2; }
  static get g(): number { return this.n + 1; }
}
class A extends Base {
  static override make(n: number): number { return super.make(n) + 1; }
  static sg(): number { return super.g; }
}
class P {
  v: number;
  constructor(v: number) { this.v = v; }
  static count = 0;
  static create(v: number): P { this.count++; return new this(v); }
}
console.log(A.make(5), A.sg());
console.log(P.create(3).v, P.create(4).v, P.count);
