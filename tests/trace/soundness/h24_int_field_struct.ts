// Soundness probe h24_int_field_struct. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class P { x: number = 0; y: number = 0; }
function mk(): { x: number; y: number | null } { return new P(); }
const o = mk();
o.y = null;
console.log(o.y);
