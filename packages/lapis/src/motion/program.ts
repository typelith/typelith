/** Opcodes (VmOp of crates/lapis/src/wire.rs; checked by packages/lapis/test/motion/values.test.mjs). */
export const VM = { magic: 0x4c560001, sub: 2, mul: 3, ge: 11, select: 17, clamp: 58, interp: 60, mixColor: 61, out: 62 } as const;
export class TooLarge extends RangeError {}
export class ProgramBuilder {
  readonly consts: number[] = [];
  private readonly scalars: number[] = [];
  readonly code: number[] = [];
  next: number;
  outs = 0;
  readonly inputs: number;
  constructor(inputs: number) {
    if (inputs > 16) throw new TooLarge('compositor function is too large: ' + inputs + ' parameters (max 16)');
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
    if (n > 256) throw new TooLarge('compositor function is too large: ' + n + ' instructions (max 256)');
    if (this.next > 128) throw new TooLarge('compositor function is too large: ' + this.next + ' registers (max 128)');
    if (this.consts.length > 128) throw new TooLarge('compositor function is too large: ' + this.consts.length + ' constants (max 128)');
    const ir: number[] = [VM.magic, this.inputs, this.outs, this.next, this.consts.length, n];
    for (const c of this.consts) ir.push(c);
    for (const w of this.code) ir.push(w);
    return ir;
  }
}
