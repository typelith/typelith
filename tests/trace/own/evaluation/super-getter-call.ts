// `super.f()` where f is a getter: the getter runs, then what it returned is called with the current `this`.
class Base {
  tag = "base";
  get f() { console.log("get"); return () => { console.log("call"); return 7; }; }
  get withThis(): (this: Base, n: number) => string { return function (this: Base, n: number) { return this.tag + n; }; }
  get broken(): (n: number) => number { throw new Error("getter threw"); }
  plain(n: number) { return this.tag + n; }
  static get s() { return (n: number) => n + 1; }
}
function arg(n: number) { console.log("argument", n); return n; }
class Child extends Base {
  override tag = "child";
  run() { return super.f(); }
  mine() { return super.withThis(arg(1)); }
  direct() { return super.plain(arg(2)); }
  fails() { try { return super.broken(arg(3)); } catch (e) { return (e as Error).message; } }
  static t() { return super.s(arg(4)); }
}
const c = new Child();
console.log(c.run());
console.log(c.mine());
console.log(c.direct());
console.log(c.fails());
console.log(Child.t());
export {};
