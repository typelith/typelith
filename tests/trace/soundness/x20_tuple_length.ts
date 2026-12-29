// Soundness probe x20_tuple_length. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const t: [number, number] = [1, 2];
t.push(3);
const n = t.length;
console.log(n, n === 2, (t as number[])[2]);
