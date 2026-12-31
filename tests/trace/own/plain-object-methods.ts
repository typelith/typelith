// Methods of Object.prototype on a value whose type does not say that it has them.
type Has = { hasOwnProperty(key: string | number): unknown };
type Text = { toString(): string };
const call = (v: unknown, key: string): unknown => (v as Has).hasOwnProperty(key);
class Point { x = 1; move(): void {} }
const parsed: unknown = JSON.parse('{"a":{"b":null},"list":[1]}');
const values: [string, unknown][] = [["literal", { a: 1, x: 2 }], ["empty", {}], ["parsed", parsed], ["spread", { ...{ a: 1 } }], ["class", new Point()], ["array", [1, 2]], ["map", new Map()], ["date", new Date(0)]];
for (const [name, v] of values) console.log(name, call(v, "a"), call(v, "x"), call(v, "move"), call(v, "0"), call(v, "toString"), call(v, "length"));

for (const v of [{ a: 1 }, {}, parsed, new Point(), new Map(), [1, 2], new Error("e")]) {
  console.log((v as Text).toString(), `${v as object}`, String(v), typeof (v as { toString?: unknown }).toString, (v as { valueOf(): unknown }).valueOf() === v);
}
console.log(({ a: 1 } as unknown as { propertyIsEnumerable(k: string): boolean }).propertyIsEnumerable("a"), ({ a: 1 } as unknown as { toLocaleString(): string }).toLocaleString());

// what the object itself has comes first
const own: unknown = { hasOwnProperty: () => "mine", toString: () => "text" };
console.log(call(own, "a"), (own as Text).toString(), `${own as object}`);
const added: Record<string, unknown> = { a: 1 };
added.toString = (): string => "added";
console.log((added as unknown as Text).toString());
const taken: unknown = { toString: undefined, hasOwnProperty: 1 };
for (const f of [() => (taken as Text).toString(), () => call(taken, "a")]) try { console.log(f()); } catch (e) { console.log((e as Error).name); }

// a question whether the method exists, and a table of words
const word = (v: unknown): string => (v as { toString?: unknown }).toString ? "yes" : "no";
console.log(word({}), word(parsed), word(own), word(taken));
const counts: Record<string, number> = {};
for (const w of "the toString of the hasOwnProperty the".split(" ")) if (Object.hasOwn(counts, w)) counts[w]!++; else counts[w] = 1;
console.log(JSON.stringify(counts), Object.keys(counts).length);
const read = (parsed as { a: unknown }).a;
if (call(read, "b") && !call(read, "c")) console.log("nested");
