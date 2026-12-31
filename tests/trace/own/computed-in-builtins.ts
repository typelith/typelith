// `key in o` with a key that only the running program knows: the methods of arrays and functions, and the members of library objects
const known = (s: string): string => s.split("").join("");
const names = ["at", "concat", "constructor", "copyWithin", "entries", "every", "fill", "filter", "find", "findIndex", "findLast", "findLastIndex", "flat", "flatMap",
  "forEach", "includes", "indexOf", "join", "keys", "lastIndexOf", "length", "map", "pop", "push", "reduce", "reduceRight", "reverse", "shift", "slice", "some", "sort",
  "splice", "toReversed", "toSorted", "toSpliced", "toString", "unshift", "values", "with", "pushes", "call", "0", "7"];
const xs = [1, 2, 3], mixed: unknown[] = [1, "a"], added = [1];
(added as unknown as { extra?: number }).extra = 1;
const f = (x: number): number => x;
class K { static s = 1; m(): void {} }
const inside = (o: object, keys: readonly string[]): string => keys.filter((k) => known(k) in o).join();
console.log(inside(xs, names) === inside(mixed, names), inside(xs, names));
console.log(inside(added, ["extra", "other", "push"]));
console.log(inside(f, ["call", "apply", "bind", "name", "length", "push"]), inside(K, ["call", "s", "name", "m"]), inside(new K(), ["m", "s", "call"]));
console.log(inside(Math, ["max", "PI", "toString", "maximum"]), inside(console, ["log", "trace", "nothing"]), inside(crypto.subtle, ["digest", "nothing"]));
console.log(Object.hasOwn(xs, known("push")), Object.hasOwn(xs, known("length")), Object.hasOwn(f, known("call")), Object.hasOwn(Math, known("max")),
  Object.hasOwn(console, known("log")), Object.hasOwn(crypto.subtle, known("digest")));
console.log(Object.keys(added).join(), String(xs), `${mixed}`, xs + "", Number([5] as unknown), new TextEncoder().encode(String(xs)).length);
const box = added as unknown as { [k: string]: unknown };
console.log(box[known("extra")], box[known("0")], box[known("length")], box[known("none")]);
