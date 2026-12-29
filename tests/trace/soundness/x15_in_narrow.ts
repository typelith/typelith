// Soundness probe x15_in_narrow. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
type A = { a: number };
type B = { b: string };
function f(v: A | B): string { return "a" in v ? String(v.a + 1) : v.b; }
const wide = { b: "x", a: "s" };
console.log(f(wide));
