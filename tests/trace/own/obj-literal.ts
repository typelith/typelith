// Object literals typed by interfaces and type aliases.
interface Point {
  x: number;
  y: number;
}
type Size = { w: number; h: number };
const p: Point = { x: 1, y: 2 };
const s: Size = { w: 10, h: 20 };
console.log(p.x, p.y, s.w * s.h);
p.x = 5;
console.log(p.x + p.y);
function mid(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
const m = mid(p, { x: -1, y: 0 });
console.log(m.x, m.y);
const x = 3;
const y = 4;
const short: Point = { x, y };
console.log(short.x, short.y);
const anon = { label: "hi", count: 2, ok: true };
console.log(anon.label, anon.count, anon.ok);
anon.count += 40;
console.log(anon.count);
