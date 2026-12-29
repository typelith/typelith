function minMax(xs: number[]): [number, number] {
  let lo = xs[0]!;
  let hi = xs[0]!;
  for (const x of xs) {
    if (x < lo) lo = x;
    if (x > hi) hi = x;
  }
  return [lo, hi];
}
const pair: [string, number] = ["a", 1];
const opt: [number, string?] = [1];
const ro: readonly [number, ...string[]] = [1, "x", "y"];
const [lo, hi] = minMax([3, 1, 4]);
console.log(lo, hi, pair[0], pair[1], opt.length, ro.length);
