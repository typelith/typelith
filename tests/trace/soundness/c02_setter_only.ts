// Soundness probe c02_setter_only. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class C { set x(v: number) {} }
const c = new C();
const o: { x: number } = c;
console.log(c.x, o.x, typeof o.x);
