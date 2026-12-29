// for-in skips a key that an earlier round deleted, also when the object has no index signature.
const o: { a: number; b?: number; c: number } = { a: 1, b: 2, c: 3 };
for (const k in o) { console.log(k); if (k === "a") delete o.b; }
interface Shape { a: number; b?: number }
function drop(s: Shape): void { delete s.b; }
const p: Shape = { a: 1, b: 2 };
let last = "";
for (last in p) drop(p);
console.log(last, "b" in p);
const d: Record<string, number> = { x: 1, y: 2 };
for (const k in d) { console.log(k); delete d["y"]; }
for (const i in [7, 8]) console.log(i);
class Base { m = 1; n?: number = 2; }
const c = new Base();
for (const k in c) { console.log(k); delete c.n; }
const xs = [1, 2, 3];
let visited = "";
for (const k in xs) { visited += k; xs.length = 0; }
if (visited !== "0") throw new Error("removed indices " + visited);
export {};
