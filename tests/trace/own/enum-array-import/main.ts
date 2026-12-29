// LAPISFE-a: enum-valued arrays where the enum comes from another module (named and namespace import).
import * as K from "./kinds.js";
import { Kind } from "./kinds.js";
function t(name: string, f: () => void) { try { f(); } catch (e) { console.log(name, "threw", (e as Error).message); } }
t("a1", () => { const ks: K.Kind[] = [K.Kind.View, K.Kind.Text, K.Kind.Icon]; console.log(ks.length, ks[1]); let s = 0; for (const k of ks) s += k; console.log(s); });
t("a2", () => { const ks: Kind[] = [Kind.View, Kind.Text, Kind.Icon]; console.log(ks.length, ks[1]); let s = 0; for (const k of ks) s += k; console.log(s); });
const top: Kind[] = [Kind.View, Kind.Text, Kind.Icon];
console.log(top.length, top[1]);
let sum = 0; for (const k of top) sum += k; console.log(sum);
type Tree = { value: number; children: Tree[] };
function depth(t: Tree): number { let d = 0; for (const c of t.children) d = Math.max(d, depth(c)); return d + 1; }
t("b1", () => console.log(depth({ value: 1, children: [{ value: 2, children: [] }, { value: 3, children: [{ value: 4, children: [] }] }] })));
type Child = string | number | readonly Child[];
function dc(c: Child): number { if (typeof c !== "object") return 0; let d = 0; for (const k of c) d = Math.max(d, dc(k)); return d + 1; }
t("b2", () => console.log(dc(["a", [1, [2]]])));
type U = number | readonly string[];
function f(v: U, isLeaf: (x: U) => x is number, out: number[]) { if (isLeaf(v)) out.push(v); }
const out: number[] = [];
f(3, (x): x is number => typeof x === "number", out);
console.log(out);
