// Const aliases of built-in globals and classes (const M = Math, const P = Promise, const F = Foo).
const P = Promise;
const M = Math;
const J = JSON;
const N = Number;
const C = console;
class Foo { constructor(public v: number) {} static make(): Foo { return new Foo(3); } }
const F = Foo;
P.resolve(1).then((v) => C.log("resolved", v));
C.log(M.max(1, 2), M.PI > 3, J.stringify({ a: [1] }), N.isInteger(4), N.MAX_SAFE_INTEGER);
C.log(new F(2).v, F.make().v);
function g(): void {
  const Mm = Math;
  console.log(Mm.floor(2.5));
}
g();
function h(): number[] {
  const Mx = Math;
  const Cls = Foo;
  return [1.5, 2.5].map((x) => Mx.round(x) + new Cls(1).v);
}
console.log(h());
