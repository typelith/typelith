// Returning closures that capture other closures and parameters.
function memo(f: (n: number) => number): (n: number) => number {
  const cache = new Map<number, number>();
  return (n) => {
    const hit = cache.get(n);
    if (hit !== undefined) return hit;
    const v = f(n);
    cache.set(n, v);
    return v;
  };
}
let calls = 0;
const slowSq = (n: number): number => {
  calls++;
  return n * n;
};
const fastSq = memo(slowSq);
console.log(fastSq(4), fastSq(4), fastSq(5), fastSq(4), calls);
function seq(start: number, step: number): () => number {
  let cur = start - step;
  return () => (cur += step);
}
const s = seq(10, 5);
console.log(s(), s(), s());
function once(f: () => string): () => string {
  let done = false;
  let result = "";
  return () => {
    if (!done) {
      done = true;
      result = f();
    }
    return result;
  };
}
let n = 0;
const o = once(() => `called ${++n}`);
console.log(o(), o(), n);
