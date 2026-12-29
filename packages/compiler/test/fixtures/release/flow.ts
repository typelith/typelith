// release regression (type flow): receivers narrowed through return values, enclosing function parameters and block parameters are devirtualized; same-named multiple implementations and functions taken as values keep dispatch;
// bivariant parameters called directly through type flow still check arguments against the implementation's parameter types (TypeError).
abstract class Expr { abstract ev(): number; abstract show(): string; }
class Num extends Expr {
  v: number;
  constructor(v: number) { super(); this.v = v; }
  ev(): number { return this.v; }
  show(): string { return `${this.v}`; }
}
class Neg extends Expr {
  x: Expr;
  constructor(x: Expr) { super(); this.x = x; }
  ev(): number { return -this.x.ev(); }
  show(): string { return `-(${this.x.show()})`; }
}
function mk(v: number): Expr { return new Num(v); }
function twice(n: Expr): number { return n.ev() * 2; }
function pick(c: boolean): Expr { return c ? new Num(7) : new Num(8); }
function loop(k: number): number {
  let n: Expr = mk(1);
  let s = 0;
  for (let i = 0; i < k; i++) {
    s += n.ev();
    n = new Num(i);
  }
  return s;
}
function both(c: boolean): string { const n: Expr = c ? mk(2) : new Neg(mk(3)); return n.show(); }
function escaped(n: Expr): string { return n.show(); }
const f = escaped;
console.log(twice(mk(3)), pick(true).ev(), pick(false).show(), loop(5), both(true), both(false), f(new Neg(new Num(4))), escaped(mk(9)));

class Animal { name(): string { return "animal"; } }
class Dog extends Animal { bark(): string { return "woof"; } }
class Cat extends Animal {}
abstract class Handler { abstract handle(a: Animal): string; }
class DogHandler extends Handler {
  override handle(d: Dog): string { return d.bark(); }
}
function dispatch(h: Handler, a: Animal): string { return h.handle(a); }
console.log(dispatch(new DogHandler(), new Dog()));
try {
  console.log(dispatch(new DogHandler(), new Cat()));
} catch (e) {
  console.log("bivariant via flow: TypeError", e instanceof TypeError);
}
function maybe(c: boolean): Animal | undefined { return c ? new Dog() : undefined; }
try {
  console.log(maybe(true)!.name(), maybe(false)!.name());
} catch (e) {
  console.log("undefined receiver: TypeError", e instanceof TypeError);
}
