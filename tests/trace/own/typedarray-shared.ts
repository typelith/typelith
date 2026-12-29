const buffer = new ArrayBuffer(5);
const unsigned = new Uint8Array(buffer);
const signed = new Int8Array(buffer);
unsigned[1] = 255;
try {
  const a = signed.subarray(1, 3);
  console.log(a.length, a.byteOffset, a.buffer === buffer, a[0]);
} catch(e) { console.log((e as Error).name); }
try {
  const b = unsigned.subarray(1, 3);
  console.log(b.length, b.byteOffset, b.buffer === buffer, b[0]);
} catch(e) { console.log((e as Error).name); }
const normalU: Uint8Array = unsigned.subarray(1, 3);
const normalS: Int8Array = signed.subarray(1, 3);
normalU[0] = 254;
console.log(normalU[0], normalS[0]);
normalS[1] = -3;
console.log(normalU[1], normalS[1]);
class PoisonShared extends Uint8Array {
  __start: number = 99;
  __length: number = 0;
  override get buffer(): ArrayBuffer { throw new Error('poison'); }
  override get length(): number { throw new Error('poison'); }
}
const poisoned = new PoisonShared(buffer);
const crossPoison = poisoned.subarray(1, 3);
console.log(crossPoison[0]);
crossPoison[0] = 253;
console.log(poisoned[1]);
