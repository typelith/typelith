// Exercise zeroing, distinct buffer identities, offsets and live aliases across slab rollover.
const sizes = [0, 1, 255, 256, 257, 576, 1088, 3136, 4095, 4096, 4097];
const kept: Uint8Array[] = [];
let zero = 0;
for (let round = 0; round < 5; round++) {
  for (let j = 0; j < sizes.length; j++) {
    const size = sizes[j]!;
    const a = new Uint8Array(size);
    for (let i = 0; i < size; i++) zero += a[i]!;
    if (size > 0) { a[0] = j + round; a[size - 1] = 255 - j - round; }
    kept.push(a);
  }
}
let sum = 0;
let distinct = true;
for (let j = 0; j < kept.length; j++) {
  const a = kept[j]!;
  if (j > 0 && a.buffer === kept[j - 1]!.buffer) distinct = false;
  if (a.length > 1) {
    const alias = new Uint8Array(a.buffer, 1, a.length - 1);
    sum += a[0]! + alias[alias.length - 1]!;
    alias[0] = 91;
    sum += a[1]!;
  }
}
console.log(zero, sum, distinct);
