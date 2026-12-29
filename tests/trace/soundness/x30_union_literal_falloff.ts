// Soundness probe x30_union_literal_falloff. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
type E = 0 | 1;
function name(e: E): string {
  switch (e) { case 0: return "a"; case 1: return "b"; }
}
const n: number = 7;
const r = name(n as E);
console.log(r, typeof r);
