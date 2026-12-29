// Soundness probe x24_iter_any. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function* g(): Generator<number> { yield 1; }
const it = g();
it.next();
const v = it.next().value;
const s: string = v;
console.log(s, typeof s);
