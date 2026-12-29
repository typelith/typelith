function wide(m: Map<unknown, unknown>): void {
  m.set("wide", true); m.set(undefined, "missing");
  console.log(m.get("wide"), m.get(undefined), m.size);
}
wide(new Map<number, number>());
const union: Map<number | string, number> = new Map<number, number>();
union.set("wide", 3); union.set(1, 4);
console.log(union.get("wide"), union.get(1));
const nullable = new Map<number | undefined, number | undefined>();
nullable.set(undefined, undefined); nullable.set(1, 5);
console.log(nullable.has(undefined), nullable.get(undefined), nullable.get(1));
const numbers = new Map<number, number>();
numbers.set(NaN, 7); numbers.set(-0, 8);
const view = numbers as Map<unknown, unknown>;
console.log(view.has("0"), view.get("0"), view.delete("0"), view.get(undefined));
console.log(view.get(NaN), view.get(0), numbers.size);
for (let i = 0; i < 80; i++) numbers.set(i, i + 0.5);
for (let i = 0; i < 78; i++) numbers.delete(i);
console.log(numbers.get(NaN), numbers.get(79));
numbers.clear(); numbers.set(NaN, 9);
console.log(numbers.get(NaN), numbers.size);
const bools = new Map<boolean, boolean>();
bools.set(false, true); bools.set(true, false);
for (const [k, v] of bools) console.log("bool", k, v);
bools.delete(false); bools.clear(); bools.set(false, false);
console.log(bools.get(false), (bools as Map<unknown, unknown>).get(0));
const s = new Set<number>();
s.add(NaN); s.add(-0); s.add(-1);
console.log(s.size, s.has(NaN), (s as Set<unknown>).has("0"));
s.delete(NaN); s.clear(); s.add(3); console.log(s.has(3));
const sw: Set<number | string> = new Set<number>(); sw.add("wide"); console.log(sw.has("wide"));
// The storage guard must fall back for a lying narrow receiver view of Ref storage.
const mixed = new Map<unknown, unknown>(); mixed.set("x", "text"); mixed.set(2, 6);
const lie = mixed as Map<number, number>;
console.log(lie.get(2), lie.get(3), lie.has(2));
lie.set(4, 8); console.log(mixed.get(4));
