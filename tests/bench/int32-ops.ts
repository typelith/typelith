// tools/bench.mjs: 32-bit integer arithmetic on number locals (xorshift, popcount, a murmur-style mix), no arrays.
function popcount(x: number): number {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  x = (x + (x >>> 4)) & 0x0f0f0f0f;
  return Math.imul(x, 0x01010101) >>> 24;
}
function mix(h: number, k: number): number {
  k = Math.imul(k, 0xcc9e2d51);
  k = (k << 15) | (k >>> 17);
  k = Math.imul(k, 0x1b873593);
  h ^= k;
  h = (h << 13) | (h >>> 19);
  return (Math.imul(h, 5) + 0xe6546b64) | 0;
}
let s = 0x12345678;
let bits = 0;
let h = 0;
for (let i = 0; i < 100000000; i++) {
  s ^= s << 13;
  s ^= s >>> 17;
  s ^= s << 5;
  bits += popcount(s);
  h = mix(h, s);
}
console.log(bits, h >>> 0);
