// LAPISFE-c: a value narrowed by a user type predicate (`x is T`, also one passed as a parameter) pushed into an array.
function t(name: string, f: () => void) { try { f(); } catch (e) { console.log(name, "threw", (e as Error).message); } }
type U = number | readonly string[];
function f(v: U, isLeaf: (x: U) => x is number, out: number[]) { if (isLeaf(v)) out.push(v); }
t("c1", () => { const out: number[] = []; f(3, (x): x is number => typeof x === "number", out); console.log(out); });
function isNum(x: U): x is number { return typeof x === "number"; }
function g(v: U, out: number[]) { if (isNum(v)) out.push(v); }
t("c2", () => { const out: number[] = []; g(4, out); g(["a"], out); console.log(out); });
type R = number | readonly R[];
function walk(v: R, isLeaf: (x: R) => x is number, out: number[]) { if (isLeaf(v)) out.push(v); else for (const c of v) walk(c, isLeaf, out); }
t("c3", () => { const out: number[] = []; walk([1, [2, 3]], (x): x is number => typeof x === "number", out); console.log(out); });
function walkT<T>(v: T | readonly T[], isLeaf: (x: T | readonly T[]) => x is T, out: T[]) { if (isLeaf(v)) out.push(v); else for (const c of v) out.push(c); }
t("c4", () => { const out: number[] = []; walkT<number>([1, 2], (x): x is number => typeof x === "number", out); walkT<number>(5, (x): x is number => typeof x === "number", out); console.log(out); });
function f0(v: U, isLeaf: (x: U) => x is number, out: number[]) { if (isLeaf(v)) out.push(v); }
const out0: number[] = [];
f0(3, (x): x is number => typeof x === "number", out0);
f0(["a"], (x): x is number => typeof x === "number", out0);
console.log(out0);
