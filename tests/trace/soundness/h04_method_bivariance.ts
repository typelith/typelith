// Soundness probe h04_method_bivariance. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class A { m(x: number | string): string { return typeof x; } }
class B extends A { override m(x: number): string { return "B " + (x + 1); } }
const a: A = new B();
console.log(a.m("s"));
