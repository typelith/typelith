// Map/Set from iterables, spread of Map/Set/string, Map upsert (getOrInsert*), Map.groupBy,
// the ES2025 Set methods, forEach with thisArg.
const m = new Map<string, number>([
  ["a", 1],
  ["b", 2],
]);
console.log(m.size, m.get("b"), m.getOrInsert("c", 3), m.getOrInsert("a", 9), m.getOrInsertComputed("d", (k) => k.length * 10), m.size);
console.log([...m], [...m.keys()], [...m.values()], [...m.entries()]);
const m2 = new Map(m);
m2.set("z", 26);
console.log(m.size, m2.size, new Map<number, number>(null).size);
const g = Map.groupBy([1, 2, 3, 4, 5, 6], (x) => (x % 2 === 0 ? "even" : "odd"));
console.log(g.get("even"), g.get("odd"), [...g.keys()]);
const acc = { s: "" };
m.forEach((v: number, k: string, mm: Map<string, number>) => {
  acc.s += k + v + mm.size + ";";
});
console.log(acc.s);
const s1 = new Set([1, 2, 3, 4]);
const s2 = new Set([3, 4, 5]);
console.log([...s1.union(s2)], [...s1.intersection(s2)], [...s1.difference(s2)], [...s1.symmetricDifference(s2)]);
console.log([...s2.intersection(s1)], [...s2.difference(s1)], [...new Set([5, 4, 3, 2, 1]).intersection(new Set([2, 4]))]);
console.log(s1.isSubsetOf(s2), new Set([3]).isSubsetOf(s2), s1.isSupersetOf(new Set([1, 2])), s1.isDisjointFrom(new Set([7])), s1.isDisjointFrom(s2));
console.log([...s2.union(new Map([[9, "x"]]))], s2.isSupersetOf(new Map([[3, true]])), [...new Set("hello")], [...s1.keys()], [...s1.entries()][0]);
console.log([..."a😀b"], [...new Set<number>().union(new Set([-0]))], Object.is([...new Set([-0])][0], 0));
const seen: string[] = [];
new Set(["x", "y"]).forEach((v, v2, set) => seen.push(v + v2 + set.size));
console.log(seen);
