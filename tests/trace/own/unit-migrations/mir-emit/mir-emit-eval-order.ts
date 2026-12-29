function relax(x: number[], y: number[]): number {
  let i = 0;
  let last = 0;
  while (i < 3) {
    last = x[i] = (y[i]! + x[++i]! * 2) / 2;
  }
  return last + i;
}
const g = (a: number, b: number): number => a * 10 + b;
function order(a: number): number {
  const r = g(a + 1, (a = a * 2)) + a;
  return r;
}
console.log(relax([1, 2, 3, 4], [5, 6, 7, 8]), order(3));
export {};
