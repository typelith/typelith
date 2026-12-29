// Shared erased containers keep their actual representation across typed views.
class Cell<T> {
  items: T[];
  constructor(items: T[]) { this.items = items; }
  at(i: number): T { return this.items[i]!; }
  set(i: number, x: T): void { this.items[i] = x; }
}
function writeSmall(a: unknown[], x: number): void { a[0] = x & 1023; }
const values: unknown[] = ["seed"];
const cell = new Cell<unknown>(values);
const numbers = cell as Cell<number>;
for (const x of [-2147483648, -1073741825, -1073741824, -1, 0, 1073741823, 1073741824, 2147483647, 0.5, NaN, Infinity]) {
  writeSmall(values, x);
  console.log(numbers.at(0), cell.at(0));
  numbers.set(0, x);
  console.log(cell.at(0));
  cell.set(0, "changed");
  console.log(cell.at(0));
}
const map = new Map<unknown, unknown>();
const nums = map as Map<number, number>;
const strings = map as Map<string, number>;
const set = new Set<unknown>();
const ns = set as Set<number>;
for (const k of [-2147483648, -1073741825, -1, 0, 1073741824, 2147483647, 2147483648, 0.5, NaN, Infinity, -Infinity]) {
  map.set("keep", "text");
  nums.set(k, k + 0.25);
  ns.add(k);
  strings.set("1", 17);
  map.set("other", true);
  set.add("1");
  console.log(nums.get(k), nums.has(k), ns.has(k), strings.get("1"), map.get("keep"));
  console.log(nums.delete(k), ns.delete(k), map.get("other"), set.has("1"));
}
