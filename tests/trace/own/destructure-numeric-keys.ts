// Object patterns over arrays and strings (numeric keys, length), numeric-string array indices.
const [...{ 0: v, length: n }] = [7, 8];
console.log(v, n);
let w: number | undefined = 0;
let m = 0;
[...{ 1: w, length: m }] = [3, 4, 5];
console.log(w, m);
const a = [1, 2, 3];
a["0"] = 7;
a["1"] = a["1"]! + 10;
console.log(a, a["2"], a["1"]);
const { 0: first, length } = "xyz";
console.log(first, length);
