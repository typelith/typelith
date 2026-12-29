import { arr, bytes as storageBytes, f64, i32, f32 } from "lith:internal:core";
import { mathRound, mathSign, mathSin, mathCos, mathTan, mathAsin, mathAcos, mathAtan, mathSinh, mathCosh, mathTanh, mathAsinh, mathAcosh, mathAtanh, mathExp, mathExpm1, mathLog, mathLog1p, mathLog2, mathLog10, mathCbrt, mathAtan2, mathPow, mathRandom } from "lith:internal:runtime";
// Transcendental functions use pure compiler primitives.

export const Math$PI = 3.141592653589793;
export const Math$E = 2.718281828459045;
export const Math$LN2 = 0.6931471805599453;
export const Math$LN10 = 2.302585092994046;
export const Math$LOG2E = 1.4426950408889634;
export const Math$LOG10E = 0.4342944819032518;
export const Math$SQRT2 = 1.4142135623730951;
export const Math$SQRT1_2 = 0.7071067811865476;

const NAN = 0 / 0;
const INF = 1 / 0;

// ---- bit helpers -------------------------------------------------------------------

function hiWord(x: number): number {
  return f64.hiBits(x) | 0; // signed
}
function isNaNNum(x: number): boolean {
  return x !== x;
}

// ---- simple functions --------------------------------------------------------------

export function Math$floor(x: number): number {
  return f64.floor(x);
}
export function Math$ceil(x: number): number {
  return f64.ceil(x);
}
export function Math$trunc(x: number): number {
  return f64.trunc(x);
}
export function Math$abs(x: number): number {
  return f64.abs(x);
}
export function Math$sqrt(x: number): number {
  return f64.sqrt(x);
}
export function Math$round(x: number): number {
return mathRound(x);
}
export function Math$sign(x: number): number {
return mathSign(x);
}

export function Math$min(...xs: number[]): number {
  const n = arr.len(xs);
  let r = INF;
  for (let i = 0; i < n; i++) {
    const v = arr.get(xs, i) as number;
    if (isNaNNum(v)) {
      r = NAN;
    } else if (!isNaNNum(r)) {
      if (v < r) {
        r = v;
      } else if (v === 0 && r === 0 && hiWord(v) < 0) {
        r = v; // -0 is smaller than +0
      }
    }
  }
  return r;
}

export function Math$max(...xs: number[]): number {
  const n = arr.len(xs);
  let r = -INF;
  for (let i = 0; i < n; i++) {
    const v = arr.get(xs, i) as number;
    if (isNaNNum(v)) {
      r = NAN;
    } else if (!isNaNNum(r)) {
      if (v > r) {
        r = v;
      } else if (v === 0 && r === 0 && hiWord(r) < 0) {
        r = v; // +0 is larger than -0
      }
    }
  }
  return r;
}

export function Math$hypot(...xs: number[]): number {
  // Port of V8's MathHypot builtin (normalised Kahan summation).
  const n = arr.len(xs);
  if (n === 0) return 0;
  const abs = storageBytes.alloc(n * 8);
  let oneNaN = false;
  let max = 0;
  for (let i = 0; i < n; i++) {
    const v = arr.get(xs, i) as number;
    if (isNaNNum(v)) {
      oneNaN = true;
      storageBytes.storeF64(abs, i * 8, 0);
    } else {
      const a = f64.abs(v);
      storageBytes.storeF64(abs, i * 8, a);
      if (a > max) max = a;
    }
  }
  if (max === INF) return INF;
  if (oneNaN) return NAN;
  if (max === 0) return 0;
  let sum = 0;
  let compensation = 0;
  for (let i = 0; i < n; i++) {
    const v = storageBytes.loadF64(abs, i * 8) / max;
    const summand = v * v - compensation;
    const preliminary = sum + summand;
    compensation = preliminary - sum - summand;
    sum = preliminary;
  }
  return f64.sqrt(sum) * max;
}

