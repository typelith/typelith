interface Shape { readonly x: number; }
class V { constructor(readonly x: number) {} }
class Fields {
  constructor(readonly value: V | undefined, readonly ref: Shape | null,
    readonly array: number[], readonly fn: () => number, readonly flag: boolean) {}
}
class Empty { static count = 0; constructor() { Empty.count++; } }
class OtherEmpty {}
function eq(a: unknown, b: unknown): boolean { return a === b; }
const v = new V(2);
const twin = new V(2);
const shape = v as Shape;
const twinShape = twin as Shape;
console.log(shape === twinShape, eq(shape, twinShape));
const array = [1, 2];
const fn = (): number => 1;
const a = new Fields(v, shape, array, fn, true);
const b = new Fields(twin, shape, array, fn, true);
const c = new Fields(v, twinShape, array, fn, true);
const d = new Fields(v, shape, [1, 2], fn, true);
const e = new Fields(v, shape, array, (): number => 1, true);
console.log(a === b, a === c, a === d, a === e);
const m = new Map<Fields, number>();
m.set(a, 1); m.set(b, 2); m.set(c, 3); m.set(d, 4); m.set(e, 5);
console.log(m.size, m.get(a), m.get(b), m.get(c), m.get(d), m.get(e));
const missing = new Fields(undefined, null, array, fn, false);
const missingTwin = new Fields(undefined, null, array, fn, false);
console.log(missing === missingTwin, missing === a);
m.set(missing, 6); m.set(missingTwin, 7);
console.log(m.size, m.get(missing));
const empty = new Set<unknown>();
empty.add(new Empty() as unknown); empty.add(new Empty() as unknown);
empty.add(new OtherEmpty() as unknown);
console.log(empty.size, Empty.count, empty.has(new Empty() as unknown), Empty.count);
const table = new Map<V, number>();
for (let i = 0; i < 100; i++) table.set(new V(i), i + 1);
for (let i = 0; i < 100; i++) table.set(new V(i), i + 2);
let total = 0;
for (let i = 0; i < 100; i++) total += table.get(new V(i)) ?? -1000;
console.log(table.size, total);
for (let i = 0; i < 90; i++) table.delete(new V(i));
console.log(table.size, table.get(new V(99)), table.has(new V(1)));
const weak = new WeakMap<V, number>();
const ws = new WeakSet<V>();
try { weak.set(v, 1); } catch { console.log('typed weakmap rejected'); }
try { ws.add(v); } catch { console.log('typed weakset rejected'); }
try { new WeakMap<V, number>([[v, 1]]); } catch { console.log('weakmap constructor rejected'); }
try { new WeakSet<V>([v]); } catch { console.log('weakset constructor rejected'); }

class RefUnion { constructor(readonly ref: Shape | number | string) {} }
const ru = new RefUnion(shape);
console.log(ru === new RefUnion(shape), ru === new RefUnion(twinShape));
console.log(new RefUnion(2) === new RefUnion(2), new RefUnion('x') === new RefUnion('x'));
const unions = new Set<RefUnion>();
unions.add(ru); unions.add(new RefUnion(shape)); unions.add(new RefUnion(twinShape));
unions.add(new RefUnion(NaN)); unions.add(new RefUnion(NaN));
unions.add(new RefUnion('x')); unions.add(new RefUnion('x'));
console.log(unions.size, unions.has(new RefUnion(shape)), unions.has(new RefUnion(NaN)));
