// Soundness probe x13a_overload_num. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function f(x: number): number;
function f(x: string): string;
function f(x: number | string): number | string { return typeof x === "string" ? 1 : "n"; }
const k: number = f(2);
console.log(k + 1, typeof k);
