// Class getters / setters (instance and static), through interfaces and in subclasses.
class Temp {
  private c = 0;
  static count = 0;
  get f(): number { return this.c * 9 / 5 + 32; }
  set f(v: number) { this.c = (v - 32) * 5 / 9; Temp.count++; }
  get celsius(): number { return this.c; }
  static get total(): number { return Temp.count; }
  static set total(v: number) { Temp.count = v; }
}
const t = new Temp();
t.f = 212;
console.log(t.celsius, t.f);
t.f += 18;
console.log(t.celsius.toFixed(2), Temp.total);
Temp.total = 10;
Temp.total++;
console.log(Temp.total);
console.log(t, JSON.stringify(t), Object.keys(t));

interface HasArea { readonly area: number; name: string }
class Sq implements HasArea {
  constructor(private s: number) {}
  get area(): number { return this.s * this.s; }
  get name(): string { return "sq" + this.s; }
  set name(v: string) { this.s = v.length; }
}
class Circ implements HasArea {
  name = "circle";
  constructor(private r: number) {}
  get area(): number { return Math.round(3.14159 * this.r * this.r); }
}
const shapes: HasArea[] = [new Sq(3), new Circ(2)];
for (const s of shapes) console.log(s.name, s.area);
shapes[0]!.name = "abcde";
console.log(shapes[0]!.name, shapes[0]!.area);

abstract class Base {
  abstract get kind(): string;
  describe(): string { return `I am ${this.kind}`; }
}
class D1 extends Base { get kind(): string { return "d1"; } }
class D2 extends D1 { override get kind(): string { return "d2:" + new D1().kind; } }
console.log(new D1().describe(), new D2().kind.startsWith("d2"));

