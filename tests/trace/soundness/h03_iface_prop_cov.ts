// Soundness probe h03_iface_prop_cov. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
interface P { v: number }
interface Q { v: number | string }
const p: P = { v: 1 };
const q: Q = p;
q.v = "x";
console.log(p.v, typeof p.v);
