// Taking class methods as values: one `.rodata` static closure per implementation (one implementation is always the same value); non-final classes take the
// most derived implementation by run-time type_id; the closure entry of a method using `this` checks the receiver (a bare call throws TypeError, as V8 does), one not using `this` does not;
// `.call / .apply / .bind` with a receiver of the same type; this of `function (this: T)`.
function isTypeError(e: unknown): boolean {
  const s = "" + e;
  const t = "TypeError";
  for (let i = 0; i < t.length; i++) if (s.charCodeAt(i) !== t.charCodeAt(i)) return false;
  return true;
}
interface Shape {
  area(): number;
  name(): string;
}
class Sq implements Shape {
  side: number;
  constructor(side: number) { this.side = side; }
  area(): number { return this.side * this.side; }
  name(): string { return "sq"; }
}
class Big extends Sq {
  override area(): number { return this.side * this.side * 10; }
}
class Circ implements Shape {
  r = 1;
  area(): number { return 3 * this.r * this.r; }
  name(): string { return "circ"; }
}
const s1: Sq = new Sq(2);
const s2: Sq = new Big(3);
const s3: Shape = new Circ();
// same implementation, same value; different implementations differ; an interface receiver is also resolved by its run-time class
const a1 = s1.area;
const a2 = s2.area;
const a3 = s3.area;
console.log(a1 === new Sq(9).area, a1 === a2, a2 === new Big(1).area, a3 === new Circ().area, s1.name === s2.name);
console.log(a1.call(s1), a2.call(s2), a1.call(s2), a3.call(new Circ()), a2.apply(new Big(1), []));
const bound = s2.area.bind(s2);
console.log(bound(), bound === s2.area);
// a bare call of a method not using this returns normally
const nm = s2.name;
console.log(nm(), s1.name());
// a bare call of a method using this through a type lie: TypeError (V8 reads a property of undefined; lith checks the receiver at the closure entry)
try {
  const lie = a1 as unknown as () => number;
  console.log(lie());
} catch (e) {
  console.log("bare call threw", isTypeError(e));
}
// method value in a field called through the member
class Holder {
  f: (this: Sq) => number;
  constructor(f: (this: Sq) => number) { this.f = f; }
}
const h = new Holder(s1.area);
console.log(h.f.call(s2), h.f === a1);
// function (this: T): class, structural type and number
function scale(this: Sq, k: number): number {
  return this.side * k;
}
function areaOf(this: Shape): number {
  return this.area() + 1;
}
function twice(this: number): number {
  return this * 2;
}
console.log(scale.call(s2, 2), scale.apply(s1, [5]), areaOf.call(s3), areaOf.call(s2), twice.call(21));
// bind of `function (this: T)` is not tested here (the parameters of the frontend-synthesized arrow do not match its type)
function sideOf(this: Sq): number {
  return this.side;
}
console.log(sideOf.call(s1), sideOf.apply(s2, []));
