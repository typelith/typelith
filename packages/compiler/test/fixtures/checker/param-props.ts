class Base {
  constructor(readonly id: number) {}
  describe(): string {
    return "base " + this.id;
  }
}
class Point extends Base {
  z: number = 5;
  constructor(public x: number, private y: number, id: number, protected scale = 2) {
    super(id);
  }
  sum(): number {
    return (this.x + this.y + this.z) * this.scale;
  }
}
const p = new Point(1, 2, 7);
console.log(p.sum(), p.describe(), p.x, p.id);
