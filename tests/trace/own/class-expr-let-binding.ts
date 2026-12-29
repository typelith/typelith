// Class expressions bound with `let` that are never reassigned: `new C()`,
// static methods called through the binding, stored as values, static private and generator methods.
let C = class {
  static count = 0;
  static #secret(): number { return 42; }
  static reveal(): number { return C.#secret() + C.count; }
  static *gen(n: number): Generator<number> { for (let i = 0; i < n; i++) yield i * 10; }
  static async later(x: number): Promise<number> { return x + 1; }
  value: number;
  constructor(v: number) { this.value = v; C.count++; }
  double(): number { return this.value * 2; }
};
const a = new C(3);
const b = new C(4);
console.log(a.double(), b.double(), C.count, C.reveal());
const ref = C.reveal;
console.log(ref());
console.log([...C.gen(3)]);
const g = C.gen;
console.log([...g(2)]);
C.later(1).then((v) => console.log("later", v));

let D = class Named {
  static make(): Named { return new Named("made"); }
  constructor(readonly tag: string) {}
};
console.log(D.make().tag, new D("direct").tag, new D("x") instanceof D);

function inFunction(): number {
  let Local = class {
    static seven(): number { return 7; }
    n = 5;
  };
  return new Local().n + Local.seven();
}
console.log(inFunction(), inFunction());

// extends a class bound by a let class expression
let Base = class {
  hello(): string { return "base"; }
};
class Derived extends Base {
  override hello(): string { return "derived+" + super.hello(); }
}
console.log(new Derived().hello());
