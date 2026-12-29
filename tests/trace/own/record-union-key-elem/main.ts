// `o[k]` where k is a union of string literals and o a closed record (no string index): read and write by the run-time key
// (BUGS4-1); a key the object's literal never wrote lands in the ext table.
const names = ["a", "b"] as const;
type N = (typeof names)[number];
const o: Record<N, number | undefined> = { a: 1, b: 2 };
for (const n of names) console.log(o[n]);
const w = { a: 1, b: 2 } as unknown as Record<N, number | undefined>;
for (const n of names) w[n] = 5;
console.log(w.a, w.b);
interface Opts { x: number; a?: number; b?: number }
const p: Opts = { x: 0 };
const v = p as unknown as Record<N, number | undefined>;
for (const n of names) v[n] = n === "a" ? 7 : 8;
console.log(p.a, p.b, Object.keys(p));
