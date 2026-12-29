// A type alias and a function may share a name (types and values are separate namespaces).
type func = () => void;
function func(): void {
  console.log("func called");
}
const f: func = func;
f();
type Point = { x: number; y: number };
function Point(x: number, y: number): Point {
  return { x, y };
}
console.log(Point(1, 2));
