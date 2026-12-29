// Regression (minimized from LLVM fuzz seed 30102): InstCombine of LLVM 23.1, when the dividend is provably 0 and the divisor comes from an integer conversion
// (sitofp / uitofp), treats `C * (0 / d)` as never NaN and then turns 0 / d into ±0; JS gets NaN when d is 0.
// The backend puts an optimization barrier on non-constant divisors (packages/compiler-core/src/llback/llb.ts fdiv). Only release builds trigger this (-O0 and dev builds lack the step).
let w = 0;
do {
  console.log(Math.round(0.3) / Math.imul(w, -2.5), 1.14 * (Math.round(0.3) / Math.imul(w, -2.5)));
  const a = Math.imul(w, 3);
  console.log(w / a, Math.round(0.3) / a, 2 * (0 / a), 2 + 0 / (w >>> 0), 3 * ((w & 1) / (w | 0)));
} while (++w < 2);
const xs = [0, 1, 2];
let s = 0;
for (const x of xs) s += 5 * (0 / x);
console.log(s);
