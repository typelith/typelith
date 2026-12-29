// accessing the result of an untyped JSON.parse (a dictionary) through a structural type: members are looked up in the dictionary by key.
// reading and `as` must not silently give undefined: `(u as { n: number }).n` gives 3, as in V8JS.
function parse(text: string): unknown {
  return JSON.parse(text);
}

interface Item { id: number; name: string; tags: string[]; }
interface Resp { ok: boolean; count: number; items: Item[]; meta: { page: number; next: string | null }; note?: string; }
const u = parse('{"ok":true,"count":2,"items":[{"id":1,"name":"a","tags":["x","y"]},{"id":2,"name":"b","tags":[]}],"meta":{"page":3,"next":null},"keys":"K","vals":7,"index":"I","find":"F"}');
const r = u as Resp;
console.log(r.ok, r.count, r.items.length, r.meta.page, r.meta.next, r.note);
let sum = 0;
for (const it of r.items) {
  sum += it.id;
  console.log(it.id, it.name, it.tags.length, it.tags.join("|"));
}
console.log(sum, r.count + 1, r.items[1]!.name.toUpperCase());

// a key with the same name as a field / method of the dictionary implementation reads the key, not the implementation detail
const k = u as { keys: string; vals: number; index: string; find: string; dead?: number };
console.log(k.keys, k.vals, k.index, k.find, k.dead);

// writes: the same object, visible through the dictionary view
r.count = 10;
r.note = "hi";
r.count += 1;
r.count++;
console.log(r.count, r.note, JSON.stringify(u));
const d = u as Record<string, unknown>;
console.log(d["count"], d["note"], Object.keys(d).join(","));

// shape literals, class instances and dictionaries mixed under one structural type
class P {
  id: number;
  name: string;
  constructor(id: number, name: string) {
    this.id = id;
    this.name = name;
  }
}
interface HasId { id: number; name: string }
const hs: HasId[] = [new P(7, "cls"), parse('{"id":8,"name":"dict"}') as HasId, { id: 9, name: "shape" }];
console.log(hs.map((h: HasId): string => h.id + h.name).join(" "));
let t = 0;
for (let i = 0; i < 3000; i++) t += hs[i % 3]!.id;
console.log(t);

// missing keys, optional members, optional chaining, destructuring, spread
const m = parse("{}") as { a?: number; b: number | undefined };
console.log(m.a, m.b, "a" in (m as object));
type S = { n: number; s: string; xs: number[]; o?: { z: boolean } };
const v = parse('{"n":4,"s":"q","xs":[1,2,3],"o":{"z":true}}') as S;
const { n, s } = v;
console.log(n, s, v.o?.z, v.xs.length, v.xs[1], v.xs.map((x: number): number => x * 2).join(","));
const copy = { ...v, n: 9 };
console.log(copy.n, copy.s, JSON.stringify(copy), Object.keys(v).join(","));
const nul = parse("null") as { a: number } | null;
console.log(nul?.a, nul === null);

// function-valued members: called as closures; TypeError when the key is absent
const fd: Record<string, () => string> = { hello: (): string => "called" };
const fv = fd as unknown as { hello(): string };
console.log(fv.hello());
try {
  (fd as unknown as { nope(): string }).nope();
  console.log("no throw");
} catch (e) {
  console.log("caught", e instanceof TypeError);
}

// default stringification is unaffected
console.log(String(u), `${parse('{"toString":1}') === null}`);
