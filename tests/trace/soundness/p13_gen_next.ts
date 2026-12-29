// Soundness probe p13_gen_next. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function* g(): Generator<number, void, number> { const v = yield 1; console.log(v + 1); }
const it = g();
const it2: Generator<number, void, unknown> = it;
it2.next(); it2.next("x");
