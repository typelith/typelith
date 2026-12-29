// JSON.parse number syntax and correctly rounded conversion.
const nums = [
  "0", "-0", "1", "-1", "123456789", "1234567890123456789", "9007199254740993", "0.1", "0.30000000000000004",
  "1e308", "1.7976931348623157e308", "1e309", "-1e400", "5e-324", "2e-324", "1e-400", "2.2250738585072011e-308",
  "123.456e-2", "1E+2", "1e-2", "0.000001", "1.0", "100e-2", "4.35", "0.1e1", "12345678901234567890123456789e-20",
];
for (const t of nums) {
  const v = JSON.parse<number>(t);
  console.log(t, v, v === 0 && 1 / v < 0);
}
const arr = JSON.parse<number[]>("[" + nums.join(",") + "]");
let sum = 0;
for (const x of arr) if (isFinite(x)) sum += x;
console.log(arr.length, sum);
