// A method or field may have the name `get$x`: it has nothing to do with the accessor x.
class A { get x() { return 1; } get$x() { return 2; } }
class B { get$x() { return 2; } get x() { return 1; } }
class S {
  static #v = 3;
  static get v() { return S.#v; }
  static set v(n: number) { S.#v = n; }
  static get$v() { return 4; }
  static set$v = 5;
  set$w = 6;
  seen = 0;
  set w(n: number) { this.seen = n; }
}
const a = new A(), b = new B(), s = new S();
console.log(a.x, a.get$x(), b.x, b.get$x());
S.v = 30; s.w = 7;
console.log(S.v, S.get$v(), S.set$v, s.set$w, s.seen);
const o = { get p() { return 1; }, get$p() { return this.p + 1; } };
console.log(o.p, o.get$p());
class Twice { get y() { return 1; } get ["y"]() { return 2; } get$y() { return 3; } }
console.log(new Twice().y, new Twice().get$y());
export {};
