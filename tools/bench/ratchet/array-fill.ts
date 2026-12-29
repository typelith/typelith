// Keep every fill observable with changing values and an indexed read.
const values: number[] = new Array<number>(4096);
let sum = 0;
for (let i = 0; i < 512; i++) {
  values.fill(i + 0.25);
  sum += values[(i * 37) & 4095]!;
}
for (const x of values) sum += x;
console.log(sum);
