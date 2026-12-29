// release regression: typed-array element reads and writes on integers (registry ByteElem; m3-narrow-int types the loads
// MTY_INT, M5 sign / zero extends and truncates). Signed elements must sign-extend, Uint32 must stay unsigned, stores keep
// the low bits (ToInt32), and a non-integer store still goes through ToInt32.
const i8 = new Int8Array([-128, -1, 0, 127]);
const u8 = new Uint8Array(4);
const i16 = new Int16Array([-32768, -2, 32767, 5]);
const u16 = new Uint16Array(4);
const u32 = new Uint32Array([0xffffffff, 0x80000000, 7, 0]);
const i32 = new Int32Array([-2147483648, -3, 2147483647, 1]);
let acc = 0;
for (let r = 0; r < 3; r++) {
  for (let i = 0; i < 4; i++) {
    acc = (acc + (i8[i]! ^ i16[i]!) + (u32[i]! >>> 1) + (i32[i]! | 0)) | 0;
    u8[i] = (i8[i]! + 300 * r) | 0; // wraps modulo 256
    u16[i] = (u32[i]! + i) >>> 0; // keeps the low 16 bits
  }
}
u8[3] = 257.75; // ToInt32(257.75) = 257, low byte 1
console.log(acc, Array.from(u8).join(","), Array.from(u16).join(","));
let h = 0;
for (let i = 0; i < 4; i++) h = (h * 31 + u8[i]! * 7 + u16[i]! + (u32[i]! & 0xff)) >>> 0;
console.log(h, u32[0]! + u32[1]!, i8[0]! * i16[0]!);
