// Abstract classes and abstract methods.
abstract class Expr {
  abstract eval(): number;
  abstract show(): string;
  twice(): number {
    return this.eval() * 2;
  }
}
class Num extends Expr {
  constructor(readonly v: number) {
    super();
  }
  eval(): number {
    return this.v;
  }
  show(): string {
    return String(this.v);
  }
}
class Add extends Expr {
  constructor(readonly l: Expr, readonly r: Expr) {
    super();
  }
  eval(): number {
    return this.l.eval() + this.r.eval();
  }
  show(): string {
    return `(${this.l.show()} + ${this.r.show()})`;
  }
}
class Mul extends Expr {
  constructor(readonly l: Expr, readonly r: Expr) {
    super();
  }
  eval(): number {
    return this.l.eval() * this.r.eval();
  }
  show(): string {
    return `${this.l.show()} * ${this.r.show()}`;
  }
}
const e: Expr = new Add(new Num(2), new Mul(new Num(3), new Add(new Num(4), new Num(-1))));
console.log(e.show(), "=", e.eval(), e.twice());
