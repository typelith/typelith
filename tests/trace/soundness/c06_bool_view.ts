// Soundness probe c06_bool_view. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class F { n: number = 3; }
const o = new F() as unknown as { n: boolean };
console.log(o.n, typeof o.n);
