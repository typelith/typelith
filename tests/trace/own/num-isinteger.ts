// Number predicates.
const vals = [0, -0, 1, 1.5, -7, 2 ** 53, 2 ** 53 + 2, NaN, Infinity, 1e300, 5e-324];
for (const v of vals) {
  console.log(v, Number.isInteger(v), Number.isSafeInteger(v), Number.isFinite(v), Number.isNaN(v));
}
console.log(Number.isInteger("5"), Number.isFinite("5"), Number.isNaN("x"));
console.log(Number.MAX_VALUE, Number.MIN_VALUE, Number.EPSILON);
