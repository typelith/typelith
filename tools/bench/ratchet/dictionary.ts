// Computed keys on an open record, mixing hits at different insertion positions.
const table: Record<string, number> = {};
const keys: string[] = [];
for (let i = 0; i < 64; i++) {
  const key = "field" + i;
  keys.push(key);
  table[key] = i;
}
let sum = 0;
for (let i = 0; i < 200000; i++) sum += table[keys[i & 63]!]!;
console.log(sum);
