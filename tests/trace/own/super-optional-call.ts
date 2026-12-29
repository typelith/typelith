// Super.m?.() looks the method up on the base prototype, calls it with the current this,
// and short-circuits to undefined when the base has no such method (ts-conformance callChainWithSuper).
class Base {
  name = "base";
  m(): string { return "Base.m:" + this.name; }
  add(a: number, b: number): number { return a + b + (this.name === "derived" ? 100 : 0); }
  maybe?(): string;
  static s(): string { return "Base.s"; }
}
class Derived extends Base {
  override name = "derived";
  override m(): string { return "Derived.m"; }
  callM(): string | undefined { return super.m?.(); }
  callAdd(): number | undefined { return super.add?.(1, 2); }
  callMissing(): string | undefined { return super.maybe?.(); }
  callChain(): number | undefined { return super.m?.().length; }
  callNonOptional(): string { return super.m(); }
  static callS(): string | undefined { return super.s?.(); }
  arrow(): string | undefined { const f = () => super.m?.(); return f(); }
}
const d = new Derived();
console.log(d.callM());
console.log(d.callAdd());
console.log(d.callMissing());
console.log(d.callChain());
console.log(d.callNonOptional());
console.log(Derived.callS());
console.log(d.arrow());

// callChainWithSuper.ts (TypeScript conformance): an optional method read through super, by name and by element access
class A { method?(): string { return "A.method:" + this.tag; } tag = "a"; }
class B extends A {
  override tag = "b";
  method1(): string | undefined { return super.method?.(); }
  method2(): string | undefined { return super["method"]?.(); }
}
const b = new B();
console.log(b.method1(), b.method2());
// a base getter that yields a function or undefined: read once, then called with this or short-circuited
class G {
  reads = 0;
  on = true;
  get g(): ((n: number) => string) | undefined { this.reads++; return this.on ? (n: number) => "g" + n : undefined; }
}
class H extends G {
  call(n: number): string | undefined { return super.g?.(n); }
}
const hh = new H();
console.log(hh.call(1), hh.reads);
hh.on = false;
console.log(hh.call(2), hh.reads);

// controlFlowSuperPropertyAccess.ts: an optional method without a body is on no prototype; a guarded call skips it and
// an unguarded one throws a TypeError, as a call of undefined does
class P { protected m?(): void; }
class Q extends P {
  body(): string { return String(super.m && super.m()); }
  force(): string { try { super.m!(); return "called"; } catch (e) { return (e as Error).name; } }
}
console.log(new Q().body(), new Q().force());
