// crypto.getRandomValues (WebCrypto §10.1.1): only INTEGER typed arrays are accepted. Float32Array / Float64Array (reached through a
// widened call, since the declared constraint only admits the integer views: a Float32Array argument is a compile error) throw a DOMException named TypeMismatchError (legacy code 17); a
// DataView is rejected the same way; the integer views are filled (BigInt64Array / BigUint64Array are outside the subset: the front end has no BigInt typed arrays) and returned.
function probe(label: string, value: unknown): void {
  try {
    const out = (crypto.getRandomValues as (array: unknown) => unknown)(value);
    console.log(label, "ok", out === value);
  } catch (e) {
    const d = e as DOMException;
    console.log(label, d instanceof DOMException, d.name, d.code);
  }
}
probe("f32", new Float32Array(2));
probe("f64", new Float64Array(2));
probe("dataview", new DataView(new ArrayBuffer(8)));
probe("u8", new Uint8Array(4));
probe("i32", new Int32Array(4));
probe("u8c", new Uint8ClampedArray(4));
const u16 = crypto.getRandomValues(new Uint16Array(64));
console.log(u16.length, u16.some((x) => x !== 0));
