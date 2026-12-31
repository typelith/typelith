// Reference arithmetic for lith:scalar. Keep intermediate products exact modulo 2^32.
export const int = x => x | 0;
export const uint = x => x >>> 0;
export const single = Math.fround;
export const long = x => BigInt.asIntN(64, x);
export const ulong = x => BigInt.asUintN(64, x);
export const iadd = (x, y) => int(x + y);
export const isub = (x, y) => int(x - y);
export const imul = Math.imul;
export function idiv(x, y) {
  if (!y) throw new RangeError("integer divide by zero");
  if (x === -2147483648 && y === -1) throw new RangeError("integer overflow");
  return int(x / y);
}
export const uadd = (x, y) => uint(x + y);
export const usub = (x, y) => uint(x - y);
export const umul = (x, y) => uint(imul(x, y));
export function udiv(x, y) {
  if (!y) throw new RangeError("integer divide by zero");
  return uint(x / y);
}
export const fadd = (x, y) => single(x + y);
export const fsub = (x, y) => single(x - y);
export const fmul = (x, y) => single(x * y);
export const fdiv = (x, y) => single(x / y);
export const sqrt = x => single(Math.sqrt(x));
export const { abs, min, max, floor, ceil, trunc } = Math;
export const round = x => single(Math.round(x));
export const sin = x => single(Math.sin(x));
export const cos = x => single(Math.cos(x));
