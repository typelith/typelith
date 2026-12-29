// for-of over arrays, including mutation during iteration and break/continue.
const xs = [1, 2, 3, 4, 5];
let s = 0;
for (const x of xs) {
  if (x === 2) continue;
  if (x === 5) break;
  s += x;
}
console.log(s);
const grow = [1, 2, 3];
let seen = 0;
for (const g of grow) {
  seen++;
  if (g < 3) grow.push(g + 10);
}
console.log(seen, grow.join(","));
for (const w of ["a", "b"]) {
  for (const n of [1, 2]) console.log(w, n);
}
let last = "";
for (let v of ["p", "q"]) {
  v = v + v;
  last = v;
}
console.log(last);
