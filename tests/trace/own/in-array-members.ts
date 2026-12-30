// `in` finds the methods of an array; the names of Object.prototype stay invisible (deviation #2).
function f(x: number[] | { a: number }) {
  if ("push" in x) { x.push(1); return `array ${x.length}`; }
  return `other ${JSON.stringify(x)}`;
}
console.log(f([1]), f({ a: 1 }));
const a: object = [1, "b"];
console.log("map" in a, "length" in a, "0" in a, "2" in a, "nope" in a, "constructor" in a);
for (const k of ["push", "at", "length", "0", "9", "nope"]) console.log(k, k in a);
const t: readonly [number, string] = [1, "x"];
console.log("slice" in t, "toSorted" in t, Object.hasOwn(t, "slice"), Object.keys(t).join());
