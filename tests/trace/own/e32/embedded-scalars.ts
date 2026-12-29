import {
  type i32, type u32, type f32, int, uint, single, iadd, isub, imul, idiv, uadd, usub, umul, udiv,
  fadd, fsub, fmul, fdiv, sqrt, abs, min, max, floor, ceil, trunc, round, sin, cos,
} from "lith:scalar";

function signed(a: i32, b: i32): void {
  console.log(iadd(a, b), isub(int(-2147483648), b), imul(a, a), idiv(int(-7), b));
}
function unsigned(a: u32, b: u32): void {
  if (!(a > b) || String(a) !== "4294967295" || String(usub(a, b)) !== "4294967293") throw new Error("lost unsigned bits");
  if (Math.imul(-1, 3) !== -3 || Math.clz32(single(8)) !== 28) throw new Error("word arithmetic");
  console.log(a, uadd(a, b), usub(uint(0), b), umul(a, a), udiv(a, b));
}
function float(x: f32, y: f32): void {
  console.log(fsub(fadd(x, y), x), fmul(y, y), fdiv(y, single(4)), sqrt(single(9)));
  const z = single(-1.5);
  console.log(round(z), round(single(1.5)), 1 / round(single(-0.5)), sin(single(0)), cos(single(0)));
  console.log(abs(z), min(z, y), max(z, y), floor(z), ceil(z), trunc(z));
}
signed(int(2147483647), int(2));
unsigned(uint(-1), uint(2));
float(single(16777216), single(1));
try { console.log(idiv(int(-2147483648), int(-1))); } catch (e) { console.log(e instanceof RangeError); }
try { console.log(udiv(uint(1), uint(0))); } catch (e) { console.log(e instanceof RangeError); }
