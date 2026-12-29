// @deviation: #6 — Unbounded recursion through library callbacks (Array.prototype.map and sort comparators) traps
// ("call stack exhausted"); Callbacks are called indirectly and check the stack
function walk(n: number): number {
  const xs = [n, n + 1];
  const ys = xs.map((x: number): number => (x === n && n > 0 ? walk(n - 1) + 1 : 1));
  return (ys[0] as number) + (ys[1] as number);
}
function order(n: number): number {
  const xs = [3, 1, 2];
  xs.sort((a: number, b: number): number => (n > 0 && a === 1 ? order(n + 1) : 0) + a - b);
  return xs[0] as number;
}
console.log("shallow", walk(6), order(0));
console.log("before");
try {
  console.log(walk(100000000));
} catch (e) {
  // JS: caught true
  console.log("caught", e instanceof RangeError);
}
// JS: after
console.log("after", order(1));
