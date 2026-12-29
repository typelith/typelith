// Soundness probe p09_eq_undef_after_bang. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const a: number[] = [1];
const v = a[3]!;
console.log(v === undefined, v ?? 7, typeof v);
