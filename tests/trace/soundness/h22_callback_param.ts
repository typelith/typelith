// Soundness probe h22_callback_param. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function each(xs: unknown[], f: (x: unknown) => void): void { for (const x of xs) f(x); }
const g = (x: number): void => { console.log(x + 1); };
each(["s"], g as (x: unknown) => void);
