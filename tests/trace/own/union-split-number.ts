// union splitting: a merged value containing number is split into [tag, f64, eqref]. Covers loop-carried values, null / undefined comparisons,
// outside sources (array reads, calls), uses that cannot be split (storing into fields, passing arguments), narrowing that throws.
function firstAbove(xs: number[], limit: number): number | undefined {
  let best: number | undefined = undefined;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i]!;
    if (x > limit && (best === undefined || x < best)) best = x;
  }
  return best;
}
function lastIndex(xs: number[], want: number): number | null {
  let at: number | null = null;
  for (let i = 0; i < xs.length; i++) if (xs[i] === want) at = i;
  return at;
}
function sumKnown(xs: (number | undefined)[]): number {
  let total = 0;
  let prev: number | undefined;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const cur = x !== undefined ? x : prev !== undefined ? prev + 0.5 : undefined;
    if (cur != null) total += cur;
    prev = cur;
  }
  return total;
}
class Cell { v: number | undefined = undefined; }
function escapes(n: number, c: Cell): number {
  let v: number | undefined = undefined;
  for (let i = 0; i < n; i++) v = v === undefined ? 1.5 : v * 2;
  c.v = v;
  return v === undefined ? -1 : v;
}
function pick(flag: number, a: number, b: number | null): number | null {
  let r: number | null = b;
  if (flag > 0) r = a;
  else if (flag < 0) r = null;
  return r;
}
function describe(v: number | null | undefined): string {
  let w: number | null | undefined = v;
  if (w === undefined) w = 0.25;
  return w === null ? "null" : "n" + w;
}
function mustHave(xs: number[], want: number): number {
  let found: number | undefined;
  for (const x of xs) if (x === want) found = x * 10;
  return found!;
}

const xs = [3, 9.5, 4, 7, 4];
console.log(firstAbove(xs, 3.5), firstAbove(xs, 100), firstAbove([], 0));
console.log(lastIndex(xs, 4), lastIndex(xs, 5));
console.log(sumKnown([undefined, 1, undefined, 2.5, undefined]), sumKnown([]));
const c = new Cell();
console.log(escapes(0, c), c.v, escapes(3, c), c.v);
console.log(pick(1, 2.5, null), pick(0, 2.5, 7), pick(0, 2.5, null), pick(-1, 2.5, 7));
console.log(describe(undefined), describe(null), describe(-0.5));
console.log(mustHave(xs, 7));
let nan: number | undefined = undefined;
for (let i = 0; i < 2; i++) nan = nan === undefined ? NaN : nan + 1;
console.log(nan === undefined, nan);
