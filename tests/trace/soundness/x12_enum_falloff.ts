// Soundness probe x12_enum_falloff. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
enum E { A, B }
function name(e: E): string {
  switch (e) { case E.A: return "a"; case E.B: return "b"; }
}
const n: number = 7;
const r = name(n);
console.log(r, typeof r);
