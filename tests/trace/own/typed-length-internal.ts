// An own-enumerable view of a TypedArray uses its internal element count, not a public "length" lookup.
class Lying extends Uint8Array {
  override get length(): number { return 1; }
}
const t = new Lying([7, 8, 9]);
console.log(Object.keys(t).join(","), Object.values(t).join(","), JSON.stringify(t), Object.entries(t).length);
const u = new Uint8Array([1, 2, 3]);
console.log(Object.keys(u).join(","), JSON.stringify(u), Object.keys(u).includes("2"), Object.keys(u).includes("3"));
