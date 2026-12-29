// The dynamic-`this` probes split out of arr-es2023.ts (this-typed callbacks with a thisArg);
const xs = [3, 1, 4, 1, 5, 9, 2, 6];
const counter = { n: 0 };
xs.forEach(function (this: { n: number }, x: number) {
  this.n += x;
}, counter);
const shifted = xs.map(function (this: { n: number }, x: number) {
  return x + this.n;
}, counter);
console.log(counter.n, shifted);
export {};
