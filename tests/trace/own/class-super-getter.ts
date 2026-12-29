// fuzz R1 (docs/evidence/fuzz-20261029): `super.x` outside a call reads the base class's getter with `this` as the
// receiver (methods, arrows, constructors, deeper chains), and in static methods the base's static getter / field.
class A {
  protected v: number = 1;
  get k(): number { return this.v; }
  get name(): string { return "A"; }
  static s: number = 5;
  static get sg(): string { return "A.sg:" + String(this.s); }
}
class B extends A {
  override get k(): number { return super.k + 10; }
  override get name(): string { return "B<" + super.name + ">"; }
  twice(): number { return super.k * 2; }
  later(): () => number {
    return (): number => super.k + 100;
  }
  static override s: number = 6;
  static override get sg(): string { return "B." + super.sg; }
  static sfield(): number { return super.s; }
}
class C extends B {
  constructor() {
    super();
    this.v = 3;
    console.log("ctor", super.k, super.name);
  }
  override get k(): number { return super.k + 1000; }
  static override s: number = 7;
}
const b = new B();
console.log(b.k, b.name, b.twice(), b.later()());
const c = new C();
console.log(c.k, c.name, c.twice(), c.later()());
console.log(A.sg, B.sg, C.sg, B.sfield(), C.sfield());
// the reduced program
class R { get k(): number { return 1; } }
class S extends R { override get k(): number { return super.k + 10; } }
console.log(new S().k);
// generator and async methods (the body runs in a lifted resume function)
class G extends R {
  async am(): Promise<number> { await null; return super.k + 5; }
  *g(): Generator<number> { yield super.k; yield super.k * 3; }
}
const g = new G();
console.log([...g.g()].join(","));
g.am().then((v: number) => console.log("async", v));
