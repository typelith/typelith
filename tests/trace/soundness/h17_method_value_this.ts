// Soundness probe h17_method_value_this. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class C { x = 3; get(): number { return this.x; } }
const f = new C().get;
try { console.log(f()); } catch (e) { console.log("threw"); }
