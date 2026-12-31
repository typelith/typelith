// Instruction set of the expression engine: the macro takes opcodes and limits from here (tools/wire/constants.ts).
import { OP } from "./ops.gen.js";
export { MAX_CODE, MAX_CONST, MAX_IN, MAX_OUT, MAX_REGS, VM_MAGIC } from "./ops.gen.js";
export { OP };
/** Maximum segments of an Interp table (check_table in vm.rs: 2..=32) */
export const MAX_STOPS = 32;


/**
 * Transcendental functions (results depend on the libm: V8's Math and Rust's libm may differ by a few ulp). The macro does not fold them (natively libm computes all of them);
 * JS and Rust comparison is relaxed only for programs that use them.
 */
export const TRANSCENDENTAL: ReadonlySet<number> = new Set<number>([
  OP.Pow, OP.Cbrt, OP.Exp, OP.Expm1, OP.Log, OP.Log1p, OP.Log2, OP.Log10, OP.Sin, OP.Cos, OP.Tan, OP.Asin, OP.Acos, OP.Atan,
  OP.Sinh, OP.Cosh, OP.Tanh, OP.Asinh, OP.Acosh, OP.Atanh, OP.Atan2, OP.Hypot,
]);

/** Unary Math functions to opcodes */
export const MATH_UNARY: ReadonlyMap<string, number> = new Map<string, number>([
  ["abs", OP.Abs], ["floor", OP.Floor], ["ceil", OP.Ceil], ["round", OP.Round], ["trunc", OP.Trunc], ["sign", OP.Sign], ["fround", OP.Fround], ["sqrt", OP.Sqrt], ["cbrt", OP.Cbrt],
  ["exp", OP.Exp], ["expm1", OP.Expm1], ["log", OP.Log], ["log1p", OP.Log1p], ["log2", OP.Log2], ["log10", OP.Log10],
  ["sin", OP.Sin], ["cos", OP.Cos], ["tan", OP.Tan], ["asin", OP.Asin], ["acos", OP.Acos], ["atan", OP.Atan],
  ["sinh", OP.Sinh], ["cosh", OP.Cosh], ["tanh", OP.Tanh], ["asinh", OP.Asinh], ["acosh", OP.Acosh], ["atanh", OP.Atanh], ["clz32", OP.Clz32],
]);
/** Binary Math functions (exactly two arguments). `Math.pow` as `**` */
export const MATH_BINARY: ReadonlyMap<string, number> = new Map<string, number>([["atan2", OP.Atan2], ["hypot", OP.Hypot], ["imul", OP.Imul], ["pow", OP.Pow]]);
/** Math constants */
export const MATH_CONST: ReadonlyMap<string, number> = new Map<string, number>([
  ["PI", Math.PI], ["E", Math.E], ["LN2", Math.LN2], ["LN10", Math.LN10], ["LOG2E", Math.LOG2E], ["LOG10E", Math.LOG10E], ["SQRT1_2", Math.SQRT1_2], ["SQRT2", Math.SQRT2],
]);
/** Impure Math functions: reports "must be pure" */
export const MATH_IMPURE: ReadonlySet<string> = new Set<string>(["random"]);

/**
 * Operations foldable at compile time (IEEE exact, independent of libm: bit-identical on every engine). Returns undefined for no folding.
 * Booleans are 0 / 1 (values in the macro are all numbers).
 */
export function fold(op: number, a: number, b: number, c: number): number | undefined {
  const t = (x: number): boolean => !(x === 0 || x !== x);
  switch (op) {
    case OP.Add: return a + b;
    case OP.Sub: return a - b;
    case OP.Mul: return a * b;
    case OP.Div: return a / b;
    case OP.Neg: return -a;
    case OP.Mod: return a % b;
    case OP.Lt: return a < b ? 1 : 0;
    case OP.Le: return a <= b ? 1 : 0;
    case OP.Gt: return a > b ? 1 : 0;
    case OP.Ge: return a >= b ? 1 : 0;
    case OP.Eq: return a === b ? 1 : 0;
    case OP.Ne: return a !== b ? 1 : 0;
    case OP.Not: return t(a) ? 0 : 1;
    case OP.And: return t(a) ? b : a;
    case OP.Or: return t(a) ? a : b;
    case OP.Select: return t(a) ? b : c;
    case OP.Abs: return Math.abs(a);
    case OP.Floor: return Math.floor(a);
    case OP.Ceil: return Math.ceil(a);
    case OP.Round: return Math.round(a);
    case OP.Trunc: return Math.trunc(a);
    case OP.Sign: return Math.sign(a);
    case OP.Fround: return Math.fround(a);
    case OP.Sqrt: return Math.sqrt(a);
    case OP.Min: return Math.min(a, b);
    case OP.Max: return Math.max(a, b);
    case OP.Band: return a & b;
    case OP.Bor: return a | b;
    case OP.Bxor: return a ^ b;
    case OP.Bnot: return ~a;
    case OP.Shl: return a << b;
    case OP.Shr: return a >> b;
    case OP.Ushr: return a >>> b;
    case OP.Clz32: return Math.clz32(a);
    case OP.Imul: return Math.imul(a, b);
    case OP.Clamp: return Math.min(Math.max(a, b), c);
    case OP.Mix: return a + (b - a) * c;
    default: return undefined;
  }
}

/** Number of operands (Out counted separately), as arity in vm.rs */
export function arity(op: number): number {
  if (op === OP.Neg || op === OP.Not || (op >= OP.Abs && op <= OP.Atanh) || op === OP.Bnot || op === OP.Clz32) return 1;
  if (op === OP.Select || op === OP.Clamp || op === OP.Mix || op === OP.MixColor) return 3;
  if (op === OP.Out) return 1;
  if (op >= OP.Add && op <= OP.MixColor) return 2;
  return 0;
}
