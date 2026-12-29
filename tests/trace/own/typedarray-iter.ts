const buffer = new ArrayBuffer(5);
const u = new Uint8Array(buffer, 1, 3);
const s = new Int8Array(buffer, 1, 3);
u[0] = 127; u[1] = 255; u[2] = 128;
const early = s.values();
const earlyFirst = early.next();
console.log('early', earlyFirst);
for (const value of u) console.log('u', value);
for (const value of s) console.log('s', value);
for (const key of s.keys()) console.log('key', key);
for (const entry of s.entries()) console.log('entry', entry[0], entry[1]);
console.log([...s], Array.from(u));
const [first, ...rest] = s;
console.log(first, rest);
const it = s.values();
console.log(it.next());
new DataView(buffer).setUint8(2, 3);
console.log('early live', early.next());
console.log(it.next(), it.next(), it.next(), it.next());
console.log(s.values().next(), u.values().next());
const empty = new Uint8Array(0).values();
const a = empty.next(), b = empty.next();
console.log(a, b, a === b, empty[Symbol.iterator]() === empty);
class PoisonIter extends Uint8Array {
  __index: number = 99;
  __length: number = 0;
  override get length(): number { throw new Error('poison'); }
  override values(): TypedArrayIterator<number> { throw new Error('values override'); }
}
const poison = new PoisonIter(buffer, 1, 3);
for (const value of poison) console.log('poison', value);
const entries = u.entries();
const entryA = entries.next(), entryB = entries.next();
if (!entryA.done && !entryB.done) {
  console.log(entryA.value === entryB.value, entryA.value, entryB.value);
  entryA.value[0] = 99;
  console.log(entryB.value);
}
const asArrayIterator: ArrayIterator<number> = u.values();
const asIterableIterator: IterableIterator<number> = s.values();
console.log(asArrayIterator[Symbol.iterator]() === asArrayIterator,
  asIterableIterator[Symbol.iterator]() === asIterableIterator);
