// Array destructuring from a value whose static type does not fix the iterator (a lib interface, a union): the value may
// be an array or a string at run time; destructuring goes through GetIterator and closes the iterator when the pattern
// does not exhaust it. An element past the end is undefined, so the element types here include undefined (a binding typed
// without it would get a TypeError there, the soundness boundary).
function firstOf(xs: Iterable<string | undefined>): string {
  const [a] = xs;
  return a === undefined ? "-" : a;
}
function headTail(xs: Iterable<number>): string {
  const [h, ...t] = xs;
  return String(h) + "|" + t.join(",");
}
const m = new Map<string, number>([["k1", 1], ["k2", 2]]);
console.log(firstOf(["x", "y"]), firstOf("hi"), firstOf(m.keys()), firstOf(new Set<string>()));
console.log(headTail([1, 2, 3]), headTail(new Set([5])), headTail(m.values()));
function pick(c: boolean): string {
  const src: Iterable<string | undefined> = c ? m.keys() : [];
  const [o] = src;
  return o === undefined ? "none" : o;
}
console.log(pick(true), pick(false));
function* g(): Generator<number> {
  try {
    yield 1;
    yield 2;
  } finally {
    console.log("closed");
  }
}
const it: Iterable<number> = g();
const [one] = it;
console.log(one);
