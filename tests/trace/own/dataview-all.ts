// every DataView read and write (one load / store): endianness, unaligned addresses, bounds, conversion order, subclass override.
const buf = new ArrayBuffer(24);
const v = new DataView(buf, 4, 16);
const bytes = new Uint8Array(buf);
const show = (): string => bytes.join(",");
for (const little of [true, false]) {
  bytes.fill(0);
  v.setUint8(1, 300); v.setInt8(2, -1);
  console.log(v.getUint8(1), v.getInt8(1), v.getUint8(2), v.getInt8(2), show());
  bytes.fill(0);
  v.setUint16(1, 0x8182, little); console.log(v.getUint16(1, little), v.getInt16(1, little), v.getUint16(1, !little), v.getInt16(1, !little), show());
  v.setInt16(3, -2, little); console.log(v.getInt16(3, little), v.getUint16(3, little));
  bytes.fill(0);
  v.setUint32(1, 0x81828384, little); console.log(v.getUint32(1, little), v.getInt32(1, little), v.getUint32(1, !little), v.getInt32(1, !little), show());
  v.setInt32(5, -2, little); console.log(v.getInt32(5, little), v.getUint32(5, little));
  v.setUint32(5, 4294967296 + 7, little); console.log(v.getUint32(5, little));
  bytes.fill(0);
  v.setFloat32(1, 1.5, little); console.log(v.getFloat32(1, little), v.getUint32(1, little), show());
  v.setFloat32(1, NaN, little); console.log(v.getFloat32(1, little), v.getUint32(1, little));
  v.setFloat32(1, 0.1, little); console.log(v.getFloat32(1, little));
  v.setFloat32(1, Infinity, little); console.log(v.getFloat32(1, little));
  bytes.fill(0);
  v.setFloat64(3, 0.1, little); console.log(v.getFloat64(3, little), v.getUint32(3, little), v.getUint32(7, little), show());
  v.setFloat64(3, NaN, little); console.log(v.getFloat64(3, little), v.getUint32(3, little), v.getUint32(7, little));
  v.setFloat64(3, -Infinity, little); console.log(v.getFloat64(3, little));
}
// bounds and index conversion
function attempt(label: string, f: () => unknown): void {
  try { console.log(label, f()); }
  catch (e) { console.log(label, e instanceof RangeError ? "RangeError" : e instanceof TypeError ? "TypeError" : "other"); }
}
attempt("last u8", () => v.getUint8(15));
attempt("past u8", () => v.getUint8(16));
attempt("last u32", () => v.getUint32(12));
attempt("past u32", () => v.getUint32(13));
attempt("last f64", () => v.getFloat64(8));
attempt("past f64", () => v.getFloat64(9));
attempt("negative", () => v.getInt8(-1));
attempt("fraction", () => v.getUint8(1.9));
attempt("string", () => v.getUint8("2"));
attempt("missing", () => v.getUint8());
attempt("infinite", () => v.getUint8(Infinity));
attempt("set past", () => v.setFloat64(9, 1));
// value conversion happens before the range check
let log = "";
const value = { valueOf(): number { log += "value"; return 1; } };
attempt("convert first", () => v.setInt8(99, value));
console.log(log);
// truthiness of le
bytes.fill(0);
v.setUint16(0, 0x0102, 1); console.log(show());
v.setUint16(0, 0x0102, ""); console.log(show());
// a subclass override does not affect the other methods
class Sub extends DataView { override setInt8(_o?: unknown, _x?: unknown): void { console.log("override"); } }
const s = new Sub(buf);
s.setUint8(0, 9); s.setInt8(0, 7); console.log(s.getUint8(0), s.byteLength, s.byteOffset);
console.log(v.byteLength, v.byteOffset, v.buffer === buf, new DataView(buf, 20).byteLength);
