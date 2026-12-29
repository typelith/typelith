// Soundness probe h11_type_guard_lie. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
function isNum(x: unknown): x is number { return true; }
const u: unknown = "str";
if (isNum(u)) { const n: number = u; console.log(n + 1, typeof n); }
