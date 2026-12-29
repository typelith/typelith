// A constructor that returns inside its own try, inlined into a derived class's super() call: the derived fields stay in place.
class Base { a: number; constructor(n: number) { this.a = n; try { if (n > 1) return; this.a += 1; } catch { this.a = -1; } finally { this.a += 10; } } }
class Derived extends Base { b = 7; constructor(n: number) { super(n); this.b += this.a; } }
class Same { v: number; constructor(n: number) { this.v = n; try { if (n > 1) return this; this.v = -n; } catch { this.v = 99; } } }
class Sub extends Same { w = 3; constructor(n: number) { super(n); this.w += this.v; } }
for (let i = 0; i < 4; i++) { const d = new Derived(i), s = new Sub(i); console.log(d.a, d.b, s.v, s.w, d instanceof Derived, s instanceof Sub); }
