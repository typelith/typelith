// Soundness probe h19_nested_obj_field. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class Pt { x: number = 0; }
class Holder { p: Pt = new Pt(); }
const h = new Holder();
const g: { p: { x: number | string } } = h;
g.p.x = "s";
console.log(h.p.x, typeof h.p.x);
