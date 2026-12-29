function both(x: number, first: (n: number) => number, second: (n: number) => number): number {
  return first(x) + second(x);
}
export function run(x: number, f: (n: number) => number): number {
  return both(x, f, n => n + x);
}
console.log(run(4, n => n * 3));
