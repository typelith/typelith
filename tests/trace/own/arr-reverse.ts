// reverse is in place and returns the same array.
const a = [1, 2, 3, 4];
const r = a.reverse();
console.log(a.join(","), r.join(","), r === a);
const odd = ["a", "b", "c"];
odd.reverse();
console.log(odd.join(""));
const e: number[] = [];
console.log(e.reverse().length);
