// array primitives implemented locally in dev: slice (including rest destructuring and spread arguments), spread concatenation, Object.keys.
const xs = [1, 2, 3, 4, 5];
const [first, ...rest] = xs;
console.log(first, rest.length, rest[0], rest[3]);
const mid = xs.slice(1, -1);
console.log(mid.length, mid[0], mid[2], xs.slice(-2)[0], xs.slice(9).length, xs.slice(3, 1).length);
function sum(...n: number[]): number {
  let s = 0;
  for (const v of n) s += v;
  return s;
}
console.log(sum(...xs));
const ys = [...xs, 6];
const copy = [...xs];
copy[0] = 9;
console.log(ys.length, ys[5], copy[0], xs[0]);
const words = ["a", "b"];
const more = [...words, "c", ...words];
console.log(more.length, more[2], more[4]);
class P {
  x = 1;
  y = "a";
}
class Q extends P {
  z = true;
}
const o = { a: 1, b: 2, c: 3 };
const keys = Object.keys(o);
console.log(keys.length, keys[0], keys[2], Object.keys(new Q())[2], Object.keys({}).length);
for (const k of Object.keys(new P())) console.log(k);

// An array reached through an interface keeps its own `length`
function cut(x: { length: number }, n: number): void {
  x.length = n;
}
const cutWords = ["a", "b", "c"];
const cutNums = [1, 2, 3];
cut(cutWords, 1);
cut(cutNums, 0);
console.log(cutWords.length, cutWords[1], cutNums.length, cutNums[0]);
