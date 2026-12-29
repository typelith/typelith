// Soundness probe x25_function_type. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const f: Function = (x: number): number => x + 1;
const r: string = f("a");
console.log(r, typeof r);
