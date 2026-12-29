// the operand of an explicit conversion (as / ! / <T>) is evaluated only once: `??`, optional chaining, spread sources and member values of object literals (CV_EXPLICIT of HIR 2.2).
let n = 0;
interface R { a?: number; b: string }
function f(): R | null { n++; return n > 1 ? { a: n, b: "x" } : null; }
const g: { v: number | null } = { v: null };
function bump(): number | null { n++; return g.v; }
interface O { p?: { q: number } }
const o: O = { p: { q: 5 } };
const e: O = {};
console.log((f() as R | null) ?? "none", n);
console.log((f()!)?.a, n);
console.log((bump() as number | null) ?? 7, n);
let loc: number | undefined = undefined;
function setLoc(v: number | undefined): void { loc = v; }
setLoc(undefined);
console.log((loc as number | undefined) ?? 3);
console.log((o as O)?.p?.q, (e.p as { q: number } | undefined)?.q, (o.p!)?.q);
const s = { x: 1, y: "k" };
const t = { ...(s as { x: number; y: string }), z: (n as number), w: f()! };
console.log(JSON.stringify(t), n);
const u = { a: (bump() as number | null), ...(f() as R), b: n };
console.log(JSON.stringify(u), n);
class C { k = 1; get me(): C { n++; return this; } }
const c = new C();
console.log((c.me as C | null)?.k, (c.me!) ?? null, n);
