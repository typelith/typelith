// JSON.parse<T> into discriminated unions and recursive types.
type Shape = { kind: "circle"; r: number } | { kind: "rect"; w: number; h: number } | { kind: "dot" };
function area(s: Shape): number {
  switch (s.kind) {
    case "circle":
      return Math.round(Math.PI * s.r * s.r);
    case "rect":
      return s.w * s.h;
    default:
      return 0;
  }
}
const shapes: Shape[] = JSON.parse('[{"kind":"rect","w":2,"h":3},{"kind":"circle","r":2},{"kind":"dot"}]');
for (const s of shapes) console.log(s.kind, area(s));
console.log(shapes);
interface Tree {
  value: number;
  children: Tree[];
}
function sum(t: Tree): number {
  let s = t.value;
  for (const c of t.children) s += sum(c);
  return s;
}
const t = JSON.parse<Tree>('{"value":1,"children":[{"value":2,"children":[]},{"value":3,"children":[{"value":4,"children":[]}]}]}');
console.log(sum(t));
console.log(t);
console.log(JSON.stringify(t));
