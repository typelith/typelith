// `o.m.length` and `o.m.name` read the method the object has: the path to it is evaluated, and an override counts.
class C { m(x: number) { return x; } }
class D extends C { override m(x = 1) { return x; } }
class Holder { get item() { console.log("get"); return new C(); } }
const h = new Holder();
console.log(h.item.m.length);
console.log(h.item.m.name);
function arity(c: C) { return c.m.length; }
console.log(arity(new C()), arity(new D()));
class Broken { get item(): C { throw new Error("getter ran"); } }
try { console.log(new Broken().item.m.length); } catch (e) { console.log((e as Error).message); }
class A { who(a: number, b: number) { return a + b; } static make(a: number) { return a; } }
console.log(new A().who.name, new A().who.length, A.make.name, A.make.length);
class Private {
  #m(n: number) { return n; }
  static #s(a: number, b: number) { return a + b; }
  size() { return this.#m.length + Private.#s.length; }
}
if (new Private().size() !== 3) throw new Error("private method arity");
export {};
