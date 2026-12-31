// The body of a function: four growable tables of integers (insts / values / blocks / extra) and a layout of doubly linked lists.
// A row number is an ID, and a deleted row stays as a hole. Block parameters and edges with arguments live in extra; a
// slice that grows is written anew and the old one becomes a hole. No mutable module state.

import {
  OP_ALLOC_STACK, OP_OBJ_NEW, STACK_SHAPE, ARR_F64_LITERAL, OP_ARR_NEW, SLOT_DEF, SLOT_DEF_OPT, SLOT_IMM, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, SLOT_EXTRA, SLOT_NONE, SLOT_VAL,
  T_BR, T_JUMP, T_NONE, T_SWITCH, VK_ALIAS, VK_INST,
  opInfo, opOfWord, subopOfWord, flagsOfWord, packWord0,
  type SlotKind,
} from "./ops.ts";
import type { TypeLookup } from "./type-class.ts";

import { IntVec } from "../../hir/types/int-tuples.ts";

const INST_W = 4;
const VALUE_W = 4;
const BLOCK_W = 6;

/** An edge: the target block and the arguments for its parameters. */
export interface Edge {
  readonly target: number;
  readonly args: readonly number[];
}

/** Shared by edges without arguments and blocks without parameters (read-only). */
const EMPTY: readonly number[] = [];

/** Where an operand is: -1 = slot a, -2 = slot b, ≥ 0 = index in extra. */
export const POS_A = -1;
export const POS_B = -2;

/** Lexical membership is shared by all sites, including future declarations.
 * Only the site's projection determines which values exist on this path. */
export interface DebugScope {
  readonly parent: DebugScope | undefined;
  readonly bindings: Set<number>;
}
export interface DebugOrigin {
  readonly name: string;
  /** Of the declaration, as the site of an instruction: it says which function, and which copy of it, the variable belongs to. */
  readonly site: number;
  readonly slot?: number;
  readonly reason: string;
  readonly home?: { index: number; rep: number; kind: string };
}
export interface DebugLocation {
  readonly operand: number;
  readonly guard: number; // boxed boolean after the visible prefix, or -1
}

/** A call that was replaced by a copy of its function (m3-inline.ts). */
export interface InlinedCall {
  readonly defKey: string;
  readonly module: MirModule;
  /** The site of the call in the body that holds the copy; it can be one of a copy itself. */
  readonly site: number;
}
/** Sites from here on are numbers of `MirBody.inlinedSites`; a source position is always below. */
const INLINED_SITE = 0x40000000;

export class MirBody {
  /** The places of copied instructions: a source position in the file of `call.module`, and the call that the copy stands for. */
  readonly inlinedSites: { readonly at: number; readonly call: InlinedCall }[] = [];

  addInlinedSite(at: number, call: InlinedCall): number {
    return INLINED_SITE + this.inlinedSites.push({ at, call }) - 1;
  }
  /** The entry of a copied instruction, undefined for a position in the function's own file. */
  inlinedSite(site: number): { readonly at: number; readonly call: InlinedCall } | undefined {
    return site < INLINED_SITE ? undefined : this.inlinedSites[site - INLINED_SITE]!;
  }
  /** `site` in the function's own file: for a copy the place of the call. */
  ownSite(site: number): number {
    for (let s = this.inlinedSite(site); s !== undefined; s = this.inlinedSite(site)) site = s.call.site;
    return site;
  }

  /** `site` in the file of `moduleKey`, the module of this function: for a copy its innermost place there. */
  siteIn(moduleKey: string, site: number): number {
    for (let s = this.inlinedSite(site); s !== undefined; s = this.inlinedSite(site)) {
      if (s.call.module.moduleKey === moduleKey) return s.at;
      site = s.call.site;
    }
    return site;
  }

  debugSSA: Map<number, readonly number[]> | undefined;
  debugOrigins: Map<number, DebugOrigin> | undefined;
  debugLocations: Map<number, Map<number, DebugLocation>> | undefined;
  debugCaught: Set<number> | undefined;
  debugCoroSlots: Map<number, number[]> | undefined;
  debugSuspends: Map<number, number> | undefined;
  debugScopes: Map<number, DebugScope> | undefined;

  bindDebug(v: number, id: number): void {
    if (!this.debugSSA) return;
    const ids = this.debugSSA.get(v) ?? [];
    if (!ids.includes(id)) this.debugSSA.set(v, [...ids, id]);
  }

  isStackObject(v: number): boolean {
    const r = this.resolve(v);
    if (this.valueKind(r) !== VK_INST) return false;
    const d = this.valueDef(r);
    return this.op(d) === OP_ALLOC_STACK || (this.op(d) === OP_OBJ_NEW && this.subop(d) === STACK_SHAPE);
  }

