/**
 * TS reference interpreter of the expression engine: line-by-line port of `crates/lapis/src/vm.rs`, reading the same ir arrays.
 *
 * - On load it validates as Rust does: length, opcodes and reserved bytes, define before use, SSA, constants and Interp tables, every output written exactly once.
 * - Semantics are JS number semantics (as vm.rs). Transcendental functions use the host's `Math` (V8 / JSC), not libm, so results may differ from the compositor by a few ulp;
 *   comparison with Rust is therefore relaxed only for transcendental functions. Comparison with the original `fn` uses the same `Math` on both sides and is bit-identical.
 * - Used by: the Web dev mode, running beside `fn` and warning on a difference (checkCompositorFns in values.ts);
 *   the macro unit tests (packages/lapis-compiler/test/lith-macro.test.mjs) and the frozen IR corpus (crates/lapis/tests/vm-vectors.json). Production calls only `fn`.
 */
import { mixColor } from './values.js';

const MAGIC = 0x4c560001;
const OUT = 62;

/** A validated program; invalid when error is non-empty (reasons as LoadError in vm.rs) */
export class IrProgram {
  nIn = 0; nOut = 0; nRegs = 0;
  consts: number[] = [];
  /** 5 entries per instruction: op dst a b c */
  code: number[] = [];
  error = '';
}

function arity(op: number): number {
  if (op === 5 || op === 14 || (op >= 18 && op <= 44) || op === 52 || op === 56) return 1;
  if (op === 17 || op === 58 || op === 59 || op === 61) return 3;
  if (op === OUT) return 1;
  if (op >= 1 && op <= 61) return 2;
  return 0;
}

function u32(x: number): number { return x >= 0 && x <= 4294967295 && Math.floor(x) === x ? x : -1; }

function checkTable(k: readonly number[], t: number): boolean {
  if (t + 1 >= k.length) return false;
  const n = k[t]!, flags = k[t + 1]!;
  if (!(n >= 2 && n <= 32 && Math.floor(n) === n) || !(flags >= 0 && flags <= 3 && Math.floor(flags) === flags)) return false;
  if (t + 2 + 2 * n > k.length) return false;
  for (let i = 0; i < 2 * n; i++) { const v = k[t + 2 + i]!; if (v !== v) return false; }
  for (let i = 1; i < n; i++) if (!(k[t + 1 + i]! < k[t + 2 + i]!)) return false;
  return true;
}

/** Decodes and validates one ir array (all rules of Program::parse_ir plus Program::load) */
export function loadIr(ir: readonly number[]): IrProgram {
  const p = new IrProgram();
  const bad = (why: string): IrProgram => { p.error = why; return p; };
  if (ir.length < 6 || ir[0] !== MAGIC) return bad('header');
  for (let i = 1; i < 6; i++) if (u32(ir[i]!) < 0) return bad('header');
  const nIn = ir[1]!, nOut = ir[2]!, nRegs = ir[3]!, nConst = ir[4]!, nCode = ir[5]!;
  if (nCode === 0 || nCode > 256 || nConst > 128 || nRegs > 128 || nIn === 0 || nIn > 16 || nOut === 0 || nOut > 8 || nRegs < nIn || ir.length !== 6 + nConst + 2 * nCode) return bad('size');
  p.nIn = nIn; p.nOut = nOut; p.nRegs = nRegs;
  for (let i = 0; i < nConst; i++) p.consts.push(ir[6 + i]!);
  const defined: boolean[] = [];
  for (let i = 0; i < 128; i++) defined.push(i < nIn);
  const outs: boolean[] = [false, false, false, false, false, false, false, false];
  for (let i = 0; i < nCode; i++) {
    const lo = u32(ir[6 + nConst + 2 * i]!), hi = u32(ir[7 + nConst + 2 * i]!);
    if (lo < 0 || hi < 0) return bad('header');
    const op = lo % 256, dst = Math.floor(lo / 256) % 256, a = Math.floor(lo / 65536) % 256, b = Math.floor(lo / 16777216) % 256, c = hi % 256;
    if (hi >= 256) return bad('opcode at ' + i);
    const n = arity(op);
    if (n === 0) return bad('opcode at ' + i);
    const operands = [a, b, c];
    for (let k = n; k < 3; k++) if (operands[k] !== 0) return bad('opcode at ' + i);
    for (let k = 0; k < n; k++) {
      const x = operands[k]!;
      if (op === 60 && k === 1) {
        if (x < 128 || !checkTable(p.consts, x - 128)) return bad('table at ' + i);
        continue;
      }
      if (x >= 128) { if (x - 128 >= nConst) return bad('constant at ' + i); }
      else if (x >= nRegs || !defined[x]) return bad('register at ' + i);
    }
    if (op === OUT) {
      if (dst >= nOut || outs[dst]) return bad('output at ' + i);
      outs[dst] = true;
    } else {
      if (dst < nIn || dst >= nRegs || defined[dst]) return bad('destination at ' + i);
      defined[dst] = true;
    }
    p.code.push(op, dst, a, b, c);
  }
  for (let k = 0; k < nOut; k++) if (!outs[k]) return bad('output ' + k);
  return p;
}

