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

// what a class has under the name hides the method, also where it cannot be read or called
class OnlySetter { set valueOf(v: unknown) {} set hasOwnProperty(v: unknown) {} }
class NumberField { valueOf = 1; hasOwnProperty = 2; }
class Below extends OnlySetter {}
class OnlyGetter { get valueOf(): unknown { return 3; } get hasOwnProperty(): unknown { return undefined; } }
class OnClass { static set valueOf(v: unknown) {} static set hasOwnProperty(v: unknown) {} }
interface Value { readonly valueOf: unknown }
const valueOf = (v: Value): unknown => v.valueOf;
for (const v of [new OnlySetter(), new NumberField(), new Below(), new OnlyGetter(), OnClass, { set valueOf(v: unknown) {} }, { valueOf: undefined, hasOwnProperty: undefined }] as unknown[]) {
  console.log(typeof (v as { valueOf?: unknown }).valueOf, typeof valueOf(v as Value));
  for (const f of [() => (v as { valueOf(): unknown }).valueOf(), () => call(v, "a"), ...(v === OnClass ? [] : [() => (v as { constructor(): unknown }).constructor()])]) try { console.log(typeof f()); } catch (e) { console.log((e as Error).name); }
}

// a static setter hides the method of functions, also for a class below
class StaticSetter { static set bind(v: unknown) {} }
class BelowStatic extends StaticSetter {}
for (const c of [StaticSetter, BelowStatic] as unknown[]) {
  console.log(typeof (c as { bind: unknown }).bind, typeof (c as { call: unknown }).call);
  try { (c as { bind(): unknown }).bind(); } catch (e) { console.log((e as Error).name); }
}

// a question whether the method exists, and a table of words
const word = (v: unknown): string => (v as { toString?: unknown }).toString ? "yes" : "no";
console.log(word({}), word(parsed), word(own), word(taken));
const counts: Record<string, number> = {};
for (const w of "the toString of the hasOwnProperty the".split(" ")) if (Object.hasOwn(counts, w)) counts[w]!++; else counts[w] = 1;
console.log(JSON.stringify(counts), Object.keys(counts).length);
const read = (parsed as { a: unknown }).a;
if (call(read, "b") && !call(read, "c")) console.log("nested");
