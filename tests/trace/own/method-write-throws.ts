// @deviation: #74 — a write over a method throws a TypeError; JavaScript replaces the method
type Now = { now: () => number };
function put(o: Now): void { o.now = () => 42; }
function tried(name: string, f: () => unknown): void {
  try { console.log(name, f()); } catch (e) { console.log(name, e instanceof TypeError ? "TypeError" : "other"); }
}
class A {
  static now(): number { return 1; }
  static direct(): number { return A.now(); }
  now(): number { return 2; }
}
const key: string = ["n", "ow"].join("");
tried("alias", () => { const o: Now = A; o.now = () => 42; });
tried("parameter", () => put(A));
tried("cast", () => { (A as Now).now = () => 42; });
tried("Reflect.set", () => Reflect.set(A, "now", () => 42));
tried("Reflect.set, computed", () => Reflect.set(A, key, () => 42));
tried("Object.assign", () => { const o: Now = A; Object.assign(o, { now: () => 42 }); });
tried("instance", () => put(new A()));
tried("instance, computed", () => { (new A() as unknown as Record<string, unknown>)[key] = () => 42; });
console.log(A.now(), A.direct(), new A().now());
// The class that declares the method is the one that is protected, also when it overrides another.
class B extends A { static override now(): number { return 3; } }
tried("override", () => put(B));
console.log(A.now(), B.now());
// A field that holds a function is data.
class C { static now: () => number = () => 1; now: () => number = () => 2; }
put(C);
const c = new C();
put(c);
console.log(C.now(), c.now());
