// JSON.parse<T> into interfaces, arrays and nested types (inferred from context or explicit).
interface Point {
  x: number;
  y: number;
}
interface Line {
  from: Point;
  to: Point;
  name: string;
  visible: boolean;
}
const p: Point = JSON.parse('{"x": 1.5, "y": -2}');
console.log(p.x + p.y, p);
const pts = JSON.parse<Point[]>('[{"x":1,"y":2},{"x":3,"y":4}]');
let sx = 0;
for (const q of pts) sx += q.x;
console.log(sx, pts.length, pts);
const line = JSON.parse<Line>('{"from":{"x":0,"y":0},"to":{"x":3,"y":4},"name":"diag","visible":true}');
console.log(line.name, line.to.x - line.from.x, line.visible, line);
const grid: number[][] = JSON.parse("[[1,2],[3,4],[]]");
console.log(grid.map((r) => r.length), grid[1]![1]);
const names: string[] = JSON.parse('["ann","bob"]');
console.log(names.join("+"), names.map((n) => n.toUpperCase()));
const flag = JSON.parse<boolean>("true");
console.log(flag ? "yes" : "no");
const s = JSON.parse<string>('"text"');
console.log(s.length);
