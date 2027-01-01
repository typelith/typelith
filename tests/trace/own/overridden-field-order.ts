// A field that a class below declares again keeps the place where the property was made first, also among the keys of an error,
// whose `name` becomes an own property only when something stores it.
const keys = (...made: object[]): string => made.map((o) => Object.keys(o).join()).join(" | ");

// `name` is stored by a constructor
class Stores extends Error { code = 7; constructor(text?: string) { super(text); this.name = "Stores"; } }
class StoresBelow extends Stores { override code = 8; deep = 2; }
class StoresDeep extends StoresBelow { override deep = 3; override code = 9; last = 0; }
console.log(keys(new Stores(), new StoresBelow(), new StoresDeep("text")));

// ... or declared, before and behind the other fields
class Behind extends Error { code = 7; more = 1; override name = "Behind"; }
class BehindBelow extends Behind { override more = 3; override code = 8; own = 1; }
class First extends Error { override name = "First"; code = 7; }
class FirstBelow extends First { override code = 8; override name = "FirstBelow"; own = 1; }
console.log(keys(new Behind(), new BehindBelow(), new First(), new FirstBelow()));

// ... in the middle of the chain, or by nobody, or from outside
class Plain extends Error { code = 7; }
class Middle extends Plain { override code = 8; mid = 1; constructor() { super(); this.name = "Middle"; } }
class MiddleBelow extends Middle { override mid = 2; override code = 9; end = 1; }
class PlainBelow extends Plain { override code = 8; end = 1; }
const outside = new PlainBelow();
console.log(keys(new Middle(), new MiddleBelow(), new PlainBelow()));
outside.name = "outside";
console.log(keys(outside), JSON.stringify(outside), JSON.stringify(new MiddleBelow()));

// `declare` makes no property, so the first real field does
class Says extends Error { declare code: number; early = 1; constructor() { super(); this.name = "Says"; } }
class SaysBelow extends Says { override code = 8; late = 1; }
class Narrows extends Stores { declare code: 7; deep = 1; }
console.log(keys(new Says(), new SaysBelow(), new Narrows()));

// Properties of parameters, and `message` that is declared only for its type
class Takes extends Error { declare message: string; more = 1; constructor(public code: number, text?: string) { super(text); this.name = "Takes"; } }
class TakesBelow extends Takes { override more = 2; end = 1; constructor(public override code: number, readonly own: string) { super(1, own); } }
class Later extends Error { more = 1; constructor(text: string, public code = 2) { super(text); this.name = "Later"; } last = 3; }
console.log(keys(new Later("t")));
console.log(keys(new Takes(1), new Takes(1, "t"), new TakesBelow(2, "t")), Object.getOwnPropertyNames(new TakesBelow(2, "t")).filter((k) => k !== "stack").join());

// Accessors are not own properties, with private fields beside them
class Access extends Error {
  #count = 1; code = 7;
  constructor() { super(); this.name = "Access"; }
  get count(): number { return this.#count; }
  set count(n: number) { this.#count = n; }
}
class AccessBelow extends Access { #count = 5; override code = 8; own = this.#count; override get count(): number { return super.count + this.#count; } }
const access = new AccessBelow();
console.log(keys(new Access(), access), access.count, "count" in access, Object.hasOwn(access, "count"));

// Without an error in the chain
class A { a = 1; b: string | undefined; c = "c"; }
class B extends A { override c = "b"; override b = "b"; d = 1; }
class C extends B { override d = 2; override a = 3; e = 1; }
class D { declare x: number; y = 1; #z = 1; get z(): number { return this.#z; } }
class E extends D { override x = 1; override y = 2; w = 1; override get z(): number { return 5; } }
console.log(keys(new A(), new B(), new C(), new D(), new E()), JSON.stringify(new C()), Object.entries(new E()).join(";"));
export {};
