// A DataView over a SharedArrayBuffer may read and write at any offset, aligned or not, also across a cache line.
const memory = new SharedArrayBuffer(160);
const all = new Uint8Array(memory);
const seen: string[] = [];
let sum = 0;
function fill(): void { for (let i = 0; i < all.length; i++) all[i] = (i * 37 + 11) & 255; }
for (const start of [0, 1, 3, 57]) {
  const v = new DataView(memory, start);
  fill();
  for (let o = 0; o < 9; o++) for (const little of [true, false]) {
    sum += v.getUint16(o, little) + v.getInt16(o, little) + v.getUint32(o, little) + v.getInt32(o, little);
    sum = sum % 1e9 + Number(v.getBigUint64(o, little) % 1000003n) + Number(v.getBigInt64(o, little) % 1009n);
    v.setInt16(o, -2 - o, little); sum += v.getInt16(o, little);
    v.setUint32(o, 0xf1020304 + o, little); sum += v.getUint32(o, little) % 1000;
    v.setFloat32(o, 1.5 + o, little); sum += v.getFloat32(o, little);
    v.setFloat64(o, -Math.PI * o, little); sum += v.getFloat64(o, little);
    v.setBigInt64(o, -123456789012345n - BigInt(o), little); sum += Number(v.getBigInt64(o, little) % 997n);
  }
  seen.push(start + ":" + all.slice(start, start + 20).join(" "));
}
console.log(sum.toFixed(3));
for (const s of seen) console.log(s);
// constant offsets, where the optimizer knows the low address bits
const one = new DataView(memory, 1);
function put(o: number): number { one.setUint32(o, 0x01020304, true); return one.getUint8(o) + one.getUint8(o + 3) * 10; }
console.log(put(0), put(1), put(2), put(3));
// typed arrays stay aligned
const f = new Float64Array(memory, 8, 4), h = new Uint16Array(memory, 2, 3);
f[1] = 0.1; h[2] = 65535;
console.log(f[1], h[2], all[6], all[7]);