  readonly insts = new IntVec(64);
  readonly values = new IntVec(64);
  readonly blocks = new IntVec(24);
  readonly extra = new IntVec(64);
  // Layout
  private readonly instNext = new IntVec(16);
  private readonly instPrev = new IntVec(16);
  private readonly instBlockOf = new IntVec(16);
  private readonly blockFirst = new IntVec(8);
  private readonly blockLast = new IntVec(8);
  private readonly blockNextOf = new IntVec(8);
  private readonly blockPrevOf = new IntVec(8);
  /** Cold column: the site of each instruction (a source position of HIR or a number of `inlinedSites`, -1 = none). */
  readonly instSites = new IntVec(16);
  /** Cold column: the site of each block's terminator, such as a `throw` statement (-1 = none). */
  readonly termSites = new IntVec(8);
  private headBlock = -1;
  private tailBlock = -1;
  cfgEpoch = 0;
  /** Counts the edits of the tables and the layout: what was computed from the body holds while the number stays. */
  editEpoch = 0;

  /** Copies the body with all IDs (m3-instantiate clones generic MIR); the debug maps are copied one level deep. */
  clone(): MirBody {
    const out = new MirBody();
    const pairs: [IntVec, IntVec][] = [
      [out.insts, this.insts], [out.values, this.values], [out.blocks, this.blocks], [out.extra, this.extra],
      [out.instNext, this.instNext], [out.instPrev, this.instPrev], [out.instBlockOf, this.instBlockOf],
      [out.blockFirst, this.blockFirst], [out.blockLast, this.blockLast], [out.blockNextOf, this.blockNextOf],
      [out.blockPrevOf, this.blockPrevOf], [out.instSites, this.instSites], [out.termSites, this.termSites],
    ];
    for (const [dst, src] of pairs) for (let i = 0; i < src.length; i++) dst.push(src.get(i));
    for (const s of this.inlinedSites) out.inlinedSites.push(s);
    out.debugSSA = this.debugSSA && new Map(this.debugSSA);
    out.debugCaught = this.debugCaught && new Set(this.debugCaught);
    out.debugOrigins = this.debugOrigins && new Map(this.debugOrigins);
    out.debugLocations = this.debugLocations && new Map(this.debugLocations);
    out.debugCoroSlots = this.debugCoroSlots && new Map(this.debugCoroSlots);
    out.debugSuspends = this.debugSuspends && new Map(this.debugSuspends);
    out.debugScopes = this.debugScopes && new Map(this.debugScopes);
    out.headBlock = this.headBlock;
    out.tailBlock = this.tailBlock;
    return out;
  }

  /** One renaming per inline invocation, shared by its SSA and all polls. */
  importDebug(src: MirBody, vals: Map<number, number>, place: (at: number) => number): (poll: number) => number {
    const ids = new Map<number, number>();
    if (src.debugOrigins) {
      this.debugOrigins ??= new Map();
      for (const [id, origin] of src.debugOrigins) {
        const local = -1 - this.debugOrigins.size;
        ids.set(id, local);
        // A variable without a position of its own is at the start of its file: the call is in another function
        this.debugOrigins.set(local, { name: origin.name, site: place(Math.max(0, origin.site)), reason: "inline" });
      }
      if (src.debugSSA) for (const [v, bindings] of src.debugSSA) {
        const dest = vals.get(v);
        if (dest !== undefined) for (const id of bindings) {
          const local = ids.get(id);
          if (local !== undefined) this.bindDebug(dest, local);
        }
      }
    }
    return (poll) => {
      const copy = this.instCount;
      const bindings = new Set<number>();
      const locations = new Map<number, DebugLocation>();
      for (let s = src.debugScopes!.get(poll); s; s = s.parent) {
        for (const id of s.bindings) {
          const local = ids.get(id)!;
          bindings.add(local);
          const loc = src.debugLocations!.get(poll)!.get(id);
          if (loc) locations.set(local, loc);
        }
      }
      this.debugScopes!.set(copy, { parent: undefined, bindings });
      this.debugLocations!.set(copy, locations);
      if (src.debugCaught?.has(poll)) this.debugCaught!.add(copy);
      const slots = src.debugCoroSlots?.get(poll);
      if (slots) (this.debugCoroSlots ??= new Map()).set(copy, slots);
      return copy;
    };
  }

  get instCount(): number { return this.insts.length / INST_W; }
  get valueCount(): number { return this.values.length / VALUE_W; }
  get blockCount(): number { return this.blocks.length / BLOCK_W; }

  // ---- extra ----
  allocExtra(items: readonly number[]): number {
    const start = this.extra.length;
    for (const v of items) this.extra.push(v);
    if (items.length === 0) this.extra.push(0); // an empty slice takes a slot too, so that its start is valid
    return start;
  }

