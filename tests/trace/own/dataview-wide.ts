const buf = new ArrayBuffer(12);
const view = new DataView(buf, 1, 10);
for (const le of [false, true]) {
  view.setBigInt64(1, -0x102030405060708n, le);
  console.log(view.getBigInt64(1, le).toString(), view.getBigUint64(1, !le).toString());
  view.setBigUint64(2, 0x18000000000000001n, le);
  console.log(view.getBigInt64(2, le).toString(), view.getBigUint64(2, le).toString());
  for (const x of [0, -0, 2 ** -25, 3 * 2 ** -25, 2 ** -14, 1 + 2 ** -11,
                   1 + 2 ** -11 + 2 ** -40, 1 + 3 * 2 ** -11, 65504, 65520, -Infinity]) {
    view.setFloat16(8, x, le);
    console.log(view.getUint16(8, le), view.getFloat16(8, le));
  }
  view.setFloat16(1, NaN, le);
  console.log(Number.isNaN(view.getFloat16(1, le)));
}
try { view.getBigUint64(3); } catch (e) { console.log(e instanceof RangeError); }
try { view.setFloat16(9, 1); } catch (e) { console.log(e instanceof RangeError); }
try { view.setBigInt64(99, 4); } catch (e) { console.log(e instanceof TypeError); }
const offset = { valueOf(): number { console.log("offset"); return 1; } };
const value = { valueOf(): bigint { console.log("value"); return -3n; } };
view.setBigUint64(offset, value);
console.log(view.getBigInt64("1").toString());
try { view.setBigInt64(-1, value); } catch (e) { console.log(e instanceof RangeError); }
try { view.setBigInt64(100, value); } catch (e) { console.log(e instanceof RangeError); }
console.log(view.getFloat16());
// Every finite binary16 value (and both infinities) must round-trip exactly.
let mismatches = 0;
for (let bits = 0; bits < 65536; bits++) {
  view.setUint16(0, bits);
  const x = view.getFloat16(0);
  if ((bits & 0x7fff) > 0x7c00) {
    if (!Number.isNaN(x)) mismatches++;
  } else {
    view.setFloat16(0, x, true);
    if (view.getUint16(0, true) !== bits) mismatches++;
  }
}
console.log("roundtrip", mismatches);
// A BYOB read transfers the backing store synchronously.
const stream = new ReadableStream({ type: "bytes", start(c) { c.close(); } });
stream.getReader({ mode: "byob" }).read(new Uint8Array(buf));
try { view.getFloat16(99); } catch (e) { console.log(e instanceof TypeError); }
try { view.setBigUint64(0, value); } catch (e) { console.log(e instanceof TypeError); }
try { view.getBigInt64(-1); } catch (e) { console.log(e instanceof RangeError); }
