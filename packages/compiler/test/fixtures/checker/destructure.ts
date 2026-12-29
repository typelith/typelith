const point = { x: 1, y: 2, z: 3 };
const { x, y: why, ...rest } = point;
const [first, , third = 30, ...others] = [10, 20, undefined, 40, 50];
function sum({ a, b = 2 }: { a: number; b?: number }, [c, d]: [number, number] = [0, 0]): number {
  return a + b + c + d;
}
let p = 1;
let q = 2;
[p, q] = [q, p];
let obj = { m: 0 };
({ x: obj.m } = point);
for (const [k, v] of [["a", 1] as [string, number], ["b", 2] as [string, number]]) console.log(k, v);
console.log(x, why, rest.z, first, third, others.length, sum({ a: 1 }), sum({ a: 1, b: 1 }, [3, 4]), p, q, obj.m);
