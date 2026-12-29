// The 'in' operator: own properties of parsed objects, arrays, literals and class instances.
class P { x = 1; y = 2; z = 3; m(): number { return 0; } }
const u: unknown = JSON.parse('{"k": 1, "arr": [1,2]}');
if (typeof u === "object" && u !== null) {
  console.log("k" in u, "zz" in u, "arr" in u);
}
const list: unknown = [1, 2];
if (typeof list === "object" && list !== null) console.log("0" in list, "2" in list, "length" in list);
type A = { kind: "a"; x: number };
type B = { kind: "b"; y: string };
function f(v: A | B): string { return "x" in v ? `A${v.x}` : `B${v.y}`; }
console.log(f({ kind: "a", x: 1 }), f({ kind: "b", y: "q" }));
console.log("x" in new P());

