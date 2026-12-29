// Soundness probe x14_readonly_to_mutable. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class P { readonly x: number = 1; }
const p = new P();
const m: { x: number } = p;
m.x = 5;
console.log(p.x);
const q: Readonly<{ y: number }> = { y: 1 };
const w: { y: number } = q;
w.y = 6;
console.log(q.y);
