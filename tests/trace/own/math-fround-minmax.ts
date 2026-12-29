// Math.fround edge cases and Math.min / Math.max with several arguments (evaluation order, NaN, +/-0)
const vals = [0, 1, -1, 0.1, -0.1, 1 / 3, 16777217, 16777216, 3.4028234663852886e38, 3.4028235677973366e38,
  3.4028235677973362e38, 3.4028236e38, 1e39, -1e39, Infinity, -Infinity, NaN, 1.401298464324817e-45,
  7.006492321624085e-46, 7.006492321624086e-46, 1e-46, 1e-45, 2.2250738585072014e-308, 5e-324, 1.17549435e-38,
  1.1754942e-38, 123456789.123, 0.1 + 0.2, 8388608.5, 8388609.5, 2 ** 24 + 1, -(2 ** 24 + 3)];
let out = "";
for (const v of vals) out += String(Math.fround(v)) + " ";
console.log(out);
console.log(Math.fround(NaN), Math.fround(5.5), Math.fround(5.05), 1 / Math.fround(-1e-50) < 0 || 1 / Math.fround(-1e-50) > 0);

let log = "";
function t(label: string, v: number): number { log += label; return v; }
console.log(Math.min(t("a", 3), t("b", 1), t("c", 2)), log);
log = "";
console.log(Math.max(t("a", 3), t("b", 1), t("c", 2), t("d", 9), t("e", 4)), log);
console.log(Math.min(1, 2, NaN), Math.max(NaN, 1, 2), Math.min(1, NaN, 2), Math.max(1, 2, 3, NaN));
const mz = Math.min(0, -0, 0);
const pz = Math.max(-0, 0, -0);
console.log(mz === 0, pz === 0);
console.log(Math.min(-Infinity, 5, Infinity), Math.max(-Infinity, 5, Infinity), Math.min(1, 2, 3, 4, 5, 6), Math.max(1, 2, 3, 4, 5, 6));
console.log(Math.min(), Math.max(), Math.min(4), Math.max(4), Math.min(4, 2), Math.max(4, 2));
const arr = [5, 2, 8, 1];
console.log(Math.min(...arr), Math.max(...arr), Math.min(0, ...arr), Math.max(...arr, 100, 200));
let n = 0;
function nxt(): number { n++; return n * 10 % 7; }
console.log(Math.max(nxt(), nxt(), nxt(), nxt()), n);
console.log(Math.min(2.5, 1.5, 3.5), Math.max(2.5, 1.5, 3.5), Math.min(1e300, -1e300, 0), Math.max(NaN, NaN, 1));
