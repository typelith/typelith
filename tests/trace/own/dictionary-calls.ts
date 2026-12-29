const nested: Record<string, Record<string, number>> = { a: { x: 1 } };
nested["b"] = { y: 2 };
console.log(JSON.stringify(nested), Object.keys(nested).join());
const r: Record<string, number> = { b: 1, 2: 2, a: 3, 1: 4 };
r["0"] = 5;
console.log(Object.keys(r).join(), JSON.stringify(r));
for (const k in r) { if (k === "2") delete r["a"]; console.log(k); }
const sp: Record<string, number> = { ...r, z: 9 };
console.log(sp["z"], "b" in sp, "nope" in sp);
r["b"]! += 1; r["n"] = (r["n"] ?? 0) + 1;
console.log(r["b"], r["n"], r["missing"]);
function total(x: Record<string, number>): number { let t = 0; for (const k of Object.keys(x)) t += x[k]!; return t; }
console.log(total({ p: 1, q: 2 }));
const fns: Record<string, (x: number) => number> = { inc: x => x + 1 };
console.log(fns["inc"]!(1), typeof fns["nope"]);
const u: unknown = r; console.log(typeof u);
console.log(Object.entries({ k: 1 } as Record<string, number>).join());
class Q { v = 1 }
const ins: Record<string, Q> = { q: new Q() };
console.log(ins["q"]!.v, ins["q"] instanceof Q);

console.log(fns.inc?.(1), fns.nope?.(1));
let evaluations = 0;
function dict(): Record<string, (x: number) => number> { evaluations++; return fns; }
console.log(dict()["inc"]!(4), evaluations);
const functions: Record<string, Record<string, (x: number) => number>> = { inner: fns };
console.log(functions["inner"]!["inc"]!(5));
class Counter { n = 10; method(): number { return this.n; } }
const objects: Record<string, Counter> = { k: new Counter() };
console.log(objects["k"]!.method());

console.log(dict().inc?.(6), evaluations);
console.log(dict()["missing"]?.(evaluations++), evaluations);
console.log(functions.inner!.inc?.(7));
