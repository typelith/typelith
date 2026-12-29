// x ** n and Math.pow(x, n) for small integer n (the runtime's double-double fast path, correctly
// rounded; Node's pow may differ in the last bit), plus the edges that take the general path.
function format(x: number, precision: number = 15): string { return x.toPrecision(precision); }
let seed = 99;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}
const ns = [-64, -17, -5, -3, -2, -1, 0, 1, 2, 3, 4, 5, 7, 10, 16, 31, 64];
for (let i = 0; i < 25; i++) {
  const x = (rnd() - 0.5) * 6;
  const row: string[] = [];
  for (const n of ns) row.push(format(x ** n));
  console.log(x, row.join(" "));
}
for (let i = 0; i < 10; i++) {
  const x = 1 + (rnd() - 0.5) * 1e-3;
  console.log(x, format(Math.pow(x, 64)), format(Math.pow(x, -33)), format(Math.pow(-x, 9)));
}
const edges = [0, -0, 1e300, -1e300, 1e-300, 5e-324, Infinity, -Infinity, NaN, -1, 2, -2, 10];
for (const x of edges) console.log(x, x ** 3, x ** -3, x ** 64, x ** -64, Math.pow(x, 2), Math.pow(x, -2));