  // ---- values ----
  newValue(kind: number, type: number, def: number, aux = 0): number {
    const id = this.valueCount;
    this.editEpoch++;
    this.values.push(kind & 0xff);
    this.values.push(type);
    this.values.push(def);
    this.values.push(aux);
    return id;
  }
  valueKind(v: number): number { return this.values.get(v * VALUE_W) & 0xff; }
  valueRep(v: number): number { return (this.values.get(v * VALUE_W) >>> 8) & 0xff; }
  valueFlags(v: number): number { return this.values.get(v * VALUE_W) >>> 16; }
  setValueRep(v: number, rep: number): void {
    const w = this.values.get(v * VALUE_W);
    this.editEpoch++;
    this.values.set(v * VALUE_W, (w & ~0xff00) | ((rep & 0xff) << 8));
  }
  setValueKind(v: number, kind: number): void {
    const w = this.values.get(v * VALUE_W);
    this.editEpoch++;
    this.values.set(v * VALUE_W, (w & ~0xff) | (kind & 0xff));
  }
  valueType(v: number): number { return this.values.get(v * VALUE_W + 1); }
  setValueType(v: number, t: number): void { this.editEpoch++; this.values.set(v * VALUE_W + 1, t); }
  valueDef(v: number): number { return this.values.get(v * VALUE_W + 2); }
  setValueDef(v: number, d: number): void { this.editEpoch++; this.values.set(v * VALUE_W + 2, d); }
  valueAux(v: number): number { return this.values.get(v * VALUE_W + 3); }

  /**
   * The value before the conversions v went through: convert.widen, and with `checks` also convert.check. A step is
   * taken only when `cross(source, conversion)` holds — a conversion's source type is only as trustworthy as its proof (a Value-rep
   * source may be an unchecked read), so callers that act on the source's type pass their proof here. The one
   * "look through conversions" walk (m3-inline closureOf, m3-specialize-access narrowestOf, m3-gvn-fold).
   */
  stripWiden(v: number, cross: (source: number, conversion: number) => boolean, checks = false): number {
    let x = this.resolve(v);
    while (this.valueKind(x) === VK_INST) {
      const i = this.valueDef(x);
      const code = this.op(i);
      if (code !== OP_CONVERT_WIDEN && (!checks || code !== OP_CONVERT_CHECK)) break;
      const source = this.resolve(this.a(i));
      if (!cross(source, i)) break;
      x = source;
    }
    return x;
  }

  /** Follows a chain of VK_ALIAS (with path compression). */
  resolve(v: number): number {
    let cur = v;
    let guard = 0;
    while (cur >= 0 && this.valueKind(cur) === VK_ALIAS) {
      cur = this.valueDef(cur);
      if (++guard > this.valueCount) throw new Error(`alias cycle at v${v}`);
    }
    if (cur !== v && v >= 0 && this.valueKind(v) === VK_ALIAS) this.values.set(v * VALUE_W + 2, cur);
    return cur;
  }

  makeAlias(v: number, target: number): void {
    if (v === target) throw new Error(`self alias v${v}`);
    if (this.debugSSA) {
      const to = this.resolve(target);
      for (const id of this.debugSSA.get(v) ?? []) this.bindDebug(to, id);
      this.debugSSA.delete(v);
    }
    this.setValueKind(v, VK_ALIAS);
    this.setValueDef(v, target);
  }

  // ---- blocks ----
  private handlerEpoch = -1;
  private handlers: ReadonlySet<number> = new Set<number>();

  handlerBlocks(): ReadonlySet<number> {
    if (this.handlerEpoch !== this.cfgEpoch) {
      const targets = new Set<number>();
      for (const b of this.blockOrder()) {
        const u = this.unwindBlock(b);
        if (u >= 0) targets.add(u);
      }
      this.handlers = targets;
      this.handlerEpoch = this.cfgEpoch;
    }
    return this.handlers;
  }

  newBlockLike(template: number): number {
    return this.newBlockIn(this.unwindBlock(template));
  }

  /** Split one normal edge. Keep the original arguments on the jump out. */
  splitEdge(from: number, edgeIdx: number): number {
    const edges = this.edges(from);
    const edge = edges[edgeIdx];
    if (edge === undefined) throw new RangeError(`missing edge ${edgeIdx} from b${from}`);
    const mid = this.newBlockLike(from);
    edges[edgeIdx] = { target: mid, args: [] };
    this.setEdges(from, edges);
    this.setTerm(mid, T_JUMP, -1, this.encodeEdge(edge), -1);
    return mid;
  }

  newBlockIn(unwindBlock: number): number {
    const id = this.blockCount;
    for (let i = 0; i < BLOCK_W; i++) this.blocks.push(0);
    this.blocks.set(id * BLOCK_W + 1, -1);
    this.blocks.set(id * BLOCK_W + 2, unwindBlock);
    this.blocks.set(id * BLOCK_W + 3, -1);
    this.blocks.set(id * BLOCK_W + 4, -1);
    this.blocks.set(id * BLOCK_W + 5, -1);
    this.blockFirst.push(-1);
    this.blockLast.push(-1);
    this.blockNextOf.push(-1);
    this.blockPrevOf.push(this.tailBlock);
    this.termSites.push(-1);
    if (this.tailBlock >= 0) this.blockNextOf.set(this.tailBlock, id);
    else this.headBlock = id;
    this.tailBlock = id;
    this.cfgEpoch++;
    this.editEpoch++;
    return id;
  }

