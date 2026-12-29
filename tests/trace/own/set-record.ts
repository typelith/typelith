// The set methods read size, has and keys of their argument once, in that order, before anything else (GetSetRecord).
type Like = { size: number; has(x: number): boolean; keys(): IterableIterator<number> };
const methods: [string, (s: Set<number>, o: Like) => unknown][] = [
  ["union", (s, o) => [...s.union(o)].join()],
  ["intersection", (s, o) => [...s.intersection(o)].join()],
  ["difference", (s, o) => [...s.difference(o)].join()],
  ["symmetricDifference", (s, o) => [...s.symmetricDifference(o)].join()],
  ["isSubsetOf", (s, o) => s.isSubsetOf(o)],
  ["isSupersetOf", (s, o) => s.isSupersetOf(o)],
  ["isDisjointFrom", (s, o) => s.isDisjointFrom(o)],
];
const run = (f: () => unknown): string => {
  try { return String(f()); } catch (e) { return (e as Error).name; }
};
for (const [name, call] of methods) {
  const sizes = [-1, NaN, -0.5, 0, 1.9, Infinity].map((size) =>
    run(() => call(new Set([1, 3]), { size, has: (x) => x === 1, keys: () => [1, 2].values() })));
  console.log(name, sizes.join(" | "));

  const log: string[] = [];
  const target = new Set([1, 2, 3]);
  const other: Like = {
    get size(): number { log.push("size"); target.delete(3); return 2; },
    get has(): (x: number) => boolean { log.push("has"); return function (this: unknown, x: number): boolean { log.push("has " + x + " " + (this === other)); return x === 1; }; },
    get keys(): () => IterableIterator<number> { log.push("keys"); return function (this: unknown): IterableIterator<number> { log.push("keys() " + (this === other)); return [1, 9].values(); }; },
  };
  console.log(name, run(() => call(target, other)), log.join(", "));
}
console.log([...new Set([1, 2]).union(new Map([[3, "x"]]))].join(), new Set([1]).isSubsetOf(new Set([1, 2])));
