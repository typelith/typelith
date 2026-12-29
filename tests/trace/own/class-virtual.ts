// Virtual dispatch through base-typed variables and methods calling overridden methods.
class Shape {
  area(): number {
    return 0;
  }
  name(): string {
    return "shape";
  }
  report(): string {
    return `${this.name()} area=${this.area().toFixed(2)}`;
  }
}
class Circle extends Shape {
  constructor(private r: number) {
    super();
  }
  override area(): number {
    return Math.PI * this.r * this.r;
  }
  override name(): string {
    return "circle";
  }
}
class Rect extends Shape {
  constructor(protected w: number, protected h: number) {
    super();
  }
  override area(): number {
    return this.w * this.h;
  }
  override name(): string {
    return "rect";
  }
}
class Square extends Rect {
  constructor(s: number) {
    super(s, s);
  }
  override name(): string {
    return "square";
  }
}
const shapes: Shape[] = [new Shape(), new Circle(1), new Rect(2, 3), new Square(4)];
let total = 0;
for (const s of shapes) {
  console.log(s.report());
  total += s.area();
}
console.log(total.toFixed(3));
let base: Shape = new Circle(2);
console.log(base.name());
base = new Square(1);
console.log(base.name(), base.area());
const r: Rect = new Square(3);
console.log(r.name(), r.area());
