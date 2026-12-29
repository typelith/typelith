// Nested arrays: matrices.
function make(n: number, m: number, f: (i: number, j: number) => number): number[][] {
  const rows: number[][] = [];
  for (let i = 0; i < n; i++) {
    const row: number[] = [];
    for (let j = 0; j < m; j++) row.push(f(i, j));
    rows.push(row);
  }
  return rows;
}
function mul(a: number[][], b: number[][]): number[][] {
  const n = a.length;
  const m = b[0]!.length;
  const k = b.length;
  return make(n, m, (i, j) => {
    let s = 0;
    for (let t = 0; t < k; t++) s += a[i]![t]! * b[t]![j]!;
    return s;
  });
}
const a = make(2, 3, (i, j) => i + j);
const b = make(3, 2, (i, j) => i * 2 - j);
const c = mul(a, b);
for (const row of c) console.log(row.join(" "));
const id = make(3, 3, (i, j) => (i === j ? 1 : 0));
for (const row of id) console.log(row.join(""));
const jag: number[][] = [[1], [2, 3], [], [4, 5, 6]];
let total = 0;
for (const r of jag) for (const v of r) total += v;
console.log(jag.length, jag[2]!.length, total);
jag[2]!.push(7);
console.log(jag.map((r) => r.length).join(","));
