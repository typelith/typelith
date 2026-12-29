// Exactly at the display limit after deletion, then one more live entry.
const map = new Map<number, number>();
const set = new Set<number>();
for (let i = 0; i <= 100; i++) {
  map.set(i, -i);
  set.add(i);
}
map.delete(0);
set.delete(0);
console.log(map, set);
map.set(0, 999);
set.add(0);
console.log(map, set);

const a = [3, 4];
Reflect.set(a, "01", 5);
console.log(Object.values(a), Object.entries(a));
console.log(Object.values("ab"), Object.entries("ab"));
const row = { first: 1, second: 2 };
const entries = Object.entries(row);
entries[0]![1] = 9;
console.log(entries, Object.entries(row), Object.values(row));
