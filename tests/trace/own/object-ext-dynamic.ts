// Unified Object: a key outside the static slots (an optional property the literal did not write, a key added
// through an interface / structural view) goes to the object's ext table; reads, `in`, Object.keys / values / entries,
// JSON.stringify, spread and console.log see static keys first (literal order), then added keys in insertion order.
interface Opts { a: number; b?: number; c?: string }
const o: Opts = { a: 1 };
console.log("b" in o, o.b, Object.keys(o), JSON.stringify(o));
o.c = "late";
o.b = 2;
console.log("b" in o, o.b, o.c, Object.keys(o), Object.values(o), Object.entries(o), JSON.stringify(o), o);
o.b = 3; // already present: order unchanged
console.log(Object.keys(o), o.b, { ...o }, JSON.stringify({ x: 0, ...o }));

// a structural parameter writes keys its argument's literal never had
function tag(p: { id: number; label?: string; note?: string }, label: string): void {
  if (p.label === undefined) p.label = label;
  p.note = `#${p.id}`;
}
const plain = { id: 7 };
tag(plain, "seven");
console.log(plain, Object.keys(plain), JSON.stringify(plain));

// a class instance gets keys outside its fields through an interface view
class Point { x = 1; y = 2; }
interface Named { x: number; name?: string }
const p = new Point();
const named: Named = p;
named.name = "origin";
console.log(named.name, "name" in named, Object.keys(p), JSON.stringify(p), p);

// many added keys (ext grows past the small-table limit), then reads in a loop
const bag: { k0?: number; k1?: number; k2?: number; k3?: number; k4?: number; k5?: number; k6?: number } = {};
bag.k3 = 3; bag.k0 = 0; bag.k6 = 6; bag.k1 = 1; bag.k5 = 5; bag.k2 = 2; bag.k4 = 4;
let sum = 0;
for (const v of Object.values(bag)) sum += v as number;
console.log(Object.keys(bag).join(","), sum, bag.k5, "k7" in bag, Object.entries(bag).length);
