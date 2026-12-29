// Soundness probe h02_prop_cov. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class C { v: number = 1; }
const c = new C();
const o: { v: number | string } = c;
o.v = "x";
console.log(c.v, typeof c.v);
