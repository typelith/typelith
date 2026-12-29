// yield* over a user iterator hands on its result objects: the consumer of the generator reads their values.
class Range implements Iterable<number> {
  lo: number;
  hi: number;
  constructor(lo: number, hi: number) { this.lo = lo; this.hi = hi; }
  [Symbol.iterator](): Iterator<number> {
    let i = this.lo;
    const hi = this.hi;
    return {
      next(): IteratorResult<number> { return i < hi ? { value: i++, done: false } : { value: undefined, done: true }; },
      return(): IteratorResult<number> { console.log("closed at", i); return { value: undefined, done: true }; },
    };
  }
}
function* once(): Generator<number> { yield* new Range(1, 4); }
function* twice(): Generator<number> { yield 0; yield* once(); yield* [8, 9]; yield* new Range(20, 22); }
console.log(Array.from(once()), [...twice()], Array.from(twice(), (x) => x * 2));
for (const v of once()) console.log(v + 1);
for (const v of twice()) { if (v === 2) break; console.log(v); }
const [a, b] = once();
console.log(a, b, new Set(twice()).size, Math.max(...once()));
console.log(once().map((x) => x * 10).toArray(), twice().take(3).toArray(), twice().some((x) => x === 9));
for (const [k, v] of new Map((function* (): Generator<[string, number]> {
  yield* { [Symbol.iterator]: (): Iterator<[string, number]> => new Map([["k", 1], ["l", 2]]).entries() };
})())) console.log(k, v);

// next() returns the inner object itself, through any number of generators; its value is read once, by whoever wants it
let reads = 0;
const result: IteratorResult<number, void> = { done: false, get value(): number { reads++; return 7; } };
const same = { [Symbol.iterator]: (): Iterator<number> => ({ next: () => result }) };
function* inner(): Generator<number> { yield* same; }
function* outer(): Generator<number> { yield* inner(); }
console.log(inner().next() === result, outer().next() === result, reads);
for (const v of outer()) { console.log(v, reads); break; }
const [seven] = inner();
console.log(seven, reads);
