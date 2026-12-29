// The iteration protocol: user iterables, IteratorClose on break / return / throw, destructuring, live Map / Set iterators.
class Range implements Iterable<number> {
  constructor(private lo: number, private hi: number) {}
  [Symbol.iterator](): Iterator<number> {
    let i = this.lo;
    const hi = this.hi;
    return {
      next(): IteratorResult<number> {
        if (i < hi) return { value: i++, done: false };
        return { value: undefined, done: true };
      },
      return(): IteratorResult<number> {
        console.log("range closed at", i);
        return { value: undefined, done: true };
      },
    };
  }
}
for (const x of new Range(0, 3)) console.log("r", x);
for (const x of new Range(0, 10)) {
  if (x === 2) break;
  console.log("r2", x);
}
outer: for (const a of new Range(0, 3)) {
  for (const b of new Range(0, 3)) {
    if (b === 1) continue outer;
    if (a === 2) break outer;
    console.log(a, b);
  }
}
function firstOver(it: Iterable<number>, lim: number): number {
  for (const v of it) if (v > lim) return v;
  return -1;
}
console.log(firstOver(new Range(0, 100), 5));
try {
  for (const v of new Range(0, 5)) {
    if (v === 1) throw new Error("stop");
  }
} catch (e) {
  console.log("caught", (e as Error).message);
}
const [p, q = 99, ...others] = new Range(5, 6);
console.log(p, q, others);
const [only] = new Range(7, 20);
console.log(only);
let s1: number | undefined = 0, s2: number | undefined = 0;
[s1, s2] = new Range(3, 9);
console.log(s1, s2);

const m = new Map<string, number>();
m.set("a", 1).set("b", 2).set("c", 3);
for (const [k, v] of m) {
  if (k === "a") { m.delete("b"); m.set("d", 4); }
  console.log(k, v);
}
console.log([...m.entries()], [...m.keys()], [...m.values()], m.size);
const s = new Set([3, 1, 3, 2]);
console.log([...s], [...s.entries()], s.size, new Set("hello").size);
const mi = m.keys();
console.log(JSON.stringify(mi.next()), JSON.stringify(mi.next()));
for (const k of mi) console.log("rest key", k);
console.log(JSON.stringify(mi.next()));
for (const [i, v] of ["x", "y"].entries()) console.log(i, v);
console.log([...[5, 6].keys()], Array.from([1, 2].values()));
console.log(Array.from({ length: 3 }, (_, i) => i * i), Array.from("ab"), Array.from(new Set([1, 1, 2])));
const words = new Map([["one", 1], ["two", 2]]);
console.log(words.get("two"), new Map(words).size);
const iterObj = {
  *[Symbol.iterator](): Generator<string> { yield "p"; yield "q"; },
};
console.log([...iterObj].join("+"));
