// for-of over a value whose static type does not fix the iterator (a lib interface, a structural type, a type parameter,
// a union): the value may be an array or a string at run time, which have no class dispatch table — it goes through
// GetIterator (std's iterator protocol), not through a `[Symbol.iterator]` method call on the static type.
function sum(xs: Iterable<number>): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}
function joinAll(xs: Iterable<string>): string {
  let s = "";
  for (const x of xs) s += x + ";";
  return s;
}
function firstTwo<T extends Iterable<string>>(xs: T): string[] {
  const out: string[] = [];
  for (const x of xs) {
    if (out.length === 2) break;
    out.push(x);
  }
  return out;
}
function count(xs: readonly number[] | ReadonlySet<number>): number {
  let n = 0;
  for (const x of xs) n += x;
  return n;
}
const arr = [1, 2, 3];
console.log(sum(arr), sum(new Set([4, 5])), sum(new Map([[1, 10]]).values()));
console.log(joinAll("abc"), joinAll(["x", "y"]), joinAll(new Map([["k", "v"]]).keys()));
console.log(firstTwo(["a", "b", "c"]).join(","), firstTwo("xyz").join(","));
console.log(count([7, 8]), count(new Set([9])));
function* gen(): Generator<number> {
  try {
    yield 1;
    yield 2;
    yield 3;
  } finally {
    console.log("gen closed");
  }
}
const it: Iterable<number> = gen();
for (const x of it) {
  if (x === 2) break;
  console.log("got", x);
}
console.log(sum(gen()));