  /**
   * The layout for the certificate checker (certBody of mir-cert): writes every live instruction and its block, in layout order, into two
   * buffers of the caller (capacity ≥ instCount), the blocks into `blocks` (≥ blockCount), and both counts into `counts[0..1]`. Walks the
   * lists directly, without arrays in between.
   */
  projectLayout(order: Int32Array, orderBlock: Int32Array, blocks: Int32Array, counts: Int32Array): void {
    const instNext = this.instNext.buf;
    const blockFirst = this.blockFirst.buf;
    const blockNext = this.blockNextOf.buf;
    let n = 0;
    let nb = 0;
    for (let b = this.headBlock; b >= 0; b = blockNext[b]!) {
      blocks[nb++] = b;
      for (let i = blockFirst[b]!; i >= 0; i = instNext[i]!) {
        order[n] = i;
        orderBlock[n++] = b;
      }
    }
    counts[0] = n;
    counts[1] = nb;
  }

  termSite(b: number): number { return b >= 0 && b < this.termSites.length ? this.termSites.get(b) : -1; }
  setTermSite(b: number, site: number): void { if (b >= 0 && b < this.termSites.length) this.termSites.set(b, site); }

  /** The blocks in layout order (the entry block first). */
  blockOrder(): number[] {
    const out: number[] = [];
    for (let b = this.headBlock; b >= 0; b = this.blockNextOf.get(b)) out.push(b);
    return out;
  }

  /** Takes a block out of the layout (an unreachable one). */
  unlinkBlock(b: number): void {
    this.debugSuspends?.delete(b);
    const prev = this.blockPrevOf.get(b);
    const next = this.blockNextOf.get(b);
    if (prev >= 0) this.blockNextOf.set(prev, next); else this.headBlock = next;
    if (next >= 0) this.blockPrevOf.set(next, prev); else this.tailBlock = prev;
    this.blockNextOf.set(b, -1);
    this.blockPrevOf.set(b, -1);
    this.cfgEpoch++;
    this.editEpoch++;
  }

  /**
   * Puts the layout in the given order (`order` has exactly the blocks of the layout, the entry block first). The order has no meaning (M5
   * emits in reverse post-order), and the compiler never needs this: tests shuffle the layout with it, to show that nothing depends on it.
   */
  relayout(order: readonly number[]): void {
    const cur = this.blockOrder();
    if (order.length !== cur.length || new Set(order).size !== order.length || order.some((b) => !cur.includes(b))) {
      throw new Error("relayout: order is not a permutation of the layout");
    }
    order.forEach((b, k) => {
      this.blockPrevOf.set(b, k > 0 ? order[k - 1]! : -1);
      this.blockNextOf.set(b, k + 1 < order.length ? order[k + 1]! : -1);
    });
    this.headBlock = order[0] ?? -1;
    this.tailBlock = order[order.length - 1] ?? -1;
    this.cfgEpoch++;
    this.editEpoch++;
  }

  get entryBlock(): number { return this.headBlock; }

  termOp(b: number): number { return this.blocks.get(b * BLOCK_W) & 0xffff; }
  termVal(b: number): number { return this.blocks.get(b * BLOCK_W + 3); }
  setTermVal(b: number, v: number): void { this.blocks.set(b * BLOCK_W + 3, v); this.editEpoch++; }
  unwindBlock(b: number): number { return this.blocks.get(b * BLOCK_W + 2); }
  setUnwindBlock(b: number, u: number): void { this.blocks.set(b * BLOCK_W + 2, u); this.cfgEpoch++; this.editEpoch++; }

  setTerm(b: number, op: number, val: number, succA: number, succB: number): void {
    this.blocks.set(b * BLOCK_W, op & 0xffff);
    this.blocks.set(b * BLOCK_W + 3, val);
    this.blocks.set(b * BLOCK_W + 4, succA);
    this.blocks.set(b * BLOCK_W + 5, succB);
    this.cfgEpoch++;
    this.editEpoch++;
  }

  blockParams(b: number): readonly number[] {
    const start = this.blocks.get(b * BLOCK_W + 1);
    if (start < 0) return EMPTY;
    const n = this.extra.get(start);
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(this.extra.get(start + 1 + i));
    return out;
  }

  /** Project a block and all its normal incoming argument lists in lockstep. */
  projectBlockParams(b: number, keep: readonly number[], sources: readonly number[]): void {
    const params = this.blockParams(b);
    this.setBlockParams(b, keep.map(k => params[k]!));
    for (const from of new Set(sources)) {
      this.setEdges(from, this.edges(from).map(e => e.target === b ? { target: b, args: keep.map(k => e.args[k]!) } : e));
    }
  }

  setBlockParams(b: number, params: readonly number[]): void {
    this.editEpoch++;
    this.blocks.set(b * BLOCK_W + 1, params.length === 0 ? -1 : this.allocExtra([params.length, ...params]));
  }

