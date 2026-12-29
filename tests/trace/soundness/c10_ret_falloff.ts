// Soundness probe c10_ret_falloff. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class D { n = 1; }
function f(k: number): D { if (k > 0) return new D(); throw new Error("x"); }
const ds: D[] = [];
const x = ds[0] as D;
console.log(x === undefined, x);
