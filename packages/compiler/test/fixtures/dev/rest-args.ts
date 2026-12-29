// Rest parameters receive one array packed at the call site (t5-rest.ts): direct calls, methods,
// static methods, closures, constructors, a fixed-length spread, omitted optional parameters before the rest.
function sum(a: number, ...b: number[]): number {
  let s = a;
  for (let i = 0; i < b.length; i++) s += b[i]!;
  return s;
}
function opt(a: number, b?: number, ...c: string[]): string {
  return `${a} ${b} ${c.length}`;
}
class Foo {
  m(a: number, ...b: number[]): number { return a + b.length; }
  static s(...xs: string[]): number { return xs.length; }
}
class P {
  n: number;
  constructor(...xs: number[]) { this.n = xs.length; }
}
const arrow = (...xs: number[]): number => xs.length;
console.log(sum(1, 2, 3), sum(4), sum(...[7, 8]), opt(1), opt(1, 2, "x", "y"));
console.log(new Foo().m(1, 2, 3), Foo.s("a", "b"), arrow(1, 2, 3, 4), arrow());
console.log(new P(1, 2).n, "a", "b");
