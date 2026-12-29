// Narrowing string | number | boolean with typeof.
function describe(x: string | number | boolean): string {
  if (typeof x === "string") return `string(${x.length})`;
  if (typeof x === "number") return `number(${x.toFixed(1)})`;
  return `boolean(${x ? "yes" : "no"})`;
}
console.log(describe("hey"), describe(3.14159), describe(false), describe(0));
const items: (string | number)[] = [1, "two", 3, "four", 5.5];
let total = 0;
let text = "";
for (const it of items) {
  if (typeof it === "number") total += it;
  else text += it;
}
console.log(total, text);
for (const it of items) console.log(it, typeof it);
console.log(typeof 1, typeof "s", typeof true, typeof undefined, typeof null);
const f = (): number => 1;
console.log(typeof f, typeof [1], typeof new Map<string, number>());
function len(x: string | string[]): number {
  return typeof x === "string" ? x.length : x.length * 100;
}
console.log(len("abc"), len(["a", "b"]));
