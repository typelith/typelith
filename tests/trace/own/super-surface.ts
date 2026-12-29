// surface forms of super.m(…) / super.x (SUPER_CALL / SUPER_GET): methods, constructors, arrow functions, nested arrows, grandparent implementations, generic bases, accessors.
class A {
  tag = "A";
  hi(n: number): string { return "A.hi" + n + this.tag; }
  get v(): number { return 1; }
  only(): string { return "A.only"; }
}
class B extends A {
  override hi(n: number): string { return "B>" + super.hi(n + 1); }
  override get v(): number { return super.v + 10; }
}
class C extends B {
  r: string;
  constructor() {
    super();
    this.tag = "C";
    this.r = super.hi(0) + "|" + super.only();
  }
  override hi(n: number): string {
    const f = (k: number): string => super.hi(n + k);
    const g = (): (() => string) => () => super.only() + super.v;
    return "C>" + f(100) + "/" + g()();
  }
  override get v(): number { const h = (): number => super.v * 2; return h(); }
  later(): () => string { return () => super.hi(7); }
}
class G<T> {
  constructor(public x: T) {}
  show(p: T): string { return "G:" + String(this.x as unknown) + String(p as unknown); }
}
class H extends G<number> {
  override show(p: number): string { return [1, 2].map((i) => super.show(p + i)).join(","); }
}
const c = new C();
console.log(c.r);
console.log(c.hi(1));
console.log(c.v, new B().v);
console.log(c.later()());
console.log(new H(5).show(1));
class K<T> extends G<T> {
  override show(p: T): string { const f = (): string => super.show(p); return "K>" + f(); }
}
console.log(new K<number>(3).show(4), new K<string>("s").show("t"), new K<boolean>(true).show(false));
