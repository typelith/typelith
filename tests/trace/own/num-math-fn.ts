// Transcendental Math functions (printed with fixed precision to avoid libm ulp noise).
function p(x: number): string {
  return x.toFixed(9);
}
console.log(Math.sqrt(16), Math.sqrt(2), Math.sqrt(-1), Math.sqrt(0));
console.log(p(Math.exp(1)), p(Math.log(10)), p(Math.log2(1024)), p(Math.log10(1000)));
console.log(p(Math.sin(0.5)), p(Math.cos(0.5)), p(Math.tan(0.5)), p(Math.atan(1) * 4));
console.log(p(Math.atan2(1, -1)), p(Math.atan2(-1, -1)), p(Math.hypot(3, 4)), p(Math.hypot(1, 2, 2)));
console.log(Math.exp(0), Math.log(1), Math.log(0), Math.log(-1));
console.log(p(Math.PI), p(Math.E), p(Math.LN2), p(Math.LN10));
console.log(Math.fround(5.5), Math.fround(5.05) === 5.05, Math.fround(2 ** 128));
let s = 0;
for (let i = 1; i <= 100; i++) s += Math.sqrt(i);
console.log(p(s));
