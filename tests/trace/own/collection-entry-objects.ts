// (review fix lane): Map / WeakMap constructors read an entry that is an object but not an array with Get(entry, "0") and
// Get(entry, "1") (AddEntriesFromIterable): `{ 0: k, 1: v }` and typed arrays are entries; a getter that throws closes the iterator.
const log: string[] = [];
const m = new Map<string, number>([{ 0: "a", 1: 1 }, { 0: "b" }] as unknown as [string, number][]);
console.log(m.get("a"), m.has("b"), m.get("b"), m.size);
const typed = new Map<number, number>([new Uint8Array([7, 8])] as unknown as [number, number][]);
console.log(typed.get(7), typed.size);
const key = {};
const w = new WeakMap<object, number>([{ 0: key, 1: 5 }] as unknown as [object, number][]);
console.log(w.get(key), w.has(key));
function* entries(): Generator<unknown> {
  try { yield { get 0(): string { throw new Error("get0"); }, 1: 1 }; yield { 0: "never", 1: 2 }; } finally { log.push("closed"); }
}
try { new Map(entries() as Iterable<[string, number]>); } catch (e) { console.log((e as Error).message, log.join(",")); }
log.length = 0;
try { new WeakMap(entries() as Iterable<[object, number]>); } catch (e) { console.log((e as Error).message, log.join(",")); }
try { new Map(["x"] as unknown as [string, number][]); } catch (e) { console.log(e instanceof TypeError); }
