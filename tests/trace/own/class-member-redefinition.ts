// test262 language/computed-property-names/class/{method,accessor}: the computed key `['constructor']` is an ordinary method named
// "constructor" (not the constructor, and not the same declaration); for accessors of the same name, kind and placement (TS2300 does not flag duplicate computed keys) the later definition overrides
// (ClassDefinitionEvaluation defines in order; the earlier function is unobservable). Tested on a top-level class and a class local to a function.
class C1 {
  tag: string;
  constructor() { this.tag = "ctor"; }
  ['constructor'](): string { return "method " + this.tag; }
}
class C2 {
  ['constructor'](): string { return "first"; }
  constructor() {}
}
class C3 {
  *['constructor'](): Generator<number> { yield 1; yield 2; }
}
const c1 = new C1();
console.log(c1.tag, c1['constructor'](), new C2()['constructor'](), [...new C3()['constructor']()].join(","));
console.log((c1.constructor as unknown) === C1, typeof c1.constructor);

class D {
  get a(): string { return "A"; }
  get b(): string { throw new Error("first b getter is unreachable"); }
  get ['b'](): string { return "B"; }
  get c(): string { throw new Error("first c"); }
  get ['c'](): string { throw new Error("second c"); }
  get ['c'](): string { return "C"; }
  static get s(): string { return "s1"; }
  static get ['s'](): string { return "s2"; }
  get ['d'](): string { throw new Error("first d"); }
  get d(): string { return "D"; }
  set d(v: string) { console.log("set d", v); }
}
const d = new D();
console.log(d.a, d.b, d.c, d.d, D.s);
d.d = "x";

function local(): string {
  class L {
    constructor() {}
    ['constructor'](): string { return "local method"; }
    get x(): number { return 1; }
    get ['x'](): number { return 2; }
    static get n(): number { return 1; }
    static get ['n'](): number { return 3; }
  }
  class G {
    static v = 7;
    static { G.v += 1; }
    *['constructor'](): Generator<number> { yield G.v; }
  }
  const l = new L();
  return [l['constructor'](), l.x, L.n, [...new G()['constructor']()].join(",")].join(" ");
}
console.log(local());
