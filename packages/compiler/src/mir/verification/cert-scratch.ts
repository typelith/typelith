// Buffers for the layout the certificate checker reads: one set per compilation (ProgramView), reused by its functions and grown when needed;
// not global, not shared between workers. The views in a CertBody (order / orderBlock / liveBlocks / params) are valid for one certifyFunc only.

import type { MirFunc } from "../ir/body.ts";
import { type SlotKind, SLOT_VAL, T_BR, T_RETURN, T_SWITCH, T_THROW } from "../ir/ops.ts";

export class CertScratch {
  private order = new Int32Array(256);
  private orderBlock = new Int32Array(256);
  private blocks = new Int32Array(64);
  private params = new Int32Array(16);
  private readonly counts = new Int32Array(2);
  private useInsts: Int32Array = new Int32Array(256);
  private useSlots: Int32Array = new Int32Array(256);
  private useValues: Int32Array = new Int32Array(256);
  private nUses = 0;

  /** Writes the layout of `fn` into the buffers and returns four views of the right length. */
  project(fn: MirFunc): {
    order: Int32Array; orderBlock: Int32Array; liveBlocks: Int32Array; params: Int32Array;
    useInsts: Int32Array; useSlots: Int32Array; useValues: Int32Array;
  } {
    const body = fn.body;
    if (this.order.length < body.instCount) {
      const n = Math.max(body.instCount, this.order.length * 2);
      this.order = new Int32Array(n);
      this.orderBlock = new Int32Array(n);
    }
    if (this.blocks.length < body.blockCount) this.blocks = new Int32Array(Math.max(body.blockCount, this.blocks.length * 2));
    const np = fn.params.length + (fn.env >= 0 ? 1 : 0);
    if (this.params.length < np) this.params = new Int32Array(Math.max(np, this.params.length * 2));
    body.projectLayout(this.order, this.orderBlock, this.blocks, this.counts);
    for (let k = 0; k < fn.params.length; k++) this.params[k] = fn.params[k]!;
    if (fn.env >= 0) this.params[fn.params.length] = fn.env;
    const n = this.counts[0]!;
    const liveBlocks = this.blocks.subarray(0, this.counts[1]!);
    this.projectUses(fn, liveBlocks);
    const u = this.nUses;
    return {
      order: this.order.subarray(0, n), orderBlock: this.orderBlock.subarray(0, n),
      liveBlocks, params: this.params.subarray(0, np),
      useInsts: this.useInsts.subarray(0, u), useSlots: this.useSlots.subarray(0, u), useValues: this.useValues.subarray(0, u),
    };
  }

  private use(i: number, slot: number, v: number): void {
    if (this.nUses === this.useInsts.length) {
      const grow = (a: Int32Array): Int32Array => { const r = new Int32Array(a.length * 2); r.set(a); return r; };
      this.useInsts = grow(this.useInsts); this.useSlots = grow(this.useSlots); this.useValues = grow(this.useValues);
    }
    this.useInsts[this.nUses] = i; this.useSlots[this.nUses] = slot; this.useValues[this.nUses++] = v;
  }

  /** Every value operand (forEachSlot order: the ordinal `OpInfo.stores` numbers), then terminator operands and edge arguments. */
  private projectUses(fn: MirFunc, liveBlocks: Int32Array): void {
    const body = fn.body;
    this.nUses = 0;
    // One visitor per projection, reused across instructions. Keep the
    // same physical slot walk and reset the value ordinal at every row.
    let i = -1, slot = 0;
    const visit = (kind: SlotKind, pos: number): void => {
      if (kind === SLOT_VAL) this.use(i, slot++, body.resolve(body.readSlot(i, pos)));
    };
    for (const b of liveBlocks) {
      for (i = body.firstInst(b); i >= 0; i = body.nextInst(i)) {
        slot = 0;
        body.forEachSlot(i, visit);
      }
      const term = body.termOp(b), tv = body.termVal(b);
      if (term === T_BR || term === T_SWITCH || term === T_THROW || (term === T_RETURN && tv >= 0)) this.use(-1, 0, body.resolve(tv));
      for (const e of body.edges(b)) for (const a of e.args) this.use(-1, 0, body.resolve(a));
    }
  }
}
