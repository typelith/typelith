// Soundness probe h20_bool_field. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class F { on: boolean = false; }
const f = new F();
const o: { on: boolean | number } = f;
o.on = 7;
console.log(f.on, typeof f.on);
