let LIMIT = 5;
function setLimit(n: number): void { LIMIT = n | 0; }
function licmRefine(xs: number[]): number {
  let t = 0;
  for (let i = 0; i < xs.length; i++) {
    const v = xs[i]! | 0;
    if (v <= LIMIT) t += v;
    else t += v - (LIMIT + 1);
  }
  return t;
}
setLimit(2);
console.log(licmRefine([1, 2, 3, 9]));
