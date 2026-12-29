// g08: a static member and an instance member of the same name in one class are two different members
// (three.js Triangle: static getNormal(a, b, c, target) next to getNormal(target)).
class V {
  x = 0;
  set(x: number): V { this.x = x; return this; }
}
const _v0 = new V();

// static method first, instance method second (different signatures)
class T {
  a: V = new V();
  static getNormal(a: V, target: V): V { _v0.set(a.x + 1); return target.set(_v0.x); }
  getNormal(target: V): V { return T.getNormal(this.a, target); }
}
console.log(new T().getNormal(new V()).x);
console.log(T.getNormal(new V().set(4), new V()).x);

// instance method first
class U {
  k = 10;
  area(): number { return U.area(this.k, 2); }
  static area(a: number, b: number): number { return a * b; }
}
console.log(new U().area(), U.area(3, 4));

// overloads on the instance side, a static method of the same name with a body before them
class O {
  static pick(a: string, b: string, c: string): string { return a + b + c; }
  pick(a: number): string;
  pick(a: string): string;
  pick(a: number | string): string { return "i:" + a; }
}
console.log(new O().pick(1), new O().pick("s"), O.pick("a", "b", "c"));

// static field / instance method, static method / instance field, static field / instance field
class F {
  static count: number = 7;
  count(): number { return F.count + 1; }
  static label(): string { return "static-label"; }
  label: string = "inst-label";
  static tag: string = "st";
  tag: string = "it";
}
const f = new F();
console.log(f.count(), F.count, f.label, F.label(), f.tag, F.tag);
F.count = 20;
F.tag = "st2";
f.tag = "it2";
console.log(f.count(), F.count, f.tag, F.tag);

// accessors
class A {
  private v = 3;
  static get size(): number { return 100; }
  get size(): number { return this.v; }
  set size(n: number) { this.v = n; }
  static value(): number { return -1; }
  get value(): number { return this.v * 2; }
  static get name2(): string { return "S"; }
  name2(): string { return "I"; }
}
const a = new A();
a.size = 5;
console.log(a.size, A.size, a.value, A.value(), a.name2(), A.name2);

// inheritance: a subclass's static named like the base's instance member and the other way round
class Base {
  id = 1;
  describe(): string { return "Base#describe:" + this.id; }
  static make(n: number): Base { const b = new Base(); b.id = n; return b; }
  static who(): string { return "Base.who"; }
}
class Derived extends Base {
  static describe(b: Base, prefix: string): string { return prefix + b.describe(); }
  make(): string { return "Derived#make:" + Derived.make(9).id; }
  who(extra: string): string { return "Derived#who:" + extra + ":" + Derived.who(); }
}
const d = new Derived();
console.log(d.describe(), Derived.describe(d, ">"), d.make(), d.who("x"), Derived.who());
const asBase: Base = d;
console.log(asBase.describe());

// an instance override next to a static of the same name, called through the base type
class Shape {
  area(): number { return 0; }
  static area(s: Shape): number { return s.area() * 2; }
}
class Sq extends Shape {
  constructor(public s: number) { super(); }
  override area(): number { return this.s * this.s; }
  static override area(s: Shape): number { return super.area(s) + 1; }
}
const shapes: Shape[] = [new Shape(), new Sq(3)];
for (const s of shapes) console.log(s.area(), Shape.area(s), Sq.area(s));

// `this` in a static method called through a subclass, with an instance method of the same name
class P {
  static tagOf(): string { return "P"; }
  static create(): string { return "create:" + this.tagOf(); }
  create(): string { return "inst-create"; }
}
class Q extends P {
  static override tagOf(): string { return "Q"; }
}
console.log(P.create(), Q.create(), new Q().create());

// through an interface, and as a method value
interface HasNormal { getNormal(target: V): V; }
const h: HasNormal = new T();
console.log(h.getNormal(new V()).x);
const sfn = T.getNormal;
console.log(sfn(new V().set(40), new V()).x);
const t2 = new T();
const ifn = (target: V): V => t2.getNormal(target);
console.log(ifn(new V()).x);

// the class as a value
const K = Derived;
console.log(K.describe(new K(), "#"), K.who(), new K().who("y"));
function useClass(C: typeof Base): string { return C.who() + "/" + C.make(3).describe(); }
console.log(useClass(Base), useClass(Derived));

// generic class
class G<X> {
  constructor(public v: X) {}
  static of<Y>(v: Y): G<Y> { return new G<Y>(v); }
  of(): X { return this.v; }
}
console.log(G.of("gs").of(), G.of(12).of());

// The class value exposes its own initialized field and method to reflection.
class Counter {
  static value = 8;
  value = 3;
  static read(): number { return Counter.value; }
  read(): number { return this.value; }
}
const readCounter = Counter.read;
const counter = new Counter();
const counterKeys = ["value", "read", "missing"];
console.log(readCounter(), counter.read());
for (const key of counterKeys) console.log(key, Reflect.has(Counter, key));
