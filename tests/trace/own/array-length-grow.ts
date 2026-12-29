// `a.length = n` growing an array whose storage holds references: the new slots read undefined.
// (Was: the probe write at the old length trapped "out of bounds array access" when capacity == length.)
const s: string[] = ["x"];
s.length = 3;
console.log(s.length, s.join(), s[1] === undefined, s[2] === undefined);
const u: (number | undefined)[] = [1];
u.length = 3;
console.log(u.length, u.join());
const e: string[] = [];
e.length = 5;
console.log(e.length, e.join("-"));
e.length = 0;
console.log(e.length);
e.push("a");
console.log(e.join());
const o: { v: number }[] = [{ v: 1 }, { v: 2 }];
o.length = 4;
o[3] = { v: 9 };
let os = "";
for (let i = 0; i < o.length; i++) os += o[i] === undefined ? "u" : String(o[i]!.v);
console.log(o.length, os);
o.length = 1;
console.log(o.length, o[0]!.v);
try {
  s.length = -1;
} catch (err) {
  console.log((err as Error).name, s.length);
}
// number[] keeps its length when the growth is refused
const n: number[] = [1, 2];
try {
  n.length = 2;
  n.length = 1;
  console.log(n.length, n.join());
} catch (err) {
  console.log("unexpected");
}
