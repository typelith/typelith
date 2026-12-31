import { MAX_CODE, MAX_CONST, MAX_IN, MAX_REGS, OP, VM_MAGIC } from './ops.gen.js';
export const VM = { magic: VM_MAGIC, sub: OP.Sub, mul: OP.Mul, ge: OP.Ge, select: OP.Select, clamp: OP.Clamp, interp: OP.Interp, mixColor: OP.MixColor, out: OP.Out } as const;
export class TooLarge extends RangeError {}
export class ProgramBuilder {
  readonly consts: number[] = [];
  private readonly scalars: number[] = [];
  readonly code: number[] = [];
  next: number;
  outs = 0;
  readonly inputs: number;
  constructor(inputs: number) {
    if (inputs > MAX_IN) throw new TooLarge('compositor function is too large: ' + inputs + ' parameters (max ' + MAX_IN + ')');
    this.next = this.inputs = inputs;
  }
  k(v: number): number {
    for (const i of this.scalars) { const c = this.consts[i]!; if ((c === v && (v !== 0 || 1 / c === 1 / v)) || (c !== c && v !== v)) return 128 + i; }
    this.scalars.push(this.consts.length);
    this.consts.push(v);
    return 127 + this.consts.length;
  }
  table(xs: readonly number[], ys: readonly number[], flags: number): number {
    const at = 128 + this.consts.length;
    this.consts.push(xs.length); this.consts.push(flags);
    for (const x of xs) this.consts.push(x);
    for (const y of ys) this.consts.push(y);
    return at;
  }
  op(op: number, a: number, b: number = 0, c: number = 0): number {
    const dst = this.next++;
    this.code.push(op + dst * 256 + a * 65536 + b * 16777216, c);
    return dst;
  }
  out(k: number, a: number): void { this.code.push(VM.out + k * 256 + a * 65536, 0); this.outs = Math.max(this.outs, k + 1); }
  ir(): number[] {
    const n = this.code.length / 2;
    if (n > MAX_CODE) throw new TooLarge('compositor function is too large: ' + n + ' instructions (max ' + MAX_CODE + ')');
    if (this.next > MAX_REGS) throw new TooLarge('compositor function is too large: ' + this.next + ' registers (max ' + MAX_REGS + ')');
    if (this.consts.length > MAX_CONST) throw new TooLarge('compositor function is too large: ' + this.consts.length + ' constants (max ' + MAX_CONST + ')');
    const ir: number[] = [VM.magic, this.inputs, this.outs, this.next, this.consts.length, n];
    for (const c of this.consts) ir.push(c);
    for (const w of this.code) ir.push(w);
    return ir;
  }
}
