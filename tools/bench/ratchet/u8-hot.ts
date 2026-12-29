// Ratchet probe 4: u8-hot Uint8Array byte loop.
const N = 4096;
const src = new Uint8Array(N);
const dst = new Uint8Array(N);
for (let i = 0; i < N; i++) src[i] = (i * 37 + 11) & 0xff;
let acc = 0;
for (let r = 0; r < 500; r++) {
  const mask = r & 0xff;
  for (let i = 0; i < N; i++) {
    const b = (src[i]! ^ mask) & 0xff;
    dst[i] = b;
    acc = (acc + b) | 0;
  }
}
let check = 0;
for (let i = 0; i < N; i++) check = (check + dst[i]!) | 0;
console.log(acc, check);