const truthy = (x: number): boolean => !(x === 0 || x !== x);

function interp(x: number, k: readonly number[], t: number): number {
  if (x !== x) return NaN;
  const n = k[t]!, flags = k[t + 1]!, xs = t + 2, ys = t + 2 + n;
  if (x <= k[xs]! && (flags & 1) !== 0) return k[ys]!;
  if (x >= k[xs + n - 1]! && (flags & 2) !== 0) return k[ys + n - 1]!;
  let i = 0;
  while (i + 2 < n && x >= k[xs + i + 1]!) i++;
  const u = (x - k[xs + i]!) / (k[xs + i + 1]! - k[xs + i]!);
  return k[ys + i]! + (k[ys + i + 1]! - k[ys + i]!) * u;
}

/** Runs a validated program: nOut outputs */
export function runIr(p: IrProgram, inputs: readonly number[]): number[] {
  const r: number[] = [];
  for (let i = 0; i < p.nRegs; i++) r.push(i < p.nIn ? inputs[i]! : 0);
  const out: number[] = [];
  for (let i = 0; i < p.nOut; i++) out.push(0);
  const k = p.consts, code = p.code;
  const v = (x: number): number => x < 128 ? r[x]! : k[x - 128]!;
  for (let pc = 0; pc < code.length; pc += 5) {
    const op = code[pc]!, dst = code[pc + 1]!, ai = code[pc + 2]!, bi = code[pc + 3]!, ci = code[pc + 4]!;
    const a = v(ai);
    let res = 0;
    switch (op) {
      case OUT: out[dst] = a; continue;
      case 1: res = a + v(bi); break;
      case 2: res = a - v(bi); break;
      case 3: res = a * v(bi); break;
      case 4: res = a / v(bi); break;
      case 5: res = -a; break;
      case 6: res = a % v(bi); break;
      case 7: res = Math.pow(a, v(bi)); break;
      case 8: res = a < v(bi) ? 1 : 0; break;
      case 9: res = a <= v(bi) ? 1 : 0; break;
      case 10: res = a > v(bi) ? 1 : 0; break;
      case 11: res = a >= v(bi) ? 1 : 0; break;
      case 12: res = a === v(bi) ? 1 : 0; break;
      case 13: res = a !== v(bi) ? 1 : 0; break;
      case 14: res = truthy(a) ? 0 : 1; break;
      case 15: res = truthy(a) ? v(bi) : a; break;
      case 16: res = truthy(a) ? a : v(bi); break;
      case 17: res = truthy(a) ? v(bi) : v(ci); break;
      case 18: res = Math.abs(a); break;
      case 19: res = Math.floor(a); break;
      case 20: res = Math.ceil(a); break;
      case 21: res = Math.round(a); break;
      case 22: res = Math.trunc(a); break;
      case 23: res = Math.sign(a); break;
      case 24: res = Math.fround(a); break;
      case 25: res = Math.sqrt(a); break;
      case 26: res = Math.cbrt(a); break;
      case 27: res = Math.exp(a); break;
      case 28: res = Math.expm1(a); break;
      case 29: res = Math.log(a); break;
      case 30: res = Math.log1p(a); break;
      case 31: res = Math.log2(a); break;
      case 32: res = Math.log10(a); break;
      case 33: res = Math.sin(a); break;
      case 34: res = Math.cos(a); break;
      case 35: res = Math.tan(a); break;
      case 36: res = Math.asin(a); break;
      case 37: res = Math.acos(a); break;
      case 38: res = Math.atan(a); break;
      case 39: res = Math.sinh(a); break;
      case 40: res = Math.cosh(a); break;
      case 41: res = Math.tanh(a); break;
      case 42: res = Math.asinh(a); break;
      case 43: res = Math.acosh(a); break;
      case 44: res = Math.atanh(a); break;
      case 45: res = Math.atan2(a, v(bi)); break;
      case 46: res = Math.hypot(a, v(bi)); break;
      case 47: res = Math.min(a, v(bi)); break;
      case 48: res = Math.max(a, v(bi)); break;
      case 49: res = a & v(bi); break;
      case 50: res = a | v(bi); break;
      case 51: res = a ^ v(bi); break;
      case 52: res = ~a; break;
      case 53: res = a << v(bi); break;
      case 54: res = a >> v(bi); break;
      case 55: res = a >>> v(bi); break;
      case 56: res = Math.clz32(a); break;
      case 57: res = Math.imul(a, v(bi)); break;
      case 58: res = Math.min(Math.max(a, v(bi)), v(ci)); break;
      case 59: res = a + (v(bi) - a) * v(ci); break;
      case 60: res = interp(a, k, bi - 128); break;
      case 61: res = mixColor(a, v(bi), v(ci)); break;
      default: res = NaN;
    }
    r[dst] = res;
  }
  return out;
}

/** Loads and runs (throws on an invalid program) */
export function evalIr(ir: readonly number[], inputs: readonly number[]): number[] {
  const p = loadIr(ir);
  if (p.error !== '') throw new Error('lapis: invalid expression-engine program (' + p.error + ')');
  return runIr(p, inputs);
}
