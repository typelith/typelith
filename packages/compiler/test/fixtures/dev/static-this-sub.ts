// this in static members is a run-time class value: subclasses override static fields / methods / accessors the base's static methods use through this, new this()
class Shape {
  static label = "shape";
  static sides(): number { return 0; }
  static get tag(): string { return `<${this.label}>`; }
  name: string;
  constructor(name: string) { this.name = name; }
  static describe(): string { return `${this.label}:${this.sides()}:${this.tag}`; }
  static make(n: string): Shape { return new this(n); }
  static count = 0;
  static bump(): number { this.count += 1; return this.count; }
  static later(): () => string { return () => this.label; }
}
class Square extends Shape {
  static override label = "square";
  static override sides(): number { return 4; }
  static override describe(): string { return "[" + super.describe() + "]"; }
}
class Tri extends Shape {
  static override sides(): number { return 3; }
  extra(): string { return "tri " + this.name; }
}
console.log(Shape.describe(), Square.describe(), Tri.describe());
const s = Square.make("a");
const t = Tri.make("b");
console.log(s instanceof Square, t instanceof Tri, s.name, (t as Tri).extra());
// writing an inherited static field through a subclass is in static-via-subclass.ts. Here writes go only through the declaring class
console.log(Shape.bump(), Shape.bump(), Shape.count, Square.count);
console.log(Square.later()(), Tri.later()());
const k: typeof Shape = Math.random() < 2 ? Square : Tri;
console.log(k.describe(), k.make("c") instanceof Square);
// own static accessors (direct call with the class value), this in static field initializers, static private methods using this
class Reg {
  static base = 10;
  static doubled = this.base * 2;
  static log: string[] = [];
  static #norm(v: number): number { return v + this.base; }
  static get total(): number { return this.#norm(this.doubled); }
  static set total(v: number) { this.log.push(`set ${v} via ${this.name}`); }
  static note = this.log.push(`init ${this.doubled}`);
}
Reg.total = 5;
console.log(Reg.total, Reg.doubled, Reg.log.join("; "));
