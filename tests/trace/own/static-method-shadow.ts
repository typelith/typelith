// A static method that a subclass inherits can be replaced there: every way to call it finds the new one, and the base class keeps its own.
type Now = { now: () => number };
const put = (o: Now): void => { o.now = () => 42; };
class A { static now(): number { return 1; } static viaThis(): number { return this.now(); } }
class B extends A {}
class C extends B {}
class D extends B { static override now(): number { return super.now() + 100; } }
put(B);
console.log(B.now(), B.viaThis(), A.now(), A.viaThis(), C.now(), C.viaThis(), D.now(), D.viaThis());
const f = B.now, K: typeof A = B;
console.log(f(), K.now());
class Clock extends Date {}
put(Clock);
console.log(Clock.now(), Date.now() > 42);
