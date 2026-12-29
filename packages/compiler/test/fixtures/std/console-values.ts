// std console formatting: numbers, -0, strings, arrays, objects, class instances, Map, nesting
class Point {
  x: number;
  y: number;
  constructor(x: number, y: number) {
    this.x = x;
    this.y = y;
  }
}
console.log(1, -0, 2.5, "two", true, null, undefined);
console.log([1, 2, 3], { a: 1, b: "x" }, new Point(3, 4));
const m = new Map<string, number>();
m.set("k", 1);
console.log(m, [[1, [2, [3]]]]);
function f(a: number, b = 2, ...rest: number[]): number {
  return a + b + rest.length;
}
console.log(f.length, f.name, f(1), String(42), [1, 2, 3].reduce((acc, x) => acc + x, 0));
