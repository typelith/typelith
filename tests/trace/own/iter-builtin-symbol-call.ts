// fuzz R2 (docs/evidence/fuzz-20261029): calling `[Symbol.iterator]()` directly on an array / a string gives the built-in
// iterator (the array's is a live values() iterator; the string's steps by code point).
const it = [1, 2, 3][Symbol.iterator]();
console.log(it.next().value, [...it].join());
const arr: string[] = ["a", "b"];
const ai = arr[Symbol.iterator]();
arr.push("c");
const r1 = ai.next();
console.log(r1.value, r1.done);
for (const x of ai) console.log("rest", x);
const done = ai.next();
console.log(done.value, done.done);
// the iterator is itself iterable
const again = arr[Symbol.iterator]();
console.log([...again[Symbol.iterator]()].join("|"));
const s = "hé\u{1F600}!";
const si = s[Symbol.iterator]();
const first = si.next();
console.log(first.value, first.done, Array.from(si).length);
function firstOf(xs: readonly number[]): number | undefined {
  return xs[Symbol.iterator]().next().value;
}
console.log(firstOf([7, 8]), firstOf([]));
