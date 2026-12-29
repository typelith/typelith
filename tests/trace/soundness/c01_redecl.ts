// Soundness probe c01_redecl. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class A { v: number | string = "a"; setS(): void { this.v = "s"; } getV(): number | string { return this.v; } }
class B extends A { override v: number = 1; }
const b = new B(); b.setS();
console.log(b.v, b.getV());
