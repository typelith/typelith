// Soundness probe h16_optional_param_fn. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function call(f: (a: number, b: number) => number): number { return f(1, 2); }
const g = (a: number): number => a * 10;
console.log(call(g));
