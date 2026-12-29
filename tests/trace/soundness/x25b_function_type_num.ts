// Soundness probe x25b_function_type_num. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const f: Function = (x: number): number => x + 1;
const r: number = f("a");
console.log(r, typeof r);
