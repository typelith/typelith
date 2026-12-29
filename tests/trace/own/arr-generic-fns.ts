// Arrays of functions and arrays as parameters.
const ops: ((a: number, b: number) => number)[] = [(a, b) => a + b, (a, b) => a - b, (a, b) => a * b];
for (const op of ops) console.log(op(6, 3));
function sumAll(rows: number[][]): number {
  let s = 0;
  for (const r of rows) s += r.reduce((a, b) => a + b, 0);
  return s;
}
console.log(sumAll([[1, 2], [3], [], [4, 5, 6]]));
function range(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(i);
  return out;
}
console.log(range(5).join(","), range(0).length);
const flat: number[] = [];
for (const r of [range(2), range(3)]) for (const v of r) flat.push(v);
console.log(flat.join(""));
