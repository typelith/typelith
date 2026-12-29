// `<` `<=` `>` `>=` with a number on one side and a union containing bigint (`bigint | number`) on the other, per ECMA-262
// IsLessThan: bigint against number by mathematical value (fractions, ±0, ±Infinity ordered as usual, NaN unordered with everything, all four false), without converting to f64 first.
// Also tests `string | number` flow-narrowed to number compared with number, and exact comparison of string against bigint in a three-member union with bigint (StringToBigInt).
const four = (lt: boolean, le: boolean, gt: boolean, ge: boolean): string => [lt, le, gt, ge].map((x) => (x ? "T" : "f")).join("");

function numLeft(n: number, x: bigint | number): string {
  return four(n < x, n <= x, n > x, n >= x);
}
function numRight(x: bigint | number, n: number): string {
  return four(x < n, x <= n, x > n, x >= n);
}
const nums = [NaN, Infinity, -Infinity, 0, -0, 1, 1.5, -1.5, 2 ** 53, 2 ** 53 + 2, 1e308];
const others: (bigint | number)[] = [1n, 2n, -1n, 0n, 9007199254740993n, 2n ** 1100n, -(2n ** 1100n), 1.5, NaN];
for (const n of nums) {
  console.log(String(n), others.map((x) => numLeft(n, x)).join(" "), "|", others.map((x) => numRight(x, n)).join(" "));
}

// flow narrowing: `string | number` narrowed to number (the type of the local read is still the union) compared with number
function narrowed(x: string | number, n: number): string {
  if (typeof x === "number") return four(x < n, x <= n, x > n, x >= n) + "/" + four(n < x, n <= x, n > x, n >= x);
  return "str";
}
console.log(narrowed(2, 10), narrowed(NaN, 1), narrowed(-0, 0), narrowed("2", 10));

// three-member union: bigint against string compares exactly through StringToBigInt (2^53 + 1 must not become f64 first), unconvertible strings are unordered
function tri(a: bigint | number | string, b: bigint | number | string): string {
  return four(a < b, a <= b, a > b, a >= b);
}
console.log(tri(9007199254740993n, "9007199254740992"), tri("9007199254740993", 9007199254740992n), tri(9007199254740993n, 9007199254740992),
  tri(1n, "1.5"), tri("x", 0n), tri(" 12 ", 12n), tri(1.5, 1n), tri(NaN, 0n), tri(Infinity, 2n ** 1100n));

// each operand evaluated once, left then right
let log = "";
const v = <T,>(tag: string, x: T): T => { log += tag; return x; };
console.log(v("a", 1.5) < v("b", 2n as bigint | number), v("c", 3n as bigint | number) >= v("d", NaN), log);
