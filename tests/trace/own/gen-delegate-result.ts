// yield* over a user iterator hands the inner IteratorResult objects to the caller as they are
// (same object, extra or missing properties kept); a generator delegate is re-wrapped as usual.
type R = { value: number; done?: boolean; tag?: string };
const results: R[] = [{ value: 1, tag: "a" }, { value: 8 }, { value: 34, done: true }];
let idx = 0;
class Source {
  [Symbol.iterator](): Iterator<number, number> {
    return {
      next(): IteratorResult<number, number> {
        const r = results[idx++]!;
        return r as IteratorResult<number, number>;
      },
    };
  }
}
function* outer(): Generator<number, number, unknown> {
  const r = yield* new Source();
  yield r + 1;
  return 0;
}
const it = outer();
const a = it.next();
console.log(a.value, a.done, a === (results[0] as unknown), (a as unknown as R).tag);
const b = it.next();
console.log(b.value, b.done, b === (results[1] as unknown));
const c = it.next();
console.log(c.value, c.done, c === (results[2] as unknown));
const d = it.next();
console.log(d.value, d.done);

function* inner(): Generator<number, string, unknown> {
  yield 1;
  return "end";
}
function* wrap(): Generator<number, void, unknown> {
  const s = yield* inner();
  console.log("inner returned", s);
}
for (const v of wrap()) console.log("v", v);
