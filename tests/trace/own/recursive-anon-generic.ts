// Generic recursive anonymous types: a generic object alias that refers to itself and a generic
// union that comes back to itself through an array, instantiated at two type arguments.
type Box<T> = { v: T; next: Box<T> | null };
function len<T>(b: Box<T> | null): number { let n = 0; while (b !== null) { n++; b = b.next; } return n; }
console.log(len<string>({ v: "a", next: { v: "b", next: null } }));
type Nested<T> = T | readonly Nested<T>[];
function depth<T>(v: Nested<T>, leaf: (x: Nested<T>) => boolean): number {
  if (leaf(v)) return 0;
  let d = 0;
  for (const x of v as readonly Nested<T>[]) { const k = depth<T>(x, leaf); if (k > d) d = k; }
  return d + 1;
}
console.log(depth<number>([1, [2, [3]]], (x) => typeof x === "number"));
console.log(depth<string>(["a"], (x) => typeof x === "string"));
