// Soundness probe c09_generic_cmp. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function add<T extends number>(a: T, b: T): number { return a + b; }
console.log(add("1" as unknown as number, 2));
