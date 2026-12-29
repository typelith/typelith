// Fields, constructor, methods.
class Point {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
  len(): number {
    return Math.sqrt(this.x * this.x + this.y * this.y);
  }
  add(o: Point): Point {
    return new Point(this.x + o.x, this.y + o.y);
  }
  scale(k: number): void {
    this.x *= k;
    this.y *= k;
  }
  str(): string {
    return `(${this.x}, ${this.y})`;
  }
}
const p = new Point(3, 4);
console.log(p.x, p.y, p.len());
const q = p.add(new Point(1, -1));
console.log(q.str());
q.scale(2);
console.log(q.str(), p.str());
q.x = 0.5;
console.log(q.str());
const pts: Point[] = [];
for (let i = 0; i < 4; i++) pts.push(new Point(i, i * i));
console.log(pts.map((pt) => pt.str()).join(" "));
