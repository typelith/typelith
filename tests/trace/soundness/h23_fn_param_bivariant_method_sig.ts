// Soundness probe h23_fn_param_bivariant_method_sig. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
interface H { handle(x: number | string): void }
class N implements H { handle(x: number): void { console.log("N", x * 2); } }
const h: H = new N();
h.handle("s");
