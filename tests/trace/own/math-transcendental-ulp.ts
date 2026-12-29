// @deviation: #34 — Rust libm rounds two results across a decimal boundary.
// Native math libraries and V8 can differ in the last few bits.
// native-diff checks these same inputs at full precision.
function format(x: number, precision: number = 15): string { return x.toPrecision(precision); }

const xs: number[] = [];
let seed = 12345;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
for (let i = 0; i < 60; i++) xs.push((rnd() - 0.5) * 20);
for (let i = 0; i < 20; i++) xs.push(rnd() * 2 - 1);
xs.push(0, -0, 1, -1, 0.5, Math.PI / 4, Math.PI, 1e-300, 710, -745);

for (const x of xs) {
  // Three inputs straddle a 15-digit decimal rounding boundary on arm64.
  console.log(x, format(Math.sin(x)), format(Math.cos(x)), format(Math.tan(x)),
    format(Math.atan(x), x === -2.679731845855713 ? 14 : 15), format(Math.exp(x)), format(Math.expm1(x)));
  console.log(format(Math.sinh(x)), format(Math.cosh(x), x === 9.45948600769043 ? 14 : 15),
    format(Math.tanh(x)), format(Math.asinh(x)), format(Math.cbrt(x)), format(Math.atan2(x, 0.75)));
  const a = Math.abs(x);
  console.log(format(Math.log(a), a === 1.6146206855773926 ? 14 : 15), format(Math.log2(a)),
    format(Math.log10(a)), format(Math.log1p(a)), format(Math.acosh(1 + a)), format(Math.pow(a, 1.37)), format(a ** -2.5));
  const u = x / 10;
  console.log(format(Math.asin(u)), format(Math.acos(u)), format(Math.atanh(u)),
    Math.sqrt(a), Math.floor(x), Math.fround(x), x % 3);
}
console.log(Math.round(-0.1), Object.is(Math.round(-0.1), -0));
