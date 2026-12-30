// A value the checker narrowed to `never` can be used anywhere. The branch is there for the day when the types were wrong: then the
// value has some other type, and using it as the declared one gives a TypeError.
type Shape = { k: "circle"; r: number } | { k: "square"; side: number };

function area(s: Shape): number {
  switch (s.k) {
    case "circle": return s.r;
    case "square": return s.side;
    default: return s;
  }
}
function label(s: Shape): string {
  if (s.k === "circle") return "c";
  if (s.k === "square") return "s";
  return s;
}
function flag(x: "a" | "b"): boolean {
  if (x === "a") return true;
  if (x === "b") return false;
  return x;
}
function code(x: "a" | "b"): number {
  if (x === "a") return 1;
  if (x === "b") return 2;
  return x;
}
function parity(x: 0 | 1): string {
  if (x === 0) return "even";
  if (x === 1) return "odd";
  return x;
}
class Box { v = 1; }
function box(x: number | string): Box {
  if (typeof x === "number") return new Box();
  if (typeof x === "string") return new Box();
  return x;
}
function nothing(x: number | string): undefined {
  if (typeof x === "number") return;
  if (typeof x === "string") return undefined;
  return x;
}
function twice(n: number): number { return n * 2; }
function used(x: number | string | boolean): number {
  if (typeof x === "number") return twice(x);
  if (typeof x === "string") return x.length;
  if (typeof x === "boolean") return x ? 1 : 0;
  const n: number = x;
  const b = new Box();
  b.v = x;
  const list: number[] = [x, n];
  return twice(x) + n + b.v + list.length;
}
console.log(area({ k: "circle", r: 2 }), area({ k: "square", side: 3 }), label({ k: "circle", r: 2 }), label({ k: "square", side: 3 }));
console.log(flag("a"), flag("b"), code("a"), code("b"), parity(0), parity(1), box(1).v, box("").v, nothing(1), nothing("a"));
console.log(used(2), used("abc"), used(true));

// The branch in a loop: nothing of it may run before it is reached
function total(xs: readonly (number | string)[]): number {
  let sum = 0;
  for (const x of xs) {
    if (typeof x === "number") sum += x;
    else if (typeof x === "string") sum += x.length;
    else sum += twice(x);
  }
  return sum;
}
console.log(total([1, "ab", 3]));

function constant(x: string | number, n: number): number {
  let sum = 0;
  for (let i = 0; i < n; i++) {
    if (typeof x === "string") sum += x.length;
    else if (typeof x === "number") sum += x;
    else sum += twice(x);
  }
  return sum;
}
console.log(constant("ab", 3), constant(2, 3));

// The day when the types were wrong
function probe(name: string, node: unknown, f: () => unknown): void {
  let right: boolean;
  try { right = f() === node; } catch (e) { right = e instanceof TypeError; }
  console.log(name, right);
}
function claims<T>(x: unknown): x is T { return x !== undefined; }
const strange: unknown = { k: "line", r: 1 };
probe("number", strange, () => claims<Shape>(strange) ? area(strange) : 0);
probe("string", strange, () => claims<Shape>(strange) ? label(strange) : 0);
probe("boolean", 1, () => { const x: unknown = strange === undefined ? "a" : 1; return claims<"a" | "b">(x) ? flag(x) : 0; });
