// Soundness probe c08_missing_arg. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function f(a: number, b: string): void { console.log(a, b, typeof b); }
const g = f as unknown as (a: number) => void;
g(1);
