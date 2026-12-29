// array-keep-storage: builtins that return a new array whose elements come from the receiver (slice, the result of splice, filter, toReversed, with,
// rest elements of destructuring) keep the receiver's storage. Nothing in this file writes into a copy through a wider view, so the rule applies to the whole program
// (the arrays line of --mir-stats shows keep-storage on); the output matches Node. Cases that must not hit are in array-keep-storage-wide.ts.

function sum(xs: number[]): number {
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i]!;
  return s;
}

function show(tag: string, xs: number[]): void {
  console.log(tag, xs.length, xs.join(","), sum(xs));
}

// concat / spread do not keep storage (see Array$concat in packages/std/src/collections/array.ts): not passed to sum, so reference storage does not mix into sum's access sites
function list(tag: string, xs: number[]): void {
  console.log(tag, xs.length, xs.join(","));
}

const a: number[] = [1, 2, 3, 4, 5];
a.push(6);

// slice arguments: negative indices, out of range, start > end, empty result
show("slice()", a.slice());
show("slice(2)", a.slice(2));
show("slice(-2)", a.slice(-2));
show("slice(1,-1)", a.slice(1, -1));
show("slice(4,2)", a.slice(4, 2));
show("slice(-100,100)", a.slice(-100, 100));
show("slice(6)", a.slice(6));
show("slice(1.5,3.7)", a.slice(1.5, 3.7));

// the copy and the original do not affect each other; in-place operations on the copy
const c = a.slice(1, 4);
c[0] = 20;
c.push(7);
c.unshift(0);
console.log("orig", a.join(","), "copy", c.join(","));
c.reverse();
show("reversed", c);
console.log("pop", c.pop(), "shift", c.shift());
show("after pop/shift", c);
c.length = 2; // shrink: through a number[] view
show("shortened", c);
c.splice(1, 0, 8, 9);
show("spliced in", c);

// copy of a copy
const cc = c.slice(1).slice(1);
show("slice of slice", cc);

// results of splice, concat, spread, filter, toReversed, with, toSpliced, rest elements of destructuring
const d = a.slice();
const removed = d.splice(1, 3);
show("removed", removed);
show("rest of d", d);
list("concat", a.concat([7, 8], 9));
list("concat()", a.concat());
const spread: number[] = [...a];
list("spread", spread);
list("spread2", [...a, ...d]);
show("filter", a.filter((x: number): boolean => x % 2 === 0));
show("toReversed", a.toReversed());
show("with", a.with(-1, 60));
list("toSpliced", a.toSpliced(1, 2, 10, 11, 12));
const [first, ...rest] = a;
show("rest", rest);
console.log("first", first);

// repeated copying and accumulation in a loop (hot path shape: number[] with f64 storage joining a copy)
let acc: number[] = [0];
for (let i = 0; i < 50; i++) {
  const next = acc.slice();
  next.push(i);
  next[0] = next[0]! + i;
  acc = next.length > 10 ? next.slice(next.length - 10) : next;
}
show("loop", acc);

// copies of boolean[] and string[]
const flags: boolean[] = [true, false, true];
const fc = flags.slice(1);
fc.push(true);
console.log("bools", fc.join(","), fc.filter((x: boolean): boolean => x).length);
const words: string[] = ["a", "b", "c"];
const wc = words.slice(1).concat(["d"]);
wc.push("e");
console.log("strings", wc.join(","), words.join(","));

// a generic function copying arrays of different kinds
function dup<T>(xs: T[]): T[] {
  return xs.slice();
}
console.log("dup", dup(a).join(","), dup(words).join(""), dup(flags).length);

// copy of an object array
class P {
  constructor(readonly v: number) {}
}
const ps: P[] = [new P(1), new P(2)];
const pc = ps.slice();
pc.push(new P(3));
let pv = 0;
for (const p of pc) pv += p.v;
console.log("objects", pc.length, pv);

// out-of-range read of a copy (noUncheckedIndexedAccess: reads number | undefined)
const e = a.slice(0, 2);
console.log("oob", e[5] === undefined, e[1]);
