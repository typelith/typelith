// Soundness probe c05_missing_typed. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const p = 5 as unknown as { v: number };
console.log(p.v);
const q = { w: 1 } as unknown as { v: number };
console.log(q.v);
