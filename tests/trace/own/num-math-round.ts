// Math rounding helpers and abs/sign/min/max.
const xs = [2.5, -2.5, 3.5, -3.5, 0.49999999999999994, -0.5, 1.4, -1.6, 0, -0];
for (const x of xs) {
  console.log(x, Math.floor(x), Math.ceil(x), Math.round(x), Math.trunc(x));
}
console.log(Math.abs(-3), Math.abs(3), Math.abs(-0), Math.abs(-Infinity));
console.log(Math.sign(-3), Math.sign(5), Math.sign(0), Math.sign(-0), Math.sign(NaN));
console.log(Math.min(3, 1, 2), Math.max(3, 1, 2), Math.min(), Math.max());
console.log(Math.min(1, NaN), Math.max(-0, 0), Math.min(0, -0));
console.log(Math.floor(-Infinity), Math.round(NaN), Math.ceil(-0.5), Math.round(2 ** 52 + 0.5));
