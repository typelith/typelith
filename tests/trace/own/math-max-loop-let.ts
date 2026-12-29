// LAPISFE-b: `d = Math.max(d, x)` / Math.min written back to a `let` inside loops.
function t(name: string, f: () => void) { try { f(); } catch (e) { console.log(name, "threw", (e as Error).message); } }
t("b1", () => { let d = 0; for (const x of [1, 5, 2]) d = Math.max(d, x); console.log(d); });
function depth(xs: number[]): number { let d = 0; for (const x of xs) d = Math.max(d, x); return d; }
t("b2", () => console.log(depth([3, 9, 1])));
type Tree = number | Tree[];
function dep(t: Tree): number { if (typeof t === "number") return 0; let d = 0; for (const c of t) d = Math.max(d, dep(c)); return d + 1; }
t("b3", () => console.log(dep([1, [2, [3]]])));
t("b4", () => { let d = 0; for (const x of [1, 5, 2]) { d = Math.max(d, x, 3); } console.log(d); let m = Infinity; for (const x of [4, 2]) m = Math.min(m, x); console.log(m); });
let d0 = 0;
for (const x of [1, 5, 2]) d0 = Math.max(d0, x);
console.log(d0);
let e: number = 0;
for (const x of [1, 7, 2]) e = Math.max(e, x);
console.log(e);
