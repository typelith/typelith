// Exact special values across Rust scalar imports; no float tolerance.
const zs = [0, -0];
for (const z of zs) {
  console.log(1 / Math.sin(z), 1 / Math.tan(z), 1 / Math.asin(z), 1 / Math.atan(z));
  console.log(1 / Math.sinh(z), 1 / Math.tanh(z), 1 / Math.asinh(z), 1 / Math.atanh(z));
  console.log(1 / Math.expm1(z), 1 / Math.log1p(z), 1 / Math.cbrt(z));
  console.log(1 / Math.atan2(z, 1), Math.atan2(z, -1));
}
const bases = [NaN, Infinity, -Infinity, 0, -0, 1, -1];
const exponents = [NaN, Infinity, -Infinity, 0, -0, 1, -1, 2, -2, 3, -3, 0.5];
for (const x of bases) {
  for (const y of exponents) {
    const a = Math.pow(x, y);
    const b = x ** y;
    console.log(a, 1 / a, b, 1 / b);
  }
}
console.log(Math.acosh(-3), Math.acosh(0), Math.log(-1), Math.log2(-1), Math.log10(-1));
console.log(Math.exp(-Infinity), Math.expm1(-Infinity), Math.cosh(-Infinity), Math.tanh(-Infinity));
