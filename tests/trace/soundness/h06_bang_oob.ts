// Soundness probe h06_bang_oob. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const a: number[] = [1];
const x: number = a[5]!;
console.log(x, typeof x);
