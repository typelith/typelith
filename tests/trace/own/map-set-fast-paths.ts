// Key-specialized Map/Set probes, the Rust tableStep cursor and the direct for-of
// lowering over a statically exact Map / Set (no subclass in this program).

function show(x: unknown): string {
  if (typeof x === "number" && x === 0 && 1 / x < 0) return "-0";
  if (typeof x === "string") return JSON.stringify(x);
  if (Array.isArray(x)) return "[" + x.map(show).join(",") + "]";
  return String(x);
}

// ---- SameValueZero across the number / string / generic probes ----
const nm = new Map<number, string>();
nm.set(-0, "minus zero");
console.log("get +0", nm.get(0), "has -0", nm.has(-0), "size", nm.size);
for (const k of nm.keys()) console.log("stored zero", show(k));
nm.set(NaN, "nan");
nm.set(0 / 0, "nan again");
console.log("nan", nm.get(NaN), nm.size, nm.has(Math.sqrt(-1)));
console.log("delete -0", nm.delete(-0), nm.has(0), nm.size);
nm.set(1e308 * 10, "inf");
console.log("inf", nm.get(Infinity), nm.get(-Infinity));
for (let i = 0; i < 40; i++) nm.set(i / 4, "q" + i);
let found = 0;
for (let i = 0; i < 40; i++) if (nm.get(i * 0.25) === "q" + i) found++;
console.log("fractions", found, nm.size);

const sm = new Map<string, number>();
const built = ["k", "1"].join("");
sm.set("k1", 1);
console.log("built string", sm.get(built), sm.has("k" + 1), sm.get("K1"));
sm.set(String.fromCharCode(0xe9), 2);
console.log("non-ascii", sm.get("é"), sm.get("é"));
sm.set("", 3);
console.log("empty", sm.get(""), sm.has(" "));
console.log("delete built", sm.delete(built), sm.has("k1"), sm.size);

// Mixed keys: the boxed key picks its probe at run time.
const mixed = new Map<unknown, string>();
const obj = { a: 1 };
const arr: number[] = [1];
mixed.set(1, "number 1");
mixed.set("1", "string 1");
mixed.set(true, "true");
mixed.set(null, "null");
mixed.set(undefined, "undefined");
mixed.set(obj, "obj");
mixed.set(arr, "arr");
mixed.set(-0, "zero");
console.log(mixed.get(1), mixed.get("1"), mixed.get(true), mixed.get(false), mixed.get(null), mixed.get(undefined));
console.log(mixed.get(obj), mixed.get({ a: 1 }), mixed.get(arr), mixed.get(0), mixed.size);
console.log("delete mixed", mixed.delete("1"), mixed.delete(null), mixed.delete(obj), mixed.size);
for (const [k, v] of mixed) console.log("mixed", show(k), v);

const st = new Set<unknown>();
st.add(0); st.add(-0); st.add(NaN); st.add(NaN); st.add("a"); st.add("a"); st.add(obj);
console.log("set size", st.size, st.has(-0), st.has(NaN), st.has("a"), st.has({ a: 1 }));
for (const [a, b] of st.entries()) console.log("set entry", show(a), show(b));

// ---- for-of shapes ----
const m = new Map<string, number>([["a", 1], ["b", 2], ["c", 3]]);
for (const [k, v] of m) console.log("pair", k, v);
for (const k of m.keys()) console.log("key", k);
for (const v of m.values()) console.log("value", v);
for (const e of m) { e[1] = 100; console.log("entry", show(e)); }
console.log("unchanged", m.get("a"));
for (const [k, v] of m.entries()) console.log("entries()", k, v);
for (const [k] of m) console.log("first only", k);
for (const [k, v = 9] of new Map<string, number | undefined>([["u", undefined], ["d", 4]])) console.log("default", k, v);
let ak = "", av = 0;
for ([ak, av] of m) console.log("assign", ak, av);
console.log("after assign", ak, av);
let only = "";
for (only of m.keys()) {}
console.log("assign key", only);
const s = new Set<number>([3, 1, 2]);
for (const x of s) console.log("set", x);
for (const x of s.values()) console.log("set values", x);
for (const x of s.keys()) console.log("set keys", x);
for (const [a, b] of s.entries()) console.log("set pair", a, b);
for (const { a } of new Set([{ a: 7 }, { a: 8 }])) console.log("object pattern", a);

// break / continue / labels / closures capture a fresh binding per iteration
const fns: (() => string)[] = [];
outer: for (const [k, v] of m) {
  for (const x of s) {
    if (x === 2) continue outer;
    if (k === "c") break outer;
    console.log("nested", k, v, x);
  }
}
for (const [k, v] of m) fns.push(() => k + v);
console.log("closures", fns.map((f) => f()).join(" "));
let count = 0;
for (const _ of new Map<number, number>()) count++;
for (const _ of new Set<number>()) count++;
console.log("empty loops", count);

// ---- mutation during iteration (live cursor) ----
const live = new Map<number, string>();
for (let i = 0; i < 6; i++) live.set(i, "v" + i);
for (const [k, v] of live) {
  console.log("live", k, v);
  if (k === 0) { live.delete(1); live.delete(0); live.set(10, "added"); }
  if (k === 2) { live.delete(3); live.set(3, "reinserted"); }
  if (k === 10) live.set(11, "added late");
}
console.log("live order", [...live.keys()].join(","));

const big = new Map<number, number>();
for (let i = 0; i < 200; i++) big.set(i, i);
let seen = 0, sum = 0;
for (const [k, v] of big) {
  seen++; sum += v;
  if (k === 5) for (let j = 6; j < 190; j++) big.delete(j); // compaction on the next inserts
  if (k === 5) for (let j = 300; j < 310; j++) big.set(j, j);
}
console.log("big", seen, sum, big.size);

const cleared = new Set<string>(["x", "y", "z"]);
for (const x of cleared) {
  console.log("cleared", x);
  if (x === "x") { cleared.clear(); cleared.add("after"); }
}
console.log("cleared size", cleared.size);

// ---- generic paths share the cursor ----
console.log("spread", show([...m]), show([...s]), show(Array.from(m.values())));
const it = m.keys();
const step = (): string => { const r = it.next(); return (r.done ? "done:" : "value:") + show(r.value); };
console.log(step(), step(), step(), step());
m.set("late", 4);
console.log("sticky", step());
const iterable: Iterable<[string, number]> = m;
for (const [k, v] of iterable) console.log("iterable", k, v);
m.forEach((v, k, owner) => { if (k === "a") owner.delete("b"); console.log("forEach", k, v); });
s.forEach((x, y) => console.log("set forEach", x, y));
const u = new Set<number>([1, 2, 3]);
console.log("union", show([...u.union(new Set([3, 4]))]), "inter", show([...u.intersection(new Set([2, 3, 9]))]));
console.log("difference", show([...u.difference(new Set([1]))]), "subset", u.isSubsetOf(new Set([1, 2, 3, 4])));
const groups = Map.groupBy([1, 2, 3, 4, 5], (x: number) => (x % 2 === 0 ? "even" : "odd"));
for (const [k, v] of groups) console.log("group", k, show(v));
function* fromMap(): Generator<string> {
  for (const [k, v] of m) yield k + "=" + v;
}
console.log("generator", [...fromMap()].join(" "));
