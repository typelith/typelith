// A union of a class with another type of the same shape keeps both: an instance is read at the layout of its class, any other object
// through its own.
class A { x = 1; }
class B { x = 3; }
interface S { x: number }
type Exact<P, Q> = (<T>() => T extends P ? 1 : 2) extends (<T>() => T extends Q ? 1 : 2) ? true : false;

// A conditional expression, returned and written through.
function pick(c: boolean, p: S) { return c ? new A() : p; }
const picked: Exact<ReturnType<typeof pick>, S> = true;
const s: S = { x: 2 };
const v = pick(false, s);
console.log(v.x, v === s, v instanceof A);
v.x = 5e-324 * 1000000;
console.log(typeof s.x, s.x);
console.log(pick(true, s).x, pick(true, s) instanceof A);

// Several returns, an object literal among them.
function either(k: number) {
  if (k === 0) return new A();
  if (k === 1) return new B();
  return { x: 0.5 + k };
}
for (let k = 0; k < 3; k++) {
  const e = either(k);
  e.x += 0.25;
  console.log(k, e.x, e instanceof A, e instanceof B);
}

// Array literals, `??`, `||`, spread and a generic call.
const mixed = [new A(), s, new B()];
let sum = 0;
for (const m of mixed) sum += m.x === s.x ? 100 : m.x;
console.log(sum, mixed.map((m) => m instanceof A).join());
function orElse(a: A | undefined, p: S) { return [a ?? p, a || p]; }
console.log(orElse(undefined, { x: 7 }).map((o) => o.x), orElse(new A(), { x: 7 }).map((o) => o.x));
const spread = { ...{ at: new A() as A | undefined }, ...(s.x > 1 ? { at: s } : {}) };
console.log(spread.at?.x === s.x);
function first<T>(a: T, _b: T): T { return a; }
console.log(first<A | S>(s, new A()).x === s.x);

// The class inside another type: a member, an element, a result, a type argument.
function inMember(c: boolean, p: S) { return c ? { in: new A() } : { in: p }; }
console.log(inMember(false, { x: 1.5 }).in.x, inMember(true, s).in.x);
function inArray(c: boolean, p: S) { return c ? [new A()] : [p]; }
console.log(inArray(false, { x: 2.5 })[0]?.x, inArray(true, s)[0]?.x);
function inResult(c: boolean, p: S) { return c ? () => new A() : () => p; }
console.log(inResult(false, { x: 3.5 })().x, inResult(true, s)().x);
function inMap(c: boolean, p: S) { return c ? new Map([["k", new A()]]) : new Map([["k", p]]); }
console.log(inMap(false, { x: 4.5 }).get("k")?.x, inMap(true, s).get("k")?.x);
function twoClasses(c: boolean) { return c ? { in: new A() } : { in: new B() }; }
console.log(twoClasses(false).in.x, twoClasses(false).in instanceof B, twoClasses(true).in.x);

// An interface that extends a class is still no instance of it.
interface Extends extends A {}
function viaInterface(c: boolean, p: Extends) { return c ? new A() : p; }
console.log(viaInterface(false, { x: 6.5 }).x, viaInterface(true, { x: 6.5 }).x);

// An empty class.
class Empty {}
function empty(c: boolean, p: { y: number }) { return c ? new Empty() : p; }
console.log("y" in empty(false, { y: 1 }), empty(true, { y: 1 }) instanceof Empty);

// Generic classes.
class Box<T> { value: T; constructor(value: T) { this.value = value; } }
interface Boxed<T> { value: T }
function box<T>(c: boolean, p: Boxed<T>) { return c ? new Box(p.value) : p; }
console.log(box(false, { value: 8.5 }).value, box(true, { value: "t" }).value);

// A predicate of the user decides between the two.
function isA(o: A | S): o is A { return o instanceof A; }
function which(o: A | S): string { return isA(o) ? `A ${o.x}` : `S ${o.x}`; }
console.log(which(new A()), which({ x: 9.5 }));
