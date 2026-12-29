// Printing of NaN, Infinity and negative zero.
console.log(NaN, Infinity, -Infinity, -0, 0);
console.log(0 / 0, 1 / 0, -1 / 0, 1 / -0, 1 / Infinity, -1 / Infinity);
console.log(Infinity - Infinity, Infinity * 0, Infinity + Infinity, -Infinity * -1);
console.log(-0 + 0, -0 - 0, -0 * 1, 0 * -1, Math.round(-0.4));
console.log(`${-0}`, String(-0), (-0).toString(), `${NaN}`, `${-Infinity}`);
console.log(Number.isNaN(NaN), Number.isNaN(5), isNaN(NaN), isFinite(Infinity), isFinite(3));
console.log(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY);
console.log(Object_is_neg_zero(-0), Object_is_neg_zero(0));
function Object_is_neg_zero(x: number): boolean {
  return x === 0 && 1 / x < 0;
}
