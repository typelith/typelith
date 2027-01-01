// @deviation: #56, #64, #81 — a method of another type behind a deleted property, a computed "constructor" on a plain object, and `constructor` of a function and of Object.create(null)
const constructorOf = (v: unknown): unknown => (v as { constructor: unknown }).constructor;
class Point {}
console.log("function", constructorOf(() => 1), "class", constructorOf(Point));
console.log("null prototype", constructorOf(Object.create(null)) === Object);
console.log("method", (Object.create(null) as unknown as { toString(): string }).toString());
console.log("isPrototypeOf", Object.prototype.isPrototypeOf(Object.create(null)));
try { console.log(Object.prototype.isPrototypeOf.call({ a: 1 }, new Point())); } catch (e) { console.log((e as Error).name + ": " + (e as Error).message); }

const counts: Record<string, number> = {};
for (const word of ["a", "constructor", "a"]) counts[word] = (counts[word] ?? 0) + 1;
console.log(JSON.stringify(counts));
const key = ["con", "structor"].join("");
console.log("computed", (JSON.parse("{}") as Record<string, unknown>)[key]);
for (const name of ["valueOf", "toString", "hasOwnProperty"].map((n) => n.split("").join(""))) console.log("computed", name, ({ a: 1 } as unknown as Record<string, unknown>)[name]);

// what a deleted property uncovers need not have its declared type: it is no number, so the sum throws
class Count { valueOf?: number | undefined = 1; }
const count = new Count();
delete count.valueOf;
try { console.log(1 + (count.valueOf ?? 0)); } catch (e) { console.log("uncovered", (e as Error).name); }
