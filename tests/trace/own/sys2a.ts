// Existing undefined values differ from absent keys. Computed insertion
// canonicalizes -0 before calling user code, then overwrites a reentrant set.
const map = new Map<number, number | undefined>();
map.set(NaN, undefined);
console.log(map.getOrInsert(NaN, 42), map.size);
console.log(map.getOrInsertComputed(-0, (key) => {
  console.log(1 / key);
  map.set(key, 2);
  return 3;
}), map.get(0), map.getOrInsert(-0, 4));
console.log(map.getOrInsertComputed(0, () => { throw new Error("unexpected callback"); }));
const live = new Set<number>([1, 2]);
const it = live.values();
console.log(it.next().value);
live.clear();
live.add(3);
console.log(it.next().value, it.next().done);
live.add(4);
console.log(it.next().done);

const view = new DataView(new ArrayBuffer(11), 1);
for (const le of [false, true]) {
  view.setUint16(1, 0x80ff, le);
  console.log(view.getInt16(1, le), view.getUint16(1, !le));
  view.setInt32(1, -2147483647, le);
  console.log(view.getUint32(1, le), view.getInt32(1, !le));
  view.setFloat32(1, -0, le);
  console.log(1 / view.getFloat32(1, le), view.getUint32(1, !le));
  view.setFloat64(1, -123.5, le);
  console.log(view.getFloat64(1, le), view.getUint8(le ? 8 : 1));
}
try { view.getFloat64(3); } catch (e) { console.log(e instanceof RangeError); }
console.log(1 / Math.fround(-1e-100), Math.clz32(0), Math.imul(0xffffffff, 2));
const decoder = new TextDecoder(" UTF-8 ");
console.log(decoder.decode(new Uint8Array([65, 240, 159]), {stream: true}));
console.log(decoder.decode(new Uint8Array([152, 128, 66])));
decoder.decode(new Uint8Array([226]), {stream: true});
console.log(decoder.decode(new Uint8Array([65])));
