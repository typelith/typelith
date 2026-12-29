// Soundness probe v1. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function lt<T extends string>(a: T, b: T): boolean { return a < b; }
console.log(lt("a", "b"));
const u: unknown = "1";
console.log([1, 2, 3, 4].slice(u as number).length);
