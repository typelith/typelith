// JSON.stringify of class instances: own fields (base class first), methods are not data.
class Point {
  constructor(public x: number, public y: number) {}
  norm(): number {
    return Math.sqrt(this.x * this.x + this.y * this.y);
  }
}
class Point3 extends Point {
  z: number;
  constructor(x: number, y: number, z: number) {
    super(x, y);
    this.z = z;
  }
}
class Empty {}
class Holder {
  items: Point[] = [new Point(1, 2)];
  label: string | undefined = undefined;
  tag = "h";
}
console.log(JSON.stringify(new Point(3, 4)), new Point(3, 4).norm());
console.log(JSON.stringify(new Point3(1, 2, 3)));
console.log(JSON.stringify(new Empty()));
console.log(JSON.stringify(new Holder()));
console.log(JSON.stringify([new Point(0, 0), new Empty()]));
console.log(JSON.stringify(new Map<string, number>()), JSON.stringify(new Set<number>()));
const m = new Map<string, number>();
m.set("a", 1);
console.log(JSON.stringify({ m: m, s: new Set<number>() }));
