// Interfaces satisfied structurally by classes and object literals alike.
interface Shape {
  area(): number;
  name: string;
}
class Sq {
  name = "square";
  constructor(private s: number) {}
  area(): number {
    return this.s * this.s;
  }
}
class Circ {
  constructor(public name: string, private r: number) {}
  area(): number {
    return 3 * this.r * this.r;
  }
}
const lit: Shape = {
  name: "literal",
  area(): number {
    return 42;
  },
};
const arrowLit: Shape = { name: "arrow", area: () => 7 };
const shapes: Shape[] = [new Sq(3), new Circ("circle", 2), lit, arrowLit];
for (const s of shapes) console.log(s.name, s.area());
const total = shapes.reduce((a, s) => a + s.area(), 0);
console.log(total);
