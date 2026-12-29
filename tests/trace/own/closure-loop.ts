// Closures created in loops: let gets a fresh binding per iteration.
const fs: (() => number)[] = [];
for (let i = 0; i < 4; i++) {
  fs.push(() => i * 10);
}
console.log(fs.map((f) => f()).join(","));
const gs: (() => string)[] = [];
for (const s of ["a", "b", "c"]) gs.push(() => s + s);
console.log(gs.map((g) => g()).join(","));
const hs: (() => number)[] = [];
let j = 0;
while (j < 3) {
  const k = j;
  hs.push(() => k);
  j++;
}
console.log(hs.map((h) => h()).join(","));
const shared: (() => number)[] = [];
let x = 0;
for (let n = 0; n < 3; n++) {
  x += n;
  shared.push(() => x);
}
console.log(shared.map((h) => h()).join(","));
const muts: (() => number)[] = [];
for (let i = 0; i < 3; i++) {
  muts.push(() => i);
  i++;
}
console.log(muts.map((m) => m()).join(","));
