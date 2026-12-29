// Soundness probe h05_as_cast. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const u: unknown = "hello";
const n = u as number;
console.log(n, typeof n);
