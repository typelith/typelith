// Array literals, length and indexing.
const xs = [10, 20, 30];
console.log(xs.length, xs[0], xs[2], xs[3], xs[-1]);
const empty: number[] = [];
console.log(empty.length, empty[0]);
const strs = ["a", "bb", "ccc"];
let total = 0;
for (let i = 0; i < strs.length; i++) total += strs[i]!.length;
console.log(total);
const bools = [true, false, true];
console.log(bools[0], bools[1], bools.length);
const mixed: (number | string)[] = [1, "two", 3];
console.log(mixed[0], mixed[1], mixed[2]);
xs[1] = 99;
console.log(xs.join(","));
const fl = [0.5, -1.25, 1e21];
console.log(fl[0], fl[1], fl[2]);
