// @deviation: #58 — "enumerating a static object in the slot order declared by its TypeInfo is the deterministic contract of Typelith static objects"
// Node appends label after price on reinsertion, including the final Object.entries and JSON output.
type Item = { id: number; label?: string; price?: number; extra?: boolean };
const it: Item = { id: 1, label: "one", price: 9 };
console.log(delete it.label, "label" in it, it.label, Object.keys(it), JSON.stringify(it));
it.label = "again";
console.log(Object.keys(it), JSON.stringify(it), it);
it.extra = true;
console.log(delete it.extra, "extra" in it, Object.keys(it));
console.log(delete it.extra, Object.keys(it));
delete it.price;
delete it.label;
console.log(Object.keys(it), Object.values(it), it, { ...it });
it.price = 1;
it.label = "last";
console.log(Object.entries(it), JSON.stringify(it));

// optional fields of class instances
class Cache {
  hits = 0;
  last?: string | undefined;
  constructor(last?: string) { this.last = last; }
  read(): string { return this.last ?? "-"; }
}
const c = new Cache("x");
console.log(c.read(), "last" in c, Object.keys(c));
delete c.last;
console.log(c.read(), "last" in c, Object.keys(c), JSON.stringify(c), c);
c.last = "y";
c.hits++;
console.log(c.read(), "last" in c, Object.keys(c), JSON.stringify(c));
delete c.last;
delete c.last;
console.log(c.read(), Object.keys(c));

// delete through an element access with a computed key
const flags: { a?: boolean; b?: boolean; c?: boolean } = { a: true, b: false, c: true };
for (const k of ["b", "a"] as const) delete flags[k];
console.log(Object.keys(flags), flags);
