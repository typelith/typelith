// Math.imul: ToInt32 of both operands, wrapping 32-bit product (NaN, Infinity, fractions, out-of-range, negative results)
const xs = [0, 1, -1, 2, -2, 3, 31, 65535, 65536, 65537, 2147483647, -2147483648, 2147483648, 4294967295, 4294967296,
  4294967297, -4294967295, 0.5, -0.5, 1.9, -1.9, 2.5, 123456789, -123456789, 1e10, -1e10, 1e20, 2 ** 53, -(2 ** 53),
  2 ** 31 + 0.5, NaN, Infinity, -Infinity, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 1e300, 5e-324];
let acc = 0;
let line = "";
for (const a of xs) {
  for (const b of xs) {
    const r = Math.imul(a, b);
    acc = (acc * 31 + r) | 0;
    if (a === b || a === 31) line += r + " ";
  }
}
console.log(line);
console.log(acc);
console.log(Math.imul(0xffffffff, 5), Math.imul(0xfffffffe, 5), Math.imul(-5, 12), Math.imul(2 ** 16, 2 ** 16), Math.imul(65536, 32768));
console.log(Math.imul(NaN, 5), Math.imul(5, Infinity), Math.imul(3.7, 2.9), Math.imul(-3.7, 2.9), Math.imul(2147483647, 2147483647));
let h = 0;
for (let i = 0; i < 1000; i++) h = (Math.imul(h, 31) + i) | 0;
console.log(h);
let s = 12345;
for (let i = 0; i < 1000; i++) { s = Math.imul(s ^ (s >>> 15), 0x2c1b3c6d); s = (s ^ (s >>> 12)) | 0; }
console.log(s);
