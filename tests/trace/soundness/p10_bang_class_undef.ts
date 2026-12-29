// Soundness probe p10_bang_class_undef. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class C { n = 1; }
const m = new Map<string, C>();
const c = m.get("k")!;
console.log(c === undefined, c === null);
