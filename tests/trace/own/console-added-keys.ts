// console.log shows the properties that a program adds to an object of the library, behind what the object holds.
import { inspect } from "lith:cli";
type Bag = Record<string, unknown>;
class Named extends Map<string, number> { own = 1; }
class Bytes extends Uint8Array {}
class Unique extends Set<string> {}
class Derived extends Map<string, number> {}
class Fields { static b = 1; }
// of each form that the printer knows, also nested and holding itself
const forms: (() => object)[] = [() => new Map([[1, { a: 1 }]]), () => new WeakMap(), () => /a/g, () => new Date(0), () => [1, 2], () => new Uint8Array(2), () => function named(): void {}, () => Fields, () => ({ a: 1 })];
const others: (() => object)[] = [
  () => new Map(), () => new Set(["v"]), () => new Set(), () => new WeakSet(), () => Promise.resolve(1), () => [], () => ["a", "b", "c", "d", "e", "f", "g", "h"], () => new Uint8Array(0),
  () => () => 1, () => async () => 1, () => class extends Fields { static c = 2; }, () => new Named([["k", 1]]), () => new Derived(), () => new Unique(["u"]), () => new Unique(), () => new Bytes(1),
];
for (const one of [...forms, ...others]) {
  const plain = one();
  console.log(plain);
  const o = one() as Bag;
  o["zeta"] = "s";
  o["not a name"] = [1];
  console.log(o);
  if (!forms.includes(one)) continue;
  o["self"] = o;
  console.log({ a: { b: { c: o } } }, { a: { b: o } }, o);
}
const big = new Map<number, string>();
for (let i = 0; i < 102; i++) big.set(i, "some longer text " + i);
(big as unknown as Bag)["x"] = { y: { z: { w: 1 } } };
for (const o of [big, big.keys(), new Set(big.keys())]) console.log(inspect(o).split("\n").slice(-4).join("\n"));
const agg = new AggregateError([1, 2], "m");
agg.stack = "";
(agg as unknown as Bag)["x"] = 1;
console.log(agg);
const sup = new SuppressedError(1, 2, "m");
sup.stack = "";
console.log(sup);
const own = new Error("m");
own.stack = "";
(own as unknown as Bag)["errors"] = [1];
console.log(own);
console.log([/a/, new Date(0)], { r: /b/g, d: new Date(0) });
