// Soundness probe z03_array_widen_as. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
// explicit widening with `as` at the flow site: compiles; the write is checked at run time
const a: number[] = [1, 2];
const b = a as unknown[];
console.log(b.length);
b.push("x");
console.log(a.length, a[2], typeof a[2]);
