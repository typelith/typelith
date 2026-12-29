const m = new Map<number, number>();
for (let i = 0; i < 128; i++) m.set(i, i + 1);
let total = 0;
for (let r = 0; r < 4000; r++) {
  for (const v of m.values()) total += v;
}
console.log(total);
