// Objects are references: aliasing and mutation through aliases.
interface Box {
  v: number;
}
const a: Box = { v: 1 };
const b = a;
b.v = 2;
console.log(a.v, a === b);
const c: Box = { v: 2 };
console.log(a === c, a.v === c.v);
const boxes: Box[] = [a, a, c];
for (const bx of boxes) bx.v++;
console.log(a.v, c.v);
function bump(x: Box): Box {
  x.v *= 10;
  return x;
}
console.log(bump(c) === c, c.v);
const holder = { inner: { v: 1 } };
const inner = holder.inner;
holder.inner = { v: 99 };
console.log(inner.v, holder.inner.v);
