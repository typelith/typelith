// Optional property "missing" against "present with undefined": an object literal has only the written keys (shape), absent optional members are not in `in` /
// Object.keys / spread / JSON.stringify / console.log; a first write later goes into the object's ext table, after the static keys in write order (runtime
// object/ext.rs). For `delete` see tests/trace/own/object-delete-readd.ts.
type Props = { a?: number | undefined; b?: number | undefined; c?: number | undefined };
function empty(): Props { return {}; }

// missing against explicit undefined: in, Object.keys, spread, JSON.stringify, console.log
const missing: Props = { a: 1 };
const explicit: Props = { a: 1, b: undefined };
for (const o of [missing, explicit]) {
  const copy: Props = { ...o };
  console.log("b" in o, Object.keys(o), JSON.stringify(o), o, "b" in copy, Object.keys(copy), copy);
}

// order of first assignment: two objects of one shape each have their own presence and order
const first = empty();
const second = empty();
first.c = undefined;
first.b = 20;
first.a = 10;
first.c = 30; // already present: order unchanged
second.b = undefined;
console.log(Object.keys(first), Object.values(first), Object.entries(first), first);
console.log(Object.keys(second), "a" in second, "b" in second, "c" in second, JSON.stringify(second), second);

// required members come first (present at construction), optional ones follow in write order; array index keys sort first by number
type Item = { id: number; label?: string; price?: number | undefined; "7"?: number; "3"?: number };
const items: Item[] = [{ id: 1 }, { id: 2, label: "two" }, { id: 3, price: undefined }];
for (const it of items) console.log(it, "label" in it, "price" in it, Object.keys(it), JSON.stringify(it), { ...it });
const one = items[0]!;
one.price = undefined;
one.label = "one";
one["7"] = 7;
one["3"] = 3;
console.log(one, Object.keys(one), JSON.stringify(one), "price" in one);

// function arguments, return values, both conditional arms, nested literals
function show(p: Props): string { return `${Object.keys(p).join()}|${JSON.stringify(p)}`; }
console.log(show({ c: 3 }), show({}), show(Math.random() < 2 ? { b: 2 } : { a: 1 }));
type Outer = { inner: Props; tag?: string };
const outer: Outer = { inner: { b: 5 } };
outer.inner.a = 4;
console.log(Object.keys(outer), Object.keys(outer.inner), JSON.stringify(outer));

// mapped types (Partial<Record<…>>)
const rec: Partial<Record<"x" | "y" | "z", number>> = { y: 1 };
rec.x = 2;
console.log(Object.keys(rec), "z" in rec, rec);

// interfaces (the checker's DECL_IFACE gives the body) and optional members from extends; spreading an interface-typed source copies only the present members
interface Base { id: number; note?: string }
interface Opts extends Base { a?: string; c?: number | undefined }
const few: Opts = { id: 1, c: 3 };
const none: Opts = { id: 2 };
for (const o of [few, none]) {
  const x: Opts = { a: "x", c: 9, ...o };
  console.log(JSON.stringify(x), Object.keys(x), "note" in x, "c" in o);
}
none.note = "late";
none.c = undefined;
console.log(Object.keys(none), none);
