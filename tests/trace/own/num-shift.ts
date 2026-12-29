// Shift operators, including negative and large operands and shift counts >= 32.
console.log(1 << 0, 1 << 1, 1 << 31, 1 << 32, 1 << 33, 1 << -1);
console.log(-1 << 4, 0x7fffffff << 1, 3 << 30);
console.log(256 >> 4, -256 >> 4, -1 >> 31, -1 >> 0, 1 >> 32);
console.log(256 >>> 4, -256 >>> 4, -1 >>> 0, -1 >>> 31, -1 >>> 32);
console.log(4294967295 >> 0, 4294967295 >>> 0, 2 ** 32 + 5 >>> 0);
console.log(5.7 << 2, -5.7 >> 1, 1e10 >>> 0, -1e10 >>> 0);
let h = 0;
const s = "hash me";
for (let i = 0; i < s.length; i++) {
  h = ((h << 5) - h + s.charCodeAt(i)) | 0;
}
console.log(h, h >>> 0);
let u = 0x12345678;
u = (u >>> 8) | (u << 24);
console.log(u, u >>> 0);
