// Soundness probe x13b_overload_str. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function f(x: number): number;
function f(x: string): string;
function f(x: number | string): number | string { return typeof x === "string" ? 1 : "n"; }
const s: string = f("a");
console.log(s, typeof s);
