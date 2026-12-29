class Ref { n = 1; }
class V { constructor(readonly n: number, readonly s: string, readonly ref: Ref) {} }
class W { constructor(readonly v: V) {} }
class Other { constructor(readonly n: number, readonly s: string, readonly ref: Ref) {} }
const r = new Ref();
const a = new V(NaN, 'x', r);
const b = new V(NaN, 'x', r);
const m = new Map<V, number>();
m.set(a, 1); m.set(b, 2);
console.log(m.size, m.get(a), m.get(b), m.has(new V(NaN, 'x', r)));
m.set(new V(0, 'z', r), 3); m.set(new V(-0, 'z', r), 4);
console.log(m.size, m.get(new V(0, 'z', r)));
m.set(new V(NaN, 'x', new Ref()), 5);
console.log(m.size, m.delete(b), m.has(a));
const mixed = new Map<unknown, number>();
mixed.set(a as unknown, 1); mixed.set(b as unknown, 2);
mixed.set(0, 3); mixed.set('x', 4);
mixed.set(new Other(NaN, 'x', r) as unknown, 5);
console.log(mixed.size, mixed.get(a as unknown), mixed.get(0), mixed.get('x'));
const s = new Set<W>();
s.add(new W(a)); s.add(new W(b));
console.log(s.size, s.has(new W(new V(NaN, 'x', r))), s.delete(new W(b)), s.size);
const weak = new WeakMap<object, number>();
const ws = new WeakSet<object>();
try { weak.set(a, 1); console.log('weakmap accepted'); } catch { console.log('weakmap rejected'); }
try { ws.add(a); console.log('weakset accepted'); } catch { console.log('weakset rejected'); }
console.log(weak.has(a as unknown as object), ws.has(a as unknown as object));
weak.set(r, 9); ws.add(r);
console.log(weak.get(r), ws.has(r));
