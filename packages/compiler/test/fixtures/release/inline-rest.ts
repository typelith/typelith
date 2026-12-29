function project(i: number, ...xs: number[]): number | undefined { return xs[i]; }
function throwing(n: number): number { if (n < 0) throw n; return n + 1; }
function caught(n: number): number {
  try { return throwing(n); } catch { return 42; }
}
const a: number[] = [];
console.log(a.push(1), a.push(2), a.length, a[0], a[1]);
console.log(Math.max(-0, 0), Math.max(3, 2), Math.max(NaN, 1));
console.log(project(1, 6, 7), project(-1, 6, 7), project(0.5, 6, 7));
console.log(caught(-1), caught(2));
