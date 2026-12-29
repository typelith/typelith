// compare-versions (utils.ts compareStrings): relational comparison (IsLessThan) on `string | number`.
// Two strings compare by code units, otherwise both convert to numbers; each side is evaluated once, left then right.
const tryParse = (v: string): string | number => {
  const n = parseInt(v, 10);
  return isNaN(n) ? v : n;
};
const forceType = (a: string | number, b: string | number): [string | number, string | number] =>
  typeof a !== typeof b ? [String(a), String(b)] : [a, b];
function compare(x: string, y: string): number {
  const [a, b] = forceType(tryParse(x), tryParse(y));
  if (a > b) return 1;
  if (a < b) return -1;
  return 0;
}
for (const [x, y] of [["1", "2"], ["10", "9"], ["beta", "alpha"], ["2", "beta"], ["beta", "10"], ["x", "x"], ["07", "7"]]) {
  console.log(x, y, compare(x!, y!));
}
function all(a: string | number, b: string | number): string {
  return [a < b, a <= b, a > b, a >= b].join(",");
}
function half(s: string, u: string | number): string {
  return [s < u, s <= u, s > u, s >= u, u < s].join(",");
}
console.log(all(10, 9), all("10", "9"), all("10", 9), all(NaN, "a"), all("", 0));
console.log(half("10", 9), half("10", "9"), half("abc", 1), half("", 0));
let log = "";
const v = (tag: string, x: string | number): string | number => { log += tag; return x; };
console.log(v("L", "b") >= v("R", "a"), v("L", 2) < v("R", "10"), log);
