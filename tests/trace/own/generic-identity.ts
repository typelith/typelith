// Generic functions instantiated at several types.
function identity<T>(x: T): T {
  return x;
}
console.log(identity(5), identity("s"), identity(true), identity(-0), identity(1.5));
function first<T>(xs: T[]): T | undefined {
  return xs.length > 0 ? xs[0] : undefined;
}
console.log(first([3, 4]), first(["a"]), first<number>([]));
function swapArgs<A, B>(f: (a: A, b: B) => string): (b: B, a: A) => string {
  return (b, a) => f(a, b);
}
const g = swapArgs((n: number, s: string) => `${s}${n}`);
console.log(g("x", 1));
function repeat<T>(x: T, n: number): T[] {
  const out: T[] = [];
  for (let i = 0; i < n; i++) out.push(x);
  return out;
}
console.log(repeat("ab", 3).join(""), repeat(7, 4).reduce((a, b) => a + b, 0));
function mapArr<T, U>(xs: T[], f: (x: T) => U): U[] {
  const out: U[] = [];
  for (const x of xs) out.push(f(x));
  return out;
}
console.log(mapArr([1, 2, 3], (x) => x * 1.5).join(","), mapArr(["a", "bb"], (s) => s.length).join(","));