  // ---- edges ----
  encodeEdge(e: Edge): number {
    if (e.args.length === 0) return e.target;
    return -1 - this.allocExtra([e.target, e.args.length, ...e.args]);
  }

  decodeEdge(enc: number): Edge {
    if (enc >= 0) return { target: enc, args: EMPTY };
    const start = -1 - enc;
    const target = this.extra.get(start);
    const n = this.extra.get(start + 1);
    const args: number[] = [];
    for (let i = 0; i < n; i++) args.push(this.extra.get(start + 2 + i));
    return { target, args };
  }

  /** All outgoing edges of a block (SWITCH: the default edge first, then the cases in order). */
  edges(b: number): Edge[] {
    const op = this.termOp(b);
    const a = this.blocks.get(b * BLOCK_W + 4);
    const c = this.blocks.get(b * BLOCK_W + 5);
    if (op === T_JUMP) return [this.decodeEdge(a)];
    if (op === T_BR) return [this.decodeEdge(a), this.decodeEdge(c)];
    if (op === T_SWITCH) {
      const n = this.extra.get(a);
      const out = [this.decodeEdge(this.extra.get(a + 1))];
      for (let i = 0; i < n; i++) out.push(this.decodeEdge(this.extra.get(a + 3 + i * 2)));
      return out;
    }
    return [];
  }

  /** The case values of a SWITCH (one for each of edges(b).slice(1)). */
  switchCases(b: number): number[] {
    const a = this.blocks.get(b * BLOCK_W + 4);
    const n = this.extra.get(a);
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(this.extra.get(a + 2 + i * 2));
    return out;
  }

  /** Replaces the outgoing edges of a terminator (their number stays: JUMP 1, BR 2, SWITCH 1 + n). */
  setEdges(b: number, edges: readonly Edge[]): void {
    const op = this.termOp(b);
    const val = this.termVal(b);
    if (op === T_JUMP) this.setTerm(b, op, val, this.encodeEdge(edges[0]!), -1);
    else if (op === T_BR) this.setTerm(b, op, val, this.encodeEdge(edges[0]!), this.encodeEdge(edges[1]!));
    else if (op === T_SWITCH) {
      const cases = this.switchCases(b);
      const items: number[] = [cases.length, this.encodeEdge(edges[0]!)];
      for (let i = 0; i < cases.length; i++) items.push(cases[i]!, this.encodeEdge(edges[i + 1]!));
      this.setTerm(b, op, val, this.allocExtra(items), -1);
    } else if (edges.length !== 0) throw new Error(`block b${b} has no edges to set`);
  }

  /** Moves the terminator of `from`, with its edges and arguments, to `to`; `from` then has none. */
  moveTerm(from: number, to: number): void {
    const resume = this.debugSuspends?.get(from);
    if (resume !== undefined) {
      this.debugSuspends!.delete(from);
      this.debugSuspends!.set(to, resume);
    }
    for (let k = 0; k < BLOCK_W; k++) {
      if (k === 1 || k === 2) continue; // parameters and handler stay
      this.blocks.set(to * BLOCK_W + k, this.blocks.get(from * BLOCK_W + k));
    }
    this.setTermSite(to, this.termSite(from));
    this.setTermSite(from, -1);
    this.setTerm(from, T_NONE, -1, -1, -1);
  }

  setSwitch(b: number, disc: number, defaultEdge: Edge, cases: readonly { readonly value: number; readonly edge: Edge }[]): void {
    const items: number[] = [cases.length, this.encodeEdge(defaultEdge)];
    for (const c of cases) items.push(c.value, this.encodeEdge(c.edge));
    this.setTerm(b, T_SWITCH, disc, this.allocExtra(items), -1);
  }

  /** The targets of the normal outgoing edges, in the order of edges(b), without decoding arguments. */
  edgeTargets(b: number): number[] {
    const op = this.termOp(b);
    const a = this.blocks.get(b * BLOCK_W + 4);
    if (op === T_JUMP) return [this.edgeTarget(a)];
    if (op === T_BR) return [this.edgeTarget(a), this.edgeTarget(this.blocks.get(b * BLOCK_W + 5))];
    if (op === T_SWITCH) {
      const n = this.extra.get(a);
      const out = [this.edgeTarget(this.extra.get(a + 1))];
      for (let i = 0; i < n; i++) out.push(this.edgeTarget(this.extra.get(a + 3 + i * 2)));
      return out;
    }
    return [];
  }

  private edgeTarget(enc: number): number {
    return enc >= 0 ? enc : this.extra.get(-1 - enc);
  }

  successors(b: number): number[] {
    const out = this.edgeTargets(b);
    const u = this.unwindBlock(b);
    if (u >= 0) out.push(u);
    return out;
  }

