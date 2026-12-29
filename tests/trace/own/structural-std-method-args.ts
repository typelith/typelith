// A call through a structural type whose method arrays and strings have too: the argument is of a wider or another type than
// theirs, and only the arm of the value that is there counts.
interface Has { includes(x: unknown): boolean }
const bytes = new Uint8Array([1, 2]) as unknown as Has;
const numbers = [1, 2, NaN] as unknown as Has;
const wide: unknown = 2;
console.log(bytes.includes(1), bytes.includes(3), bytes.includes(wide), numbers.includes(1), numbers.includes(NaN), numbers.includes(wide));
const all: Has[] = [bytes, numbers, { includes: (x: unknown): boolean => x === "own" }, "an own string1"];
for (const h of all) console.log(h.includes("own"));
for (const h of all) console.log(h.includes(true), h.includes(null), h.includes(1));
try { all[3]!.includes(/own/); throw new Error("accepted RegExp"); } catch (e) { if (!(e instanceof TypeError)) throw e; }
interface Finds { indexOf(x: unknown, from?: number): number }
const finds = [new Float64Array([1, 0.5]), [0.5, "a"], "0.5 a"] as unknown as Finds[];
console.log(finds.map(f => f.indexOf(0.5)).join(" "), finds.map(f => f.indexOf("a")).join(" "), finds[0]!.indexOf(0.5, 1));
