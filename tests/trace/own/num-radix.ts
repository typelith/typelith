// Number.prototype.toString with a radix.
const ns = [0, 1, 255, 256, -255, 1000000, 4294967295, 2 ** 53 - 1];
for (const n of ns) {
  console.log(n.toString(2), n.toString(8), n.toString(16), n.toString(36), n.toString());
}
console.log((0.5).toString(2), (0.1).toString(2), (-0.75).toString(16), (3.25).toString(8));
console.log((255).toString(16).toUpperCase(), (35).toString(36), (36).toString(36));
console.log(NaN.toString(2), Infinity.toString(16), (-0).toString(2));
