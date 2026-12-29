// Soundness probe p02_union_libcall. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function f(x: string | number[]): number { return x.slice(1).length; }
console.log(f("abc"), f([1, 2, 3]));
