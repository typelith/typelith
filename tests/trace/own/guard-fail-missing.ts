// A value typed as Point but actually a class that does not satisfy the structure (no y), converted through `as unknown as`.
// After the guard fails the dispatch table is used; reading the missing y at a site that wants a number gives undefined in V8JS, and we throw TypeError at the narrowing check.
interface Point {
  x: number;
  y: number;
}
class P3 {
  constructor(public x: number, public y: number) {}
}
function norm1(p: Point): number {
  return Math.abs(p.x) + Math.abs(p.y);
}
console.log(norm1(new P3(3, -4)), norm1({ x: 1, y: 2 }));
class OnlyX {
  x = 7;
}
const fake = new OnlyX() as unknown as Point;
fake.x = 9;
console.log(fake.x);
console.log(fake.x, fake.y, norm1(fake));
