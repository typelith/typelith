// A plain object has the constructor `Object`, however it was made, and libraries ask for exactly that.
class Point { x = 1; }
class Point3 extends Point { z = 3; }
interface Sized { readonly size: number }
const sized: Sized = { size: 1 };
const own: Record<string, unknown> = { constructor: "mine" };
const values: [string, unknown][] = [
  ["literal", { a: 1 }], ["empty", {}], ["parsed", JSON.parse('{"a":{"b":1}}')], ["spread", { ...sized, more: 2 }], ["interface", sized],
  ["frozen", Object.freeze({ a: 1 })], ["method", { run() { return 1; } }], ["record", { k: 1 } as Record<string, number>], ["entries", Object.fromEntries([["a", 1]])],
  ["clone", structuredClone({ a: 1 })], ["own", own], ["own undefined", { constructor: undefined }], ["array", []], ["text", "t"], ["number", 1.5], ["boolean", false],
  ["class", new Point()], ["derived", new Point3()], ["date", new Date(0)], ["map", new Map()], ["error", new RangeError("r")], ["promise", Promise.resolve()], ["null", null],
];
const constructorOf = (v: unknown): unknown => (v as { constructor: unknown }).constructor;

// redux-toolkit and others
function byConstructor(v: unknown): boolean { return typeof v === "object" && v !== null && constructorOf(v) === Object; }
// is-plain-object
function byPrototypeOfConstructor(v: unknown): boolean {
  if (Object.prototype.toString.call(v) !== "[object Object]") return false;
  const ctor = constructorOf(v);
  if (ctor === undefined) return true;
  const prototype = (ctor as { prototype?: unknown }).prototype;
  if (Object.prototype.toString.call(prototype) !== "[object Object]") return false;
  return Object.prototype.hasOwnProperty.call(prototype, "isPrototypeOf");
}
for (const [name, v] of values) console.log(name, byConstructor(v), byPrototypeOfConstructor(v));

// isPrototypeOf answers for Object.prototype itself; any other receiver is refused (a TypeError), never guessed.
const functionValue = () => 1;
for (const [name, v] of [...values, ["function", functionValue], ["undefined", undefined]] as [string, unknown][]) {
  const prototype = (Object as unknown as { prototype: { isPrototypeOf(v: unknown): boolean } }).prototype;
  console.log(name, prototype.isPrototypeOf(v), Object.prototype.isPrototypeOf.call(Object.prototype, v));
}
console.log(Object.prototype.isPrototypeOf.call({}, 1), Object.prototype === Object.prototype);

const literal: unknown = { a: 1 };
console.log((constructorOf(literal) as { name: string }).name, constructorOf(literal) === constructorOf(JSON.parse("{}")));
console.log((literal as { constructor?: unknown })?.constructor === Object, constructorOf(new Point3()) === Point);
const written: { constructor?: unknown; other?: number } = { other: 1 };
console.log(constructorOf(written) === Object);
written.constructor = 1;
console.log(constructorOf(written));
delete written.constructor;
console.log(constructorOf(written) === Object);
