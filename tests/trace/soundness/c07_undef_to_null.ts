// Soundness probe c07_undef_to_null. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class D { n = 1; }
const m = new Map<string, D | null>();
const v: D | null = m.get("k") as D | null;
console.log(v === null, v === undefined, v);
