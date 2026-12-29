// Soundness probe h10_iface_method_bivariance. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
interface I { f(x: number | string): string }
const impl = { f(x: number): string { return "n" + (x + 1); } };
const i: I = impl;
console.log(i.f("s"));
