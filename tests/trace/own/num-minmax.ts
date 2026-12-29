// Numeric reductions over arrays.
const data = [12, -4, 7.5, 0, 33, -18.25, 9];
let sum = 0;
let prod = 1;
for (const d of data) {
  sum += d;
  prod *= d === 0 ? 1 : d;
}
console.log(sum, prod, sum / data.length);
console.log(Math.max(12, -4, 7.5), Math.min(0, 33, -18.25, 9));
let lo = data[0]!;
let hi = data[0]!;
for (let i = 1; i < data.length; i++) {
  lo = Math.min(lo, data[i]!);
  hi = Math.max(hi, data[i]!);
}
console.log(lo, hi, hi - lo);
let mean = sum / data.length;
let varSum = 0;
for (const d of data) varSum += (d - mean) * (d - mean);
console.log((varSum / data.length).toFixed(6), Math.sqrt(varSum / data.length).toFixed(6));
