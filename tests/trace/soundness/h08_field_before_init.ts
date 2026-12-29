// Soundness probe h08_field_before_init. Criterion: "same as V8JS, or the output is a line prefix of the V8JS output and ends with TypeError".
class A { constructor() { this.show(); } show(): void {} }
class B extends A { x: number = 5; override show(): void { console.log("show", this.x, typeof this.x); } }
new B();
