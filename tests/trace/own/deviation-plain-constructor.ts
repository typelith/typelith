// @deviation: #56, #64, #81 — a method behind a deleted property, a computed "constructor" on a plain object, and `constructor` of a function and of Object.create(null)
const constructorOf = (v: unknown): unknown => (v as { constructor: unknown }).constructor;
class Point {}
console.log("function", constructorOf(() => 1), "class", constructorOf(Point));
console.log("null prototype", constructorOf(Object.create(null)) === Object);
console.log("method", (Object.create(null) as unknown as { toString(): string }).toString());
console.log("isPrototypeOf", Object.prototype.isPrototypeOf(Object.create(null)));
try { console.log(Object.prototype.isPrototypeOf.call({ a: 1 }, new Point())); } catch (e) { console.log((e as Error).name + ": " + (e as Error).message); }

const counts: Record<string, number> = {};
for (const word of ["a", "constructor", "a"]) counts[word] = (counts[word] ?? 0) + 1;
console.log(JSON.stringify(counts));
const key = ["con", "structor"].join("");
console.log("computed", (JSON.parse("{}") as Record<string, unknown>)[key]);

// a deleted property leaves nothing behind it, by the object's own type and by an open one
type Value = { valueOf: unknown };
const look = (name: string, own: unknown, o: unknown): void => {
  let called: string;
  try { called = String((o as { valueOf(): unknown }).valueOf()); } catch (e) { called = (e as Error).name; }
  console.log(name, typeof own, typeof (o as Value).valueOf, called);
};
class Base { valueOf?(): string { return "base"; } }
class Derived extends Base { override valueOf?: () => string = () => "field"; }
class Named { valueOf?: unknown = 1; }
const derived = new Derived(), named = new Named(), literal: { a: number; valueOf?: unknown } = { a: 1, valueOf: 2 };
delete derived.valueOf; delete named.valueOf; delete literal.valueOf;
look("deleted over a base method", derived.valueOf, derived);
look("deleted field", named.valueOf, named);
look("deleted of a literal", literal.valueOf, literal);
console.log("read where it is known", typeof (named as unknown as Value).valueOf, typeof (literal as unknown as Value).valueOf);
