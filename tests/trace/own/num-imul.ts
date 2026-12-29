// Math.imul, Math.clz32 and 32-bit hashing.
console.log(Math.imul(3, 4), Math.imul(-5, 12), Math.imul(0xffffffff, 5), Math.imul(0x7fffffff, 0x7fffffff));
console.log(Math.clz32(1), Math.clz32(0), Math.clz32(-1), Math.clz32(0x80000000), Math.clz32(1000));
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
console.log(fnv1a(""), fnv1a("a"), fnv1a("hello world"), fnv1a("The quick brown fox"));
let seed = 12345;
function rand(): number {
  seed = (Math.imul(seed, 1103515245) + 12345) | 0;
  return (seed >>> 16) & 0x7fff;
}
const r: number[] = [];
for (let i = 0; i < 8; i++) r.push(rand());
console.log(r.join(","));