export function Math$imul(a: number, b: number): number {
  return i32.mul((a | 0) as i32, (b | 0) as i32);
}

export function Math$clz32(x: number): number {
  return i32.clz((x | 0) as i32);
}

export function Math$fround(x: number): number {
  return f32.toF64(f32.fromF64(x));
}

export function Math$sin(x: number): number {
return mathSin(x);
}

export function Math$cos(x: number): number {
return mathCos(x);
}

export function Math$tan(x: number): number {
return mathTan(x);
}

export function Math$asin(x: number): number {
return mathAsin(x);
}

export function Math$acos(x: number): number {
return mathAcos(x);
}

export function Math$atan(x: number): number {
return mathAtan(x);
}

export function Math$sinh(x: number): number {
return mathSinh(x);
}

export function Math$cosh(x: number): number {
return mathCosh(x);
}

export function Math$tanh(x: number): number {
return mathTanh(x);
}

export function Math$asinh(x: number): number {
return mathAsinh(x);
}

export function Math$acosh(x: number): number {
return mathAcosh(x);
}

export function Math$atanh(x: number): number {
return mathAtanh(x);
}

export function Math$exp(x: number): number {
return mathExp(x);
}

export function Math$expm1(x: number): number {
return mathExpm1(x);
}

export function Math$log(x: number): number {
return mathLog(x);
}

export function Math$log1p(x: number): number {
return mathLog1p(x);
}

export function Math$log2(x: number): number {
return mathLog2(x);
}

export function Math$log10(x: number): number {
return mathLog10(x);
}

export function Math$cbrt(x: number): number {
return mathCbrt(x);
}

export function Math$atan2(y: number, x: number): number {
return mathAtan2(y, x);
}

export function Math$pow(x: number, y: number): number {
return mathPow(x, y);
}

// ---- random ------------------------------------------------------------------------
export function Math$random(): number {
return mathRandom();
}

export {
  Math$abs as __lib_Math$abs,
  Math$acos as __lib_Math$acos,
  Math$acosh as __lib_Math$acosh,
  Math$asin as __lib_Math$asin,
  Math$asinh as __lib_Math$asinh,
  Math$atan as __lib_Math$atan,
  Math$atan2 as __lib_Math$atan2,
  Math$atanh as __lib_Math$atanh,
  Math$cbrt as __lib_Math$cbrt,
  Math$ceil as __lib_Math$ceil,
  Math$clz32 as __lib_Math$clz32,
  Math$cos as __lib_Math$cos,
  Math$cosh as __lib_Math$cosh,
  Math$E as __lib_Math$E,
  Math$exp as __lib_Math$exp,
  Math$expm1 as __lib_Math$expm1,
  Math$floor as __lib_Math$floor,
  Math$fround as __lib_Math$fround,
  Math$hypot as __lib_Math$hypot,
  Math$imul as __lib_Math$imul,
  Math$LN10 as __lib_Math$LN10,
  Math$LN2 as __lib_Math$LN2,
  Math$log as __lib_Math$log,
  Math$log10 as __lib_Math$log10,
  Math$LOG10E as __lib_Math$LOG10E,
  Math$log1p as __lib_Math$log1p,
  Math$log2 as __lib_Math$log2,
  Math$LOG2E as __lib_Math$LOG2E,
  Math$max as __lib_Math$max,
  Math$min as __lib_Math$min,
  Math$PI as __lib_Math$PI,
  Math$pow as __lib_Math$pow,
  Math$random as __lib_Math$random,
  Math$round as __lib_Math$round,
  Math$sign as __lib_Math$sign,
  Math$sin as __lib_Math$sin,
  Math$sinh as __lib_Math$sinh,
  Math$sqrt as __lib_Math$sqrt,
  Math$SQRT1_2 as __lib_Math$SQRT1_2,
  Math$SQRT2 as __lib_Math$SQRT2,
  Math$tan as __lib_Math$tan,
  Math$tanh as __lib_Math$tanh,
  Math$trunc as __lib_Math$trunc,
};
