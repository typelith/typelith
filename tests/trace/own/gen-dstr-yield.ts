// `yield` inside destructuring assignment patterns (defaults, computed targets, nested patterns)
// and for-of assignment heads: evaluation order and iterator closing.
let x: number | undefined;
let y: number | undefined;
let z: string | undefined;
const sink: unknown[] = [];

function* g1(): Generator<string, void, number> {
  [x = yield "x?"] = [];
  console.log("x", x);
  ({ y = yield "y?" } = {});
  console.log("y", y);
  ({ a: z = "dflt" } = {} as { a?: string });
  console.log("z", z);
}
const it1 = g1();
console.log(JSON.stringify(it1.next()));
console.log(JSON.stringify(it1.next(10)));
console.log(JSON.stringify(it1.next(20)));

function* g2(): Generator<string, void, number> {
  const vals = [1, 2];
  const r = [sink[yield "key?"], [x = yield "nested?"], ...sink[yield "rest?"]] = [vals[0], [], 3, 4];
  console.log("r", r, JSON.stringify(sink), x);
}
const it2 = g2();
console.log(JSON.stringify(it2.next()));
console.log(JSON.stringify(it2.next(0)));
console.log(JSON.stringify(it2.next(5)));
console.log(JSON.stringify(it2.next(1)));

// generator return() while a destructuring iterator is open closes that iterator
let closed = 0;
const iterable = {
  [Symbol.iterator](): Iterator<number> {
    return {
      next(): IteratorResult<number> { return { value: 1, done: false }; },
      return(): IteratorResult<number> { closed++; return { value: undefined, done: true }; },
    };
  },
};
function* g3(): Generator<undefined, void, number> {
  [sink[yield]] = iterable;
  console.log("unreachable");
}
const it3 = g3();
it3.next();
it3.return();
console.log("closed", closed);

function* g4(): Generator<undefined, void, number> {
  for ([x = yield] of [[]]) {
    console.log("body", x);
  }
}
const it4 = g4();
it4.next();
it4.next(77);
