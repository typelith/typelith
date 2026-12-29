// Numbers and booleans flowing through generic (erased) code paths.
class Cell<T> {
  constructor(public v: T) {}
}
const cells: Cell<number>[] = [];
const samples = [0, -0, 1, -1, 0.5, 1e300, -1e-300, 2 ** 31, -(2 ** 31), 2 ** 30, -(2 ** 30), NaN, Infinity];
for (const s of samples) cells.push(new Cell(s));
console.log(cells.map((c) => c.v).join(" "));
console.log(cells.map((c) => 1 / c.v).join(" "));
function same<T>(a: T, b: T): boolean {
  return a === b;
}
console.log(same(1, 1), same(0.1 + 0.2, 0.3), same(-0, 0), same(NaN, NaN), same(2 ** 30, 2 ** 30));
console.log(same(1e300, 1e300), same("x", "x"), same(true, true), same(true, false));
function sumCells(cs: Cell<number>[]): number {
  let s = 0;
  for (const c of cs) if (Number.isFinite(c.v)) s += c.v;
  return s;
}
console.log(sumCells(cells));
const flags = new Cell<boolean>(false);
flags.v = !flags.v;
console.log(flags.v);
function boxAll<T>(xs: T[]): Cell<T>[] {
  return xs.map((x) => new Cell(x));
}
const counted = boxAll([3, 4, 5]);
counted[1]!.v += 100;
console.log(counted.map((c) => c.v * 2).join(","));
