// What the checker infers for unions without a class beside a stranger of its shape. A type that differs from the one named here does
// not compile.
type Exact<P, Q> = (<T>() => T extends P ? 1 : 2) extends (<T>() => T extends Q ? 1 : 2) ? true : false;
interface Named { name: string }
interface Aged extends Named { age: number }
interface Twin { name: string }
class Base { id = 1; }
class Sub extends Base { extra = 2; }
class Same extends Base {}
const yes = Math.max(1, 2) > 1;
const named: Named = { name: "n" }, aged: Aged = { name: "a", age: 3 }, twin: Twin = { name: "t" };

// A conditional expression.
const c1 = yes ? named : aged;
const t1: Exact<typeof c1, Named> = true;
const c2 = yes ? new Base() : new Sub();
const t2: Exact<typeof c2, Base> = true;
const c3 = yes ? new Same() : new Base();
const t3: Exact<typeof c3, Base> = true;
const c4 = yes ? 1 : "s";
const t4: Exact<typeof c4, 1 | "s"> = true;
const c5 = yes ? null : named;
const t5: Exact<typeof c5, Named | null> = true;
// An instance is still a value of an interface of its shape.
interface HasId { id: number }
const hasId: HasId = { id: 5 };
class Wide { id = 6; more = "m"; }
const c6 = yes ? new Wide() : hasId;
const t6: Exact<typeof c6, HasId> = true;
console.log(t1, t2, t3, t4, t5, t6, c1.name, c2.id, c3.id, c4, c5, c6.id);

// Array literals.
const a1 = [1, 2, 3];
const u1: Exact<typeof a1, number[]> = true;
const a2 = [1, "s", null];
const u2: Exact<typeof a2, (number | string | null)[]> = true;
const a3 = [new Sub(), new Base(), new Same()];
const u3: Exact<typeof a3, Base[]> = true;
const a4 = [aged, named];
const u4: Exact<typeof a4, Named[]> = true;
const a5 = [new Wide(), hasId];
const u5: Exact<typeof a5, HasId[]> = true;
const a6 = [() => 1, () => 2];
const u6: Exact<typeof a6, (() => number)[]> = true;
console.log(u1, u2, u3, u4, u5, u6, a1.length, a2, a3.map((b) => b.id), a4.map((n) => n.name), a5.map((h) => h.id), a6.map((f) => f()));

// Results of functions.
function f1(k: number) { if (k > 1) return named; if (k > 0) return aged; return twin.name === "t" ? null : aged; }
const v1: Exact<ReturnType<typeof f1>, Named | null> = true;
function f2(k: number) { return k > 0 ? new Sub() : k < 0 ? new Same() : new Base(); }
const v2: Exact<ReturnType<typeof f2>, Base> = true;
function* g() { yield new Sub(); yield new Base(); }
const v3: Exact<ReturnType<typeof g>, Generator<Base, void, unknown>> = true;
console.log(v1, v2, v3, f1(1)?.name, f1(0), f2(1).id, [...g()].length);

// The best common type of a type parameter.
function same<T>(a: T, b: T): T { return yes ? a : b; }
const s1 = same(new Sub(), new Base()), w1: Exact<typeof s1, Base> = true;
const s2 = same(aged, named), w2: Exact<typeof s2, Named> = true;
const s3 = same([new Base()], [new Sub()]), w3: Exact<typeof s3, Base[]> = true;
console.log(w1, w2, w3, s1.id, s2.name, s3.length);

// Narrowing.
function narrow(o: Base | Named | string): string {
  if (typeof o === "string") { const n: Exact<typeof o, string> = true; return `string ${n}`; }
  if (o instanceof Base) { const n: Exact<typeof o, Base> = true; return `Base ${n}`; }
  const n: Exact<typeof o, Named> = true;
  return `Named ${n}`;
}
console.log(narrow("s"), narrow(new Sub()), narrow(named));
