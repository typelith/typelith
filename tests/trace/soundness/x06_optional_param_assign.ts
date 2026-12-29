// Soundness probe x06_optional_param_assign. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
const f = (x?: number): string => (x === undefined ? "u" : typeof x + ":" + String(x + 1));
const g: () => string = f;
const h: (x: string) => string = g;
console.log(h("s"));
