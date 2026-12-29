// A single graph crosses collection entries, an error cause and overlapping views.
class URL { x = 1; }
const key = new URL();
const map = new Map<unknown, unknown>();
const set = new Set<unknown>();
const error = new TypeError("cycle", { cause: map });
map.set(key, set);
map.set(map, error);
set.add(key);
set.add(set);
const graph = structuredClone({ map, set, error, key: key as unknown });
console.log(graph.key !== key, graph.key instanceof URL, JSON.stringify(graph.key));
console.log(graph.map.get(graph.key) === graph.set, graph.map.get(graph.map) === graph.error);
console.log(graph.set.has(graph.key), graph.set.has(graph.set), graph.set.has(key));
console.log(graph.error instanceof TypeError, graph.error.message, graph.error.cause === graph.map);

const buffer = new ArrayBuffer(32);
const bytes = new Uint8ClampedArray(buffer, 8, 4);
const view = new DataView(buffer, 8, 8);
const words = new Uint16Array(buffer, 8, 2);
bytes[0] = 42;
const copy = structuredClone({ bytes, view, words, buffer, again: bytes });
console.log(copy.bytes === copy.again, copy.buffer !== buffer, copy.view.buffer === copy.buffer);
console.log(copy.words.buffer === copy.bytes.buffer, copy.bytes.buffer === copy.buffer);
console.log(copy.bytes instanceof Uint8ClampedArray, copy.words instanceof Uint16Array, copy.words.length);
console.log(copy.view.byteOffset, copy.view.byteLength, copy.view.getUint8(0));
copy.bytes[0] = 300;
console.log(copy.view.getUint8(0), bytes[0]);
export {};
