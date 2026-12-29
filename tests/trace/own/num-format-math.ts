// @deviation: #34 — The hyperbolic functions of Rust libm differ from V8's rounding by 1 ULP.
// Number.prototype.toExponential / toPrecision; Math constants, inverse / hyperbolic
// functions, expm1 / log1p; Object.is; Object.keys/values/entries on strings; Promise.try.
console.log((1.25).toPrecision(2), (123.456).toExponential(2), (0.000123).toPrecision(2), (123456).toPrecision(2), (0).toExponential(), (1e21).toPrecision(3));
console.log((-1.5).toExponential(0), (255).toExponential(), (0.1).toPrecision(21), (5e-324).toExponential(3), (1.005).toPrecision(3), (0).toPrecision(4), (-0.00001).toPrecision(1));
console.log(Math.SQRT2, Math.SQRT1_2, Math.LOG2E, Math.LOG10E);
for (const x of [-1, -0.5, 0, 1e-10, 0.3, 0.999, 1]) console.log(x, Math.asin(x), Math.acos(x), Math.atanh(x));
for (const x of [-30, -1, -1e-8, 0, 0.5, 2, 20, 700, 710]) console.log(x, Math.sinh(x), Math.cosh(x), Math.tanh(x), Math.asinh(x), Math.expm1(x));
for (const x of [1, 1.0000001, 2, 1e10]) console.log(x, Math.acosh(x), Math.log1p(x), Math.cbrt(x));
console.log(Math.log1p(-1), Math.acosh(0.5), Math.atanh(2), Math.cbrt(-27));
const r = Math.random();
console.log(r >= 0 && r < 1);
console.log(Object.is(NaN, NaN), Object.is(0, -0), Object.is("a", "a"), Object.keys("ab"), Object.values("ab"), Object.entries("ab"));
async function main(): Promise<void> {
  console.log(await Promise.try(() => 5), await Promise.try((a: number, b: number) => a + b, 2, 3));
  try {
    await Promise.try(() => {
      throw new RangeError("tried");
    });
  } catch (e) {
    console.log((e as Error).message);
  }
}
main();
