// object literals (shapes), property access through interfaces and structural types, `in`, omitted optional properties, closures in properties called as methods, tuples
interface Point {
  x: number;
  y: number;
}
interface Named {
  name: string;
  tag?: string;
}
class Pixel {
  x: number;
  y: number;
  color: string;
  constructor(x: number, y: number, color: string) {
    this.x = x;
    this.y = y;
    this.color = color;
  }
}
function norm1(p: Point): number {
  return Math.abs(p.x) + Math.abs(p.y);
}
function move(p: Point, dx: number): void {
  p.x = p.x + dx;
}
const a = { x: 3, y: -4 };
const b: Point = { y: 1, x: 2 };
const px = new Pixel(5, 6, "red");
console.log(norm1(a), norm1(b), norm1(px));
move(a, 10);
move(px, 1);
console.log(a.x, px.x, "x" in a, "z" in a, "color" in px);
const n1: Named = { name: "n1" };
const n2: Named = { name: "n2", tag: "t" };
console.log(n1.name, n1.tag, n2.tag);
const ops = {
  add: (p: number, q: number): number => p + q,
  neg: (p: number): number => -p,
  scale: 2,
};
console.log(ops.add(1, 2), ops.neg(5), ops.add(ops.scale, ops.scale));
const nested = { inner: { v: 7 }, list: [1, 2, 3] };
nested.inner.v = nested.inner.v * 2;
console.log(nested.inner.v, nested.list.length, nested.list[1]);
const pair: [string, number] = ["a", 1];
const triple: [number, number, number] = [1, 2, 3];
console.log(pair[0], pair[1], pair.length, triple[0] + triple[1] + triple[2]);
function minMax(xs: number[]): [number, number] {
  let lo = xs[0]!;
  let hi = xs[0]!;
  for (const x of xs) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return [lo, hi];
}
const mm = minMax([3, 1, 4, 1, 5]);
console.log(mm[0], mm[1]);
