// fdiv divisors: a MIR constant divisor is written as a literal (x / 2 may become x * 0.5), a divisor whose range
// excludes 0 needs no optimization barrier; every other divisor keeps the barrier
// (tests/trace/own/llvm-fdiv-zero-sitofp.ts). All results must match V8, including 0 / 0, x / 0 and the sign of zero.
function consts(n: number): string {
  const out: number[] = [];
  for (let i = -3; i < n; i++) {
    out.push(i / 2, (i * (i + 1)) / 2, i / 0.1, i / 3, 1 / (i / 4 + 1.5));
  }
  return out.join(",");
}

function zeros(n: number): string {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const z = i - i;
    out.push(String(z / 0), String(i / 0), String(-i / 0), String(0 / (i + 1)), String(3 * (0 / (i + 1))), String(2 * (z / (i * 0))));
  }
  return out.join(",");
}

// Nonzero by range: k in [1, 8] and [-8, -1]; the dividend is zero on some iterations
function ranged(xs: number[]): string {
  const out: number[] = [];
  for (let i = 0; i < xs.length; i++) {
    const k = (i & 7) + 1;
    const m = -k;
    const zero = (i & 1) * 0;
    out.push(zero / k, 5 * (zero / m), xs[i]! / k, (i * 3) / m);
  }
  return out.join(",");
}

// Integer conversions as divisors keep the barrier (0 / sitofp x with x = 0 is NaN)
function converted(n: number): string {
  const out: number[] = [];
  for (let w = 0; w < n; w++) {
    const a = Math.imul(w, 3);
    out.push(2 * (0 / a), 3 * (0 / (w >>> 0)), w / a);
  }
  return out.join(",");
}

const xs: number[] = [];
for (let i = 0; i < 12; i++) xs.push(i * 1.5 - 4);
console.log(consts(5));
console.log(zeros(3));
console.log(ranged(xs));
console.log(converted(3));