  // ---- insts ----
  word0(i: number): number { return this.insts.get(i * INST_W); }
  op(i: number): number { return opOfWord(this.word0(i)); }
  subop(i: number): number { return subopOfWord(this.word0(i)); }
  flags(i: number): number { return flagsOfWord(this.word0(i)); }
  setFlags(i: number, flags: number): void {
    this.editEpoch++;
    this.insts.set(i * INST_W, packWord0(this.op(i), this.subop(i), flags));
  }
  setOp(i: number, code: number, subop = this.subop(i)): void {
    this.editEpoch++;
    this.insts.set(i * INST_W, packWord0(code, subop, this.flags(i)));
  }
  result(i: number): number { return this.insts.get(i * INST_W + 1); }
  setResult(i: number, v: number): void { this.editEpoch++; this.insts.set(i * INST_W + 1, v); }
  a(i: number): number { return this.insts.get(i * INST_W + 2); }
  b(i: number): number { return this.insts.get(i * INST_W + 3); }
  setA(i: number, v: number): void { this.editEpoch++; this.insts.set(i * INST_W + 2, v); }
  setB(i: number, v: number): void { this.editEpoch++; this.insts.set(i * INST_W + 3, v); }
  instBlock(i: number): number { return this.instBlockOf.get(i); }
  nextInst(i: number): number { return this.instNext.get(i); }
  prevInst(i: number): number { return this.instPrev.get(i); }
  firstInst(b: number): number { return this.blockFirst.get(b); }
  lastInst(b: number): number { return this.blockLast.get(b); }

  private newInstRow(word0: number, result: number, a: number, b: number, site: number): number {
    const id = this.instCount;
    this.editEpoch++;
    this.insts.push(word0);
    this.insts.push(result);
    this.insts.push(a);
    this.insts.push(b);
    this.instNext.push(-1);
    this.instPrev.push(-1);
    this.instBlockOf.push(-1);
    this.instSites.push(site);
    if (result >= 0) {
      this.setValueDef(result, id);
    }
    return id;
  }

  appendInst(block: number, word0: number, result: number, a: number, b: number, site = -1): number {
    const id = this.newInstRow(word0, result, a, b, site);
    const last = this.blockLast.get(block);
    this.instBlockOf.set(id, block);
    this.instPrev.set(id, last);
    if (last >= 0) this.instNext.set(last, id); else this.blockFirst.set(block, id);
    this.blockLast.set(block, id);
    return id;
  }

  /** Inserts before `before`, or at the end of the block when it is -1. */
  insertInstBefore(block: number, before: number, word0: number, result: number, a: number, b: number, site = -1): number {
    if (before < 0) return this.appendInst(block, word0, result, a, b, site);
    const id = this.newInstRow(word0, result, a, b, site);
    const prev = this.instPrev.get(before);
    this.instBlockOf.set(id, block);
    this.instPrev.set(id, prev);
    this.instNext.set(id, before);
    this.instPrev.set(before, id);
    if (prev >= 0) this.instNext.set(prev, id); else this.blockFirst.set(block, id);
    return id;
  }

  /** The block of an instruction. */
  blockOf(i: number): number {
    return this.instBlockOf.get(i);
  }

  insertInstAfter(after: number, word0: number, result: number, a: number, b: number, site = -1): number {
    const block = this.instBlockOf.get(after);
    return this.insertInstBefore(block, this.instNext.get(after), word0, result, a, b, site);
  }

  /** Makes a result value and appends the instruction; returns the ValueId (-1 for an opcode without a result). */
  emitValue(block: number, word0: number, type: number, a: number, b: number, site = -1): number {
    const info = opInfo(opOfWord(word0));
    const result = info.result ? this.newValue(VK_INST, type, -1) : -1;
    this.appendInst(block, word0, result, a, b, site);
    return result;
  }

  /**
   * Splits a block after instruction `i` (the only helper that does): what follows, and the terminator, move to a new block, which is
   * returned. The block of `i` is left without a terminator, for the caller to add. The new block is last in the layout, whose order has no
   * meaning. Sources of the successors' parameters and the handler stay valid. Moved instructions get new numbers, their results stay the same values.
   */
  splitAfter(i: number): number {
    const block = this.instBlock(i);
    const tail = this.newBlockLike(block);
    this.moveTerm(block, tail);
    while (this.nextInst(i) >= 0) this.moveInstToEnd(this.nextInst(i), tail);
    return tail;
  }

  /** Moves an instruction to the end of `block`: its result stays the same value, its number changes and is returned. */
  moveInstToEnd(i: number, block: number): number {
    const w0 = this.word0(i);
    const r = this.result(i);
    const a = this.a(i);
    const b = this.b(i);
    const site = this.instSites.get(i);
    this.removeInst(i);
    return this.appendInst(block, w0, r, a, b, site);
  }

