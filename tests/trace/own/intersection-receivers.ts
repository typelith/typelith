// member access on intersection types and untyped receivers (no single-member view is created; GET / SET / CALL_METHOD are dispatched by core)
type P = { x: number } & { y: number };
const p: P = { x: 1, y: 2 };
p.x += 10;
p.y = p.x * 2;
console.log(p.x, p.y, p.x + p.y);

type Q = { v: number } & { f(k: number): number; g: (k: number) => number };
const q: Q = {
  v: 3,
  f(k: number): number {
    return this.v + k;
  },
  g: (k: number): number => k * 2,
};
console.log(q.f(1), q.g(5));

function sumAB<T extends { a: number }>(t: T & { b: number }): number {
  return t.a + t.b;
}
console.log(sumAB({ a: 4, b: 5 }));

class Pt {
  x = 1;
  y = 2;
  norm1(): number {
    return Math.abs(this.x) + Math.abs(this.y);
  }
}
function tagged(o: Pt & { y: number }): number {
  o.x = -7;
  return o.norm1() + o.y;
}
console.log(tagged(new Pt()));

// intersection with an array member: index and length are still array accesses
type Tagged = number[] & { label?: string };
const arr: Tagged = [5, 6, 7];
console.log(arr.length, arr[1]);

// destructuring from a type parameter source (unknown in the IR)
function parts<T extends { k: number; s: string; missing?: number }>(t: T): string {
  const { k, s, missing } = t;
  return k + s + missing;
}
console.log(parts({ k: 4, s: "str" }), parts({ k: 1, s: "t", missing: 2 }));

// R1 finite shape keys must not intercept numeric indexing through an array intersection.
function updateTagged(a: Tagged, i: number, k: 0 | 1): void {
  a[i] = 20;
  a[k] = a[k]! + 3;
  console.log(a[0], a[1], a[i], a.length);
}
updateTagged(arr, 1, 0);
