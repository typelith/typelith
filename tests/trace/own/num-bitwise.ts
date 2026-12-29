// Bitwise operators with ToInt32 semantics.
console.log(5 & 3, 5 | 3, 5 ^ 3, ~5, ~-1, ~0);
console.log(-1 & 0xff, -256 | 15, 0xf0f0 ^ 0xffff);
console.log(0xffffffff | 0, 0x80000000 | 0, 4294967296 | 0, 4294967297 | 0);
console.log(1.9 | 0, -1.9 | 0, 2147483648.5 | 0, -2147483649 | 0);
console.log(1e10 | 0, 1e20 | 0, NaN | 0, Infinity | 0, -Infinity & 1);
console.log(~~3.7, ~~-3.7, 0x12345678 & 0xff00ff00, 123456789 ^ 987654321);
let flags = 0;
flags |= 1 << 3;
flags |= 1 << 5;
flags &= ~(1 << 3);
flags ^= 0xff;
console.log(flags);
