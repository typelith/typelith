// @deviation: #68 — the methods of a subclass of a typed array give arrays of the built-in class
class Bytes extends Uint8Array {}
const b = new Bytes([1, 2, 3]);
for (const [name, r] of [["slice", b.slice(1)], ["map", b.map(x => x)], ["filter", b.filter(() => true)], ["subarray", b.subarray(1)]] as const) {
  console.log(name, r.join(), r instanceof Uint8Array, r instanceof Bytes); // the last one is true in Node
}
console.log(b instanceof Bytes);
