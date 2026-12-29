// Number.prototype.toFixed.
const xs = [0, 1, -1, 1.005, 1.45, 1.55, 2.5, 123.456, -0.0001, 0.000001, 1e20, 1e21, 99.995];
for (const x of xs) {
  console.log(x.toFixed(), x.toFixed(0), x.toFixed(1), x.toFixed(2), x.toFixed(5));
}
console.log((0.5).toFixed(0), (1.5).toFixed(0), (-1.5).toFixed(0), (-0).toFixed(2));
console.log(NaN.toFixed(2), Infinity.toFixed(1), (1 / 3).toFixed(20));
