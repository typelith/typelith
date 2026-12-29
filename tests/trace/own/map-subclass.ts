class M extends Map<string, number> {
  override entries(): MapIterator<[string, number]> { console.log("entries!"); return super.entries(); }
  override keys(): MapIterator<string> { console.log("keys!"); return super.keys(); }
  override [Symbol.iterator](): MapIterator<[string, number]> { console.log("iter!"); return super[Symbol.iterator](); }
}
const m: Map<string, number> = new M();
m.set("a", 1);
for (const [k, v] of m) console.log(k, v);
for (const k of m.keys()) console.log(k);
for (const [k, v] of m.entries()) console.log(k, v);

class DerivedM extends M {}
const derived: Map<string, number> = new DerivedM();
derived.set("d", 2);
for (const [k, v] of derived) console.log(k, v);
class S extends Set<number> {
  override keys(): SetIterator<number> { console.log("set keys!"); return super.keys(); }
  override values(): SetIterator<number> { console.log("set values!"); return super.values(); }
  override entries(): SetIterator<[number, number]> { console.log("set entries!"); return super.entries(); }
  override [Symbol.iterator](): SetIterator<number> { console.log("set iter!"); return super[Symbol.iterator](); }
}
class DerivedS extends S {}
const s: Set<number> = new DerivedS();
s.add(3);
for (const v of s) console.log(v);
for (const v of s.keys()) console.log(v);
for (const v of s.values()) console.log(v);
for (const [a, b] of s.entries()) console.log(a, b);
function* suspended(): Generator<number> {
  for (const [k, v] of m) { console.log(k); yield v; }
  for (const v of s) yield v;
}
for (const v of suspended()) console.log(v);
