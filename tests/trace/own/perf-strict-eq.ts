// PERF3 (strict.eq on two Values): numbers compare as f64 (NaN, ±0), identical bits are equal, differing
// bits with a non-heap side are not, and two different heap values (strings by content, bigints by value) ask the runtime.
class Box { v: number; constructor(v: number) { this.v = v; } }
const a = new Box(1);
const b = new Box(1);
const s1 = ["ab", "c"].join("");
const s2 = "a" + ["bc"].join("");
const vals: unknown[] = [0, -0, NaN, 1, 1.5, "1", true, false, null, undefined, a, b, s1, s2, "abc", 10n, BigInt(10), 11n];
const rows: string[] = [];
for (let i = 0; i < vals.length; i++) {
  let row = "";
  for (let j = 0; j < vals.length; j++) row += vals[i] === vals[j] ? "1" : (vals[i] !== vals[j] ? "0" : "?");
  rows.push(row);
}
console.log(rows.join("\n"));
let hits = 0;
const pool: unknown[] = [a, b, a, s1, null, 3, undefined, s2];
for (let k = 0; k < 2000; k++) if (pool[k % pool.length] === pool[(k * 7) % pool.length]) hits++;
console.log(hits);
