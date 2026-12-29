// A subclass of a typed-array kind anywhere in the program keeps for-of on that kind on the iterator protocol (the
// subclass may override values / @@iterator); other kinds still take the index loop (compiler-core W0.5 forOfTyped).
class Doubled extends Uint8Array {
  override *[Symbol.iterator](): IterableIterator<number, undefined> {
    for (let i = 0; i < this.length; i++) yield this[i]! * 2;
  }
}
function total(a: Uint8Array): number {
  let s = 0;
  for (const x of a) s += x;
  return s;
}
function totalI32(a: Int32Array): number {
  let s = 0;
  for (const x of a) s += x;
  return s;
}
const d = new Doubled(3);
d[0] = 1; d[1] = 2; d[2] = 200;
console.log(total(d), total(new Uint8Array([1, 2, 200])), totalI32(new Int32Array([-1, 5, 1 << 30])));
const seen: number[] = [];
for (const x of d) seen.push(x);
console.log(seen.join(","), d.length, d[2]);
