// Recursive anonymous types as cyclic type entries: the checks of a cast to a recursive type
// terminate on cyclic values and a wrong leaf still throws where it is used; mutually recursive object types, recursive tuples and
// function types, a recursive type as a type argument, and two structurally equal recursive aliases.
type Child = string | number | readonly Child[];
function asChild(u: unknown): Child { return u as Child; }
function len(c: Child): number {
  return typeof c === "string" ? c.length : typeof c === "number" ? 1 : c.reduce((n: number, x) => n + len(x), 0);
}
console.log(len(asChild(["ab", [1, ["cde"]]])));
try { console.log(len(asChild(["ab", [true]]))); } catch (e) { console.log("wrong leaf", e instanceof TypeError); }

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
const cyc: Json[] = [];
cyc.push(cyc);
const u: unknown = cyc;
const back = u as Json;
console.log(Array.isArray(back), (back as Json[]).length, (back as Json[])[0] === back);

type List = { head: number; tail: List | null };
const l: List = { head: 1, tail: null };
l.tail = l;
const lu: unknown = l;
console.log((lu as List).tail!.tail!.head);

type X = { y: Y | null; n: number };
type Y = { x: X | null; s: string };
const xv: X = { n: 1, y: { s: "s", x: { n: 2, y: null } } };
const xu: unknown = xv;
console.log((xu as X).y!.x!.n, (xu as X).y!.s);

type Tup = [number, Tup | null];
function tsum(t: Tup | null): number { return t === null ? 0 : t[0] + tsum(t[1]); }
console.log(tsum([1, [2, [3, null]]]));
type Lazy = number | (() => Lazy);
function force(v: Lazy): number { while (typeof v !== "number") v = v(); return v; }
console.log(force(() => () => 7));
type M = Map<string, M | number>;
function total(v: M | number): number { if (typeof v === "number") return v; let t = 0; for (const e of v.values()) t += total(e); return t; }
const mm: M = new Map();
mm.set("a", 1);
mm.set("b", new Map([["c", 2]]));
console.log(total(mm));
type A = string | A[];
type B = string | B[];
function depth(a: A): number { return typeof a === "string" ? 0 : 1 + a.reduce((n: number, e) => Math.max(n, depth(e)), 0); }
const bv: B = ["x", ["y", ["z"]]];
console.log(depth(bv));