  removeInst(i: number): void {
    const block = this.instBlockOf.get(i);
    if (block < 0) return;
    this.editEpoch++;
    const prev = this.instPrev.get(i);
    const next = this.instNext.get(i);
    if (prev >= 0) this.instNext.set(prev, next); else this.blockFirst.set(block, next);
    if (next >= 0) this.instPrev.set(next, prev); else this.blockLast.set(block, prev);
    this.instBlockOf.set(i, -1);
    this.instNext.set(i, -1);
    this.instPrev.set(i, -1);
  }

  instsOf(block: number): number[] {
    const out: number[] = [];
    for (let i = this.blockFirst.get(block); i >= 0; i = this.instNext.get(i)) out.push(i);
    return out;
  }

  /** The empty value list preserves the allocation and ownership contract for unboxed data. */
  literalLength(i: number): number {
    return this.op(i) === OP_ARR_NEW && this.subop(i) === ARR_F64_LITERAL ? this.extra.get(this.b(i) + 2) : 0;
  }

  literalBits(i: number, index: number): { lo: number; hi: number } {
    const p = this.b(i) + 3 + index * 2;
    return { lo: this.extra.get(p), hi: this.extra.get(p + 1) };
  }

  extraLength(i: number): number {
    const info = opInfo(this.op(i));
    const fixed = info.xfix.length;
    const length = this.literalLength(i);
    return length > 0 ? 3 + length * 2 : fixed + (info.xlist ? 1 + this.extra.get(this.b(i) + fixed) : 0);
  }

  /** Visits every operand slot of an instruction except the result, in the order a, b, extra. */
  forEachSlot(i: number, fn: (kind: SlotKind, pos: number) => void): void {
    const info = opInfo(this.op(i));
    if (info.a !== SLOT_NONE) fn(info.a, POS_A);
    if (info.b === SLOT_EXTRA) {
      const start = this.b(i);
      let p = start;
      for (const k of info.xfix) fn(k, p++);
      if (info.xlist) {
        const n = this.extra.get(p++);
        for (let k = 0; k < n; k++) fn(SLOT_VAL, p++);
        if (this.literalLength(i) > 0) {
          const end = start + this.extraLength(i);
          while (p < end) fn(SLOT_IMM, p++);
        }
      }
    } else if (info.b !== SLOT_NONE) fn(info.b, POS_B);
  }

  /** The DefKey operands of an instruction (side-table references; an absent optional one is skipped). */
  forEachDef(i: number, fn: (ref: number, pos: number) => void): void {
    this.forEachSlot(i, (kind, pos) => {
      if (kind !== SLOT_DEF && kind !== SLOT_DEF_OPT) return;
      const ref = this.readSlot(i, pos);
      if (ref >= 0) fn(ref, pos);
    });
  }

  readSlot(i: number, pos: number): number {
    if (pos === POS_A) return this.a(i);
    if (pos === POS_B) return this.b(i);
    return this.extra.get(pos);
  }

  writeSlot(i: number, pos: number, v: number): void {
    if (pos === POS_A) this.setA(i, v);
    else if (pos === POS_B) this.setB(i, v);
    else {
      this.extra.set(pos, v);
      this.editEpoch++;
    }
  }

  /** The value operands of an instruction, with aliases resolved. */
  valueOperands(i: number): number[] {
    const out: number[] = [];
    this.forEachSlot(i, (kind, pos) => {
      if (kind === SLOT_VAL) out.push(this.resolve(this.readSlot(i, pos)));
    });
    return out;
  }

  /** The list of values at the end of extra (xlist opcodes). */
  listOperands(i: number): number[] {
    const info = opInfo(this.op(i));
    if (info.b !== SLOT_EXTRA || !info.xlist) return [];
    const p = this.b(i) + info.xfix.length;
    const n = this.extra.get(p);
    const out: number[] = [];
    for (let k = 0; k < n; k++) out.push(this.resolve(this.extra.get(p + 1 + k)));
    return out;
  }

  /** Item k of the fixed part of extra. */
  fixOperand(i: number, k: number): number { return this.extra.get(this.b(i) + k); }

  /** Replaces aliases in all operands, block arguments and terminators (before sealing). */
  flattenAliases(): void {
    for (const b of this.blockOrder()) {
      for (const i of this.instsOf(b)) {
        this.forEachSlot(i, (kind, pos) => {
          if (kind === SLOT_VAL) {
            const v = this.readSlot(i, pos);
            const r = this.resolve(v);
            if (r !== v) this.writeSlot(i, pos, r);
          }
        });
      }
      const tv = this.termVal(b);
      if (tv >= 0) this.setTermVal(b, this.resolve(tv));
      const edges = this.edges(b);
      if (edges.some((e) => e.args.some((a) => this.resolve(a) !== a))) {
        this.setEdges(b, edges.map((e) => ({ target: e.target, args: e.args.map((a) => this.resolve(a)) })));
      }
    }
  }
}

// ---- Functions and modules ----

export const FK_NORMAL = 1 as const;
export const FK_INIT = 2 as const;
export const FK_METHOD = 3 as const;
export const FK_CTOR = 4 as const;
export type FuncKind = typeof FK_NORMAL | typeof FK_INIT | typeof FK_METHOD | typeof FK_CTOR;

