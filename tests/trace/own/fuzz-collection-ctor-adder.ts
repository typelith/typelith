// new Map / Set / WeakMap / WeakSet(iterable) calls this.set / this.add for each entry, as AddEntriesFromIterable does, so a subclass override sees the entries at construction;
// when the adder throws, the iterator is closed before rethrowing. The std constructors must not write the table directly and bypass the override.
const log: string[] = [];
class MM extends Map<string, number> { override set(k: string, v: number): this { log.push("set" + k); return super.set(k, v * 2); } }
const mm = new MM([["a", 1], ["b", 2]]);
console.log(mm.get("a"), mm.get("b"), mm.size, log.join(","));
class SS extends Set<number> { override add(v: number): this { log.push("add" + v); return super.add(v + 100); } }
console.log([...new SS([1, 2, 1])].join(","), log.join(","));
const k1 = {}, k2 = {};
class WM extends WeakMap<object, number> { override set(k: object, v: number): this { log.push("wset" + v); return super.set(k, v + 1); } }
const wm = new WM([[k1, 5], [k2, 6]]);
console.log(wm.get(k1), wm.get(k2), log.join(","));
class WS extends WeakSet<object> { override add(v: object): this { log.push("wadd"); return super.add(v); } }
console.log(new WS([k1, k2]).has(k2), log.join(","));
class Boom extends Map<number, number> { override set(k: number, v: number): this { if (k === 2) throw new Error("no 2"); return super.set(k, v); } }
function* entries(): Generator<[number, number]> { try { yield [1, 1]; yield [2, 2]; yield [3, 3]; } finally { log.push("closed"); } }
try { new Boom(entries()); } catch (e) { console.log((e as Error).message, log[log.length - 1]); }
