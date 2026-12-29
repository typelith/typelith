// Ratchet probe 3: Array.reduce inlined with zero closure allocation.
const xs: number[] = [];
for (let i = 0; i < 256; i++) xs.push((i * 17 + 3) % 97);
let total = 0;
for (let r = 0; r < 5000; r++) {
  xs[r & 255] = (xs[r & 255]! + 1) & 127;
  total += xs.reduce((a, b) => a + b, 0);
}
console.log(total);
