// console.log of class instances: `ClassName { fields }`, empty `ClassName {}`.
class Point {
  constructor(public x: number, public y: number) {}
}
class Empty {}
class Named {
  name = "n";
  inner = new Point(1, 2);
  list: Point[] = [new Point(3, 4)];
  nothing: Empty = new Empty();
}
class Sub extends Point {
  z = 3;
}
console.log(new Point(1, 2));
console.log(new Empty());
console.log(new Named());
console.log(new Sub(5, 6));
console.log([new Point(0, 0), new Empty()]);
console.log({ p: new Point(7, 8) });
class Wrap {
  w: Wrap | null = null;
  depth = 0;
}
const w = new Wrap();
w.w = new Wrap();
w.w.w = new Wrap();
w.w.w.w = new Wrap();
console.log(w);
