// Truthiness of numbers and strings in conditions.
const nums = [0, -0, 1, -1, NaN, 0.5, Infinity];
for (const n of nums) {
  console.log(n, n ? "truthy" : "falsy", !n);
}
const strs = ["", "0", "false", " ", "a"];
for (const s of strs) {
  if (s) console.log(`"${s}" truthy`);
  else console.log(`"${s}" falsy`);
}
let count = 10;
while (count) count -= 3 > count ? count : 3;
console.log(count);
console.log(Boolean(0), Boolean(1), Boolean(""), Boolean("x"), Boolean(NaN));
