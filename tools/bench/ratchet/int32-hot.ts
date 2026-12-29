// Ratchet probe 5: int32-hot machine multiply / clz32 / bitwise loop.
function hot(n: number): number {
  let h = 1;
  for (let i = 0; i < n; i++) h = (Math.imul(h ^ i, 31) + Math.clz32(h)) | 0;
  return h >>> 0;
}
console.log(hot(2000000));
