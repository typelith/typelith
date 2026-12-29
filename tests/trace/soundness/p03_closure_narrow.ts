// Soundness probe p03_closure_narrow. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
let v: number | string = 1;
const set = (): void => { v = "s"; };
if (typeof v === "number") { set(); console.log(v + 1); }
