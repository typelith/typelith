// console.log of the iterators of the library: a map or a set tells what is still to come, the others only what they are.
const m = new Map([["a", 1], ["b", 2]]), s = new Set([1, 2]);
const show = (n: string, f: () => unknown): void => { console.log("--", n); console.log(f()); };
show("arr values", () => [1, 2].values()); show("arr entries", () => ["a"].entries()); show("arr keys", () => [1].keys());
show("map entries", () => m.entries()); show("map keys", () => m.keys()); show("map values", () => m.values());
show("set values", () => s.values()); show("set entries", () => s.entries());
show("used", () => { const i = m.keys(); i.next(); return i; });
show("string it", () => "ab"[Symbol.iterator]()); show("matchAll", () => "ab".matchAll(/a/g));
show("gen", () => (function* g() { yield 1; })()); show("agen", () => (async function* g() { yield 1; })());
show("typed", () => new Uint8Array(1).values()); show("helper", () => [1].values().map((x) => x));
const one = new Map([["a", 1]]);
console.log({ a: { b: { c: one.keys() } } }, { a: { b: one.entries() } });
const k = one.keys(); k.next(); console.log(k); k.next(); console.log(k, k.next());
const e = one.entries(); (e as unknown as Record<string, unknown>)["x"] = 1; console.log(e);
const a = [1].values(); (a as unknown as Record<string, unknown>)["x"] = 1; console.log(a); a.next(); a.next(); console.log(a, Object.prototype.toString.call(a));
console.log(Iterator.from({ next() { return { value: 1, done: true } as const; } }), new Headers({ a: "1" }).entries(), new URLSearchParams("a=1").keys());
for (const it of [[1].values(), one.keys(), (function* () { yield 1; })()]) { try { structuredClone(it); console.log("cloned"); } catch (x) { console.log((x as Error).name, (x as Error).message); } }
const n = <T>(x: T): unknown => ({ a: { b: { c: x } } });
console.log(n([1].values()), n(m.entries()), n(new Map().keys()));
