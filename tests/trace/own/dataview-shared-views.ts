// DataView 32-bit / float accessors over one buffer shared with Uint8Array / Int8Array views:
// endianness, cross-width reads, bounds errors, and view length / offset construction.
const buf = new ArrayBuffer(16);
const dv = new DataView(buf);
dv.setInt32(0, -123456789);
console.log(dv.getInt32(0), dv.getInt32(0, true), dv.getUint32(0), dv.getUint8(0), dv.getInt16(2));
dv.setUint32(4, 0xdeadbeef, true);
console.log(dv.getUint32(4, true), dv.getUint32(4), dv.getInt32(4, false));
dv.setFloat32(8, 1.1);
console.log(dv.getFloat32(8), dv.getFloat32(8, true), dv.getUint8(8));
dv.setFloat64(8, Math.PI, true);
console.log(dv.getFloat64(8, true), dv.getFloat64(8), dv.getInt32(8, true), dv.getInt32(12));
try { dv.getInt32(13); } catch (e) { console.log((e as Error).name); }
try { dv.getFloat64(-1); } catch (e) { console.log((e as Error).name); }
try { dv.setFloat64(9, 1); } catch (e) { console.log((e as Error).name); }
try { dv.setFloat32(13, 1, true); } catch (e) { console.log((e as Error).name); }

// byte views over the same buffer see DataView writes, and the reverse
const u = new Uint8Array(buf, 4, 4);
console.log(u.length, u.byteOffset, u.byteLength, [...u].join(","));
const i8 = new Int8Array(buf, 12);
console.log(i8.length, i8.byteOffset, [...i8].join(","));
u[0] = 1; u[1] = 2; u[2] = 3; u[3] = 4;
console.log(dv.getUint32(4), dv.getUint32(4, true), dv.getInt16(5), dv.getFloat32(4));
i8.fill(-1);
console.log(dv.getInt32(12), dv.getUint32(12, true), Number.isNaN(dv.getFloat32(12)));

// an offset DataView addresses relative to its own start
const inner = new DataView(buf, 4, 8);
inner.setInt32(4, -2, true);
console.log(inner.byteOffset, inner.byteLength, inner.getInt32(0), dv.getInt32(8, true), [...new Uint8Array(buf, 8, 4)].join(","));
try { inner.getUint32(5); } catch (e) { console.log((e as Error).name); }
const sub = u.subarray(1, 3);
const subView = new DataView(sub.buffer, sub.byteOffset, sub.byteLength);
console.log(subView.byteOffset, subView.byteLength, subView.getUint16(0), subView.getInt16(0, true));

// length / buffer construction
console.log(new Uint8Array(3).length, new Int8Array(0).length, new Uint8Array(buf).length, new Int8Array(buf, 16).length);
console.log(new Uint8Array(2.7).length, new Int8Array(buf, 3.9, 2.2).byteOffset, new Int8Array(buf, 3, 2).length);
try { new Uint8Array(-1); } catch (e) { console.log((e as Error).name); }
try { new Uint8Array(buf, 17); } catch (e) { console.log((e as Error).name); }
try { new Uint8Array(buf, 2, 15); } catch (e) { console.log((e as Error).name); }
try { new Int8Array(buf, -1); } catch (e) { console.log((e as Error).name); }
try { new DataView(buf, 10, 7); } catch (e) { console.log((e as Error).name); }
