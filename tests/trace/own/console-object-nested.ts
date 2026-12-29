// console.log of nested objects: depth limit 2 ([Object], [Array], [ClassName]).
class Leaf {
  v = 1;
}
const deep = { l1: { l2: { l3: { l4: 1 } }, arr: [[[1]]] }, top: 0 };
console.log(deep);
console.log({ a: { b: { c: {} } } });
console.log({ a: { b: { c: [] as number[] } } });
console.log({ a: { b: { c: new Leaf() } } });
console.log([[[{ x: 1 }]]]);
console.log([{ o: { p: { q: 1 } } }]);
const m = new Map<string, { v: number }>();
m.set("k", { v: 1 });
console.log({ m: m }, m);
const s = new Set<{ q: number[] }>();
s.add({ q: [1] });
console.log(s);
