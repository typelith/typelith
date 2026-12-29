// A dynamic key that is not a syntactic string literal (a computed string, a parameter, a union-typed variable) may name
// any member of a live class, so reachability keeps them: an accessor reached only through such a key must still run (it used
// to read as `undefined`). Literal keys stay precise (unit test fe-class-regressions). The accessors sit on an object literal: a class's
// non-@reflect accessor is not readable through a computed key.
const literal = {
  n: 3,
  get payload(): number { return this.n * 2; },
  get label(): string { return "box" + this.n; },
};
const box: unknown = literal;
const parts = ["pay", "load"];
function read(k: string): unknown {
  try { return Reflect.get<unknown>(box, k); } catch (e) { return "threw"; }
}
function union(i: number): "payload" | "label" | "n" {
  return i === 0 ? "payload" : i === 1 ? "label" : "n";
}
console.log(read(parts.join("")), read("n"));
for (let i = 0; i < 3; i++) console.log(read(union(i)));
console.log(Reflect.has(box, parts.join("")), Reflect.has(box, "nope"), Object.hasOwn(box as object, "n"));