export interface MirFunc {
  readonly overload?: boolean;
  /** Index of the function's DefKey in the defs table of the module. */
  readonly defIdx: number;
  readonly kind: FuncKind;
  /** The VK_PARAM values; self is the first when the function has one. */
  readonly params: readonly number[];
  readonly hasSelf: boolean;
  /**
   * The body uses `this` or `super` (HIR has an HK_THIS). Only meaningful with hasSelf: the closure adapter of a method value checks this_val
   * only then, and passes null as self to a method that does not use `this` (that parameter is not nonnull).
   */
  readonly usesThis?: boolean;
  /** The environment of a closure with captures (a VK_PARAM that is not in params; parameter 2, `ptr %env`, of the direct entry); -1 for none. */
  readonly env: number;
  /** Types of the slots in the frame (local.get / local.set use the index). */
  readonly localSlots: readonly number[];
  /** The declared function type (numbered like the types of values; 0 for `<module_init>`). */
  readonly declType: number;
  /** The declared return type (numbered like the types of values). */
  readonly retType: number;
  readonly body: MirBody;
  /**
   * The step function of a coroutine (`f$step`, cut out by m1-corosplit). The front end does not declare it. Its
   * signature is always `(co: unknown, mode: number, value: unknown) => void` (direct entry `(Value, f64, Value) -> void`, which calleeSig
   * recognizes by this flag), and its environment is the coroutine frame.
   */
  readonly coroStep?: boolean;
  /** Of a coroutine step: the states that `stack` names, each with the source position of its `await`. */
  readonly awaits?: readonly { readonly state: number; readonly site: number }[];
  /** A `void` function proven to return nothing (m2-void-returns.ts): its direct entry has no result. Release only. */
  readonly returnsNothing?: boolean;
}

/** The MIR of one module, generic (types are LocalTypeId; the instances after m3 are MirInstance). */
export class MirModule {
  readonly moduleKey: string;
  /** Source line starts (UTF-8 offsets) of the module's file: turns an `instSites` position into line:column (m5-debug.ts). */
  lineStarts: Uint32Array | undefined;
  /** MSEC_TYPES: the type table of the module's HIR, which the LocalTypeIds of values refer to. */
  readonly localTypes: TypeLookup;
  readonly strings: string[] = [];
  readonly defs: string[] = [];
  readonly funcs: MirFunc[] = [];
  /**
   * Globals (DefKey, not canonicalized) whose writes in this module set the "initialized" flag of the temporal dead zone: those this module
   * reads with the check (m1-scan.ts), and those it exports, since another module may check them. Depends on this module only.
   */
  readonly tdzGlobals = new Set<string>();
  /**
   * Shapes of object literals (shapeIdx of obj.new is the index): each is a list of property names (StrId, in slot order, without duplicates),
   * interned by content. A shape has only the keys written in the literal; keys added later go to the object's ext table (runtime object/ext.rs).
   */
  readonly shapes: { readonly names: readonly number[] }[] = [];
  private readonly shapeIndex = new Map<string, number>();
  private readonly stringIndex = new Map<string, number>();
  private readonly defIndex = new Map<string, number>();

  constructor(moduleKey: string, localTypes: TypeLookup) {
    this.moduleKey = moduleKey;
    this.lineStarts = undefined;
    this.localTypes = localTypes;
  }

  internString(s: string): number {
    const hit = this.stringIndex.get(s);
    if (hit !== undefined) return hit;
    const id = this.strings.length;
    this.strings.push(s);
    this.stringIndex.set(s, id);
    return id;
  }

  /** Interns a shape (StrIds of the property names) and returns its shapeIdx. */
  internShape(names: readonly number[]): number {
    const key = names.join(",");
    const hit = this.shapeIndex.get(key);
    if (hit !== undefined) return hit;
    const id = this.shapes.length;
    this.shapes.push({ names: [...names] });
    this.shapeIndex.set(key, id);
    return id;
  }

  /** The property names of a shape. */
  shapeNames(shapeIdx: number): string[] {
    return this.shape(shapeIdx).names.map((s) => this.string(s));
  }

  private shape(shapeIdx: number): { readonly names: readonly number[] } {
    const sh = this.shapes[shapeIdx];
    if (sh === undefined) throw new RangeError(`MIR shape #${shapeIdx} out of range`);
    return sh;
  }

  internDef(defKey: string): number {
    const hit = this.defIndex.get(defKey);
    if (hit !== undefined) return hit;
    const id = this.defs.length;
    this.defs.push(defKey);
    this.defIndex.set(defKey, id);
    return id;
  }

  string(i: number): string {
    const s = this.strings[i];
    if (s === undefined) throw new RangeError(`MIR string #${i} out of range`);
    return s;
  }

  def(i: number): string {
    const d = this.defs[i];
    if (d === undefined) throw new RangeError(`MIR def #${i} out of range`);
    return d;
  }
}
