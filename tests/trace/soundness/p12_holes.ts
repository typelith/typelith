// Soundness probe p12_holes. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const a: number[] = [];
a.length = 2;
for (const x of a) console.log(x);
const b = new Array<number>(2);
for (const x of b) console.log(x);
