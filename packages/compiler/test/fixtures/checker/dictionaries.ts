// Pure string dictionaries (Record<string, T>, index signatures), delete, numeric and constant computed keys,
// concrete mapped types.
const counts: Record<string, number> = { a: 1, "b-c": 2, 3: 3 };
counts["d"] = 4;
counts.e = 5;
delete counts["a"];
delete counts.e;
console.log(Object.keys(counts).join(","), "a" in counts, counts["b-c"]);

interface Bag {
  [k: string]: string;
}
const bag: Bag = {};
bag.x = "y";
const ro: Readonly<Record<string, number>> = { k: 1 };
console.log(bag.x, ro["k"]);

const KEY = "computed";
const N = 7;
const keyed = { [KEY]: 1, [N]: 2, 1.5: 3 };
console.log(keyed.computed, keyed[7], keyed["1.5"]);

interface Opts {
  name: string;
  size: number;
}
const part: Partial<Opts> = { size: 2 };
const pick: Record<"lo" | "hi", number> = { lo: 0, hi: 9 };
console.log(part.size, part.name === undefined, pick.hi - pick.lo);
