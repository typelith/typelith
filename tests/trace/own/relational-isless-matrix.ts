// The full IsLessThan matrix of the relational comparisons `<` `<=` `>` `>=` (ECMA-262 §7.2.13). Two strings compare by UTF-16 code unit order
// (no number conversion), otherwise both sides ToNumeric; a pair with a bigint compares by mathematical value, string against bigint first does StringToBigInt and all four comparisons are false when that fails.
// Flow narrowing is not written into the type of a local read, so each class is tested from three sources: "narrowed unknown / union", "static type" and "real union".
const four = (lt: boolean, le: boolean, gt: boolean, ge: boolean): string => [lt, le, gt, ge].map((x) => (x ? "T" : "f")).join("");

// ① both sides are flow-narrowed numbers (from unknown and string | number)
function numUnknown(a: unknown, b: unknown): string {
  if (typeof a === "number" && typeof b === "number") return four(a < b, a <= b, a > b, a >= b);
  return "-";
}
function numUnion(a: string | number, b: string | number): string {
  if (typeof a === "number" && typeof b === "number") return four(a < b, a <= b, a > b, a >= b);
  return "-";
}
console.log("1", numUnknown(10, 9), numUnknown(NaN, 1), numUnknown(-0, 0), numUnion(2, 10), numUnion(Infinity, Infinity), numUnion("x", 1));

// ② both sides are flow-narrowed strings: code unit order, no number conversion ("10" < "9", "a" > "B", the surrogate pair \uD83D… is less than ￿)
function strUnknown(a: unknown, b: unknown): string {
  if (typeof a === "string" && typeof b === "string") return four(a < b, a <= b, a > b, a >= b);
  return "-";
}
function strUnion(a: string | number, b: string | number): string {
  if (typeof a === "string" && typeof b === "string") return four(a < b, a <= b, a > b, a >= b);
  return "-";
}
console.log("2", strUnknown("10", "9"), strUnknown("a", "B"), strUnknown("😀", "￿"), strUnknown("", ""), strUnknown("ab", "a"));
console.log("2", strUnion("10", "9"), strUnion("1e3", "200"), strUnion(" 1", "1"), strUnion("abc", "abd"), strUnion(1, "1"));

// ③ one side narrowed, the other statically string | number (TS only allows string or string | number against string | number; number against it is TS2365)
function oneSide(a: unknown, b: number | string): string {
  if (typeof a === "string") return four(a < b, a <= b, a > b, a >= b) + "/" + four(b < a, b <= a, b > a, b >= a);
  return "-";
}
function oneSidePrim(a: unknown, b: number | string): string {
  if (typeof a === "number" || typeof a === "string") return four(a < b, a <= b, a > b, a >= b) + "/" + four(b < a, b <= a, b > a, b >= a);
  return "-";
}
function oneSideUnion(a: string | number | boolean, b: number | string): string {
  if (typeof a === "boolean") return "-";
  return four(a < b, a <= b, a > b, a >= b) + "/" + four(b < a, b <= a, b > a, b >= a);
}
function oneSideNum(a: unknown, n: number): string {
  if (typeof a === "number") return four(a < n, a <= n, a > n, a >= n) + "/" + four(n < a, n <= a, n > a, n >= a);
  return "-";
}
console.log("3", oneSide("10", "9"), oneSide("10", 9), oneSide("a", 1), oneSide("", 0), oneSide(10, "9"));
console.log("3", oneSidePrim("10", "9"), oneSidePrim("10", 9), oneSidePrim(10, "9"), oneSidePrim(10, 9), oneSidePrim("a", 1), oneSidePrim(1, "a"), oneSidePrim(null, 1));
console.log("3", oneSideUnion("10", "9"), oneSideUnion(10, "9"), oneSideUnion("", 0), oneSideUnion(NaN, "NaN"), oneSideUnion(false, 0), oneSideNum(3, 2), oneSideNum(NaN, NaN));

// ④ real unions: code unit order only when both are strings, otherwise ToNumber (NaN → all false)
function union(a: string | number, b: string | number): string {
  return four(a < b, a <= b, a > b, a >= b);
}
console.log("4", union("10", "9"), union("10", 9), union(10, "9"), union(10, 9), union("a", "b"), union("a", 1), union("", 0), union(" 12 ", 12), union("0x10", 15), union("", ""));

// bigint mixes: bigint against number by mathematical value; bigint against string does StringToBigInt first ("1.5", "x" fail → all false)
function big(a: bigint | string, b: bigint | string): string {
  return four(a < b, a <= b, a > b, a >= b);
}
function big3(a: string | number | bigint, b: string | number | bigint): string {
  return four(a < b, a <= b, a > b, a >= b);
}
function bigNarrow(a: unknown, b: unknown): string {
  if (typeof a === "bigint" && typeof b === "bigint") return four(a < b, a <= b, a > b, a >= b);
  if (typeof a === "bigint" && typeof b === "number") return four(a < b, a <= b, a > b, a >= b);
  return "-";
}
console.log("5", big(1n, 2n), big(1n, "2"), big("3", 2n), big(1n, "x"), big("10", "9"), big(" 0x10 ", 16n), big("", 0n), big(1n, "1.5"));
console.log("5", big3(1n, 1.5), big3(2n, 1.5), big3(1n, NaN), big3(1n, "1"), big3("1.5", 1n), big3(1n, Infinity), big3(-1n, -Infinity), big3("a", "b"), big3(3, "10"));
console.log("5", bigNarrow(1n, 2n), bigNarrow(5n, 4.5), bigNarrow(9007199254740993n, 9007199254740992), bigNarrow(1, 2));

// each operand is evaluated once, left then right (including bigint and real unions)
let log = "";
const v = <T,>(tag: string, x: T): T => { log += tag; return x; };
console.log("6", v("a", "b" as string | number) < v("b", "a" as string | number), v("c", 1n as bigint | string) <= v("d", "1" as bigint | string), log);

// both sides are never (throwing calls): the comparison is never reached, the left is evaluated and throws first (the shapes of test262 S11.8.1_A2.4_T2 and others)
const thrower = (tag: string): never => { throw new Error(tag); };
for (const f of [() => thrower("L") < thrower("R"), () => thrower("L") <= thrower("R"), () => thrower("L") > thrower("R"), () => thrower("L") >= thrower("R")]) {
  try { f(); console.log("7 no throw"); } catch (e) { console.log("7", (e as Error).message); }
}
