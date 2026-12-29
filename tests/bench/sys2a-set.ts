const s = new Set<number>();
for (let i = 0; i < 128; i++) s.add(i);
let total = 0;
for (let r = 0; r < 4000; r++) {
  for (const v of s) total += v;
}
console.log(total);
