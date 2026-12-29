// Classes as values: each evaluation of a class is the same value (a static closure in `.rodata`); new / static member reads / static method calls / taking static method values through the class value,
// `.name` / `.length`, `x instanceof k` and `o.constructor === k` (k is a class value at run time).
class Base {
  static count = 0;
  static label = "base";
  static get twiceCount(): number { return Base.count * 2; }
  static bump(): number {
    Base.count++;
    return Base.count;
  }
  static twice(n: number): number { return n * 2; }
  tag(): string { return "base"; }
}
class Mid extends Base {
  static extra = "x";
  override tag(): string { return "mid"; }
}
const Leaf = class extends Mid {
  override tag(): string { return "leaf"; }
};
function show(k: typeof Base): string {
  return k.name + ":" + k.label + ":" + k.count + ":" + k.twiceCount;
}
const ks: (typeof Base)[] = [Base, Mid, Leaf];
for (const k of ks) console.log(show(k), k.bump(), k.twice(4), new k().tag());
const v: typeof Base = Mid;
console.log(Base.count, v.count, "extra" in v, "count" in v, "nope" in v);
const t = v.twice;
console.log(t(5), t === Base.twice);
function isA(x: unknown, k: typeof Base): boolean {
  return x instanceof k;
}
const objs: Base[] = [new Base(), new Mid(), new Leaf()];
for (const k of ks) console.log(k.name, isA(objs[0], k), isA(objs[1], k), isA(objs[2], k), isA(1, k));
for (const o of objs) console.log(o.constructor === Base, o.constructor === Mid, o.constructor === Leaf);
const pick = (i: number): typeof Base => (i === 0 ? Base : i === 1 ? Mid : Leaf);
let total = "";
for (let i = 0; i < 6; i++) total += new (pick(i % 3))().tag();
console.log(total, pick(1) === Mid, pick(2) !== pick(1), ks[1] === Mid, Base.length);
