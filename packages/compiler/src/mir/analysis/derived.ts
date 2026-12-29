// Facts derived from the control flow graph: predecessors, reverse post-order, dominators (Cooper, Harvey and Kennedy),
// removal of unreachable blocks. The last CfgInfo / SplitCfg is cached by MirBody.cfgEpoch.
// Exception edges (unwindBlock) count as successors: the verifier treats them as leaving from the entry of the source block.

import type { MirBody } from "../ir/body.ts";
import { SLOT_VAL } from "../ir/ops.ts";

export interface CfgInfo {
  /** Reverse post-order of the blocks the entry reaches. */
  readonly rpo: readonly number[];
  readonly preds: ReadonlyMap<number, readonly number[]>;
  /** Immediate dominators; the entry block has itself. */
  readonly idom: DenseIdomMap;
}

/** Block to immediate dominator over an `Int32Array` (-1: unreachable). */
class DenseIdomMap {
  readonly arr: Int32Array;

  constructor(arr: Int32Array) {
    this.arr = arr;
  }

  get(key: number): number | undefined {
    const v = this.arr[key] ?? -1;
    return v >= 0 ? v : undefined;
  }

  has(key: number): boolean {
    return this.get(key) !== undefined;
  }
}

const cfgCache = new WeakMap<MirBody, { readonly epoch: number; readonly cfg: CfgInfo }>(); // detour-ok: pure derived CFG cache invalidated by body.cfgEpoch
const splitCfgCache = new WeakMap<MirBody, { readonly epoch: number; readonly cfg: CfgInfo }>(); // detour-ok: pure derived split-CFG cache invalidated by body.cfgEpoch

export function computeCfg(body: MirBody): CfgInfo {
  const hit = cfgCache.get(body);
  if (hit !== undefined && hit.epoch === body.cfgEpoch) return hit.cfg;
  const cfg = computeGraph(body.entryBlock, body.blockCount, (b) => body.successors(b));
  cfgCache.set(body, { epoch: body.cfgEpoch, cfg });
  return cfg;
}

/**
 * The graph of the verifier, with each block b split into an entry node 2b and a body node 2b+1. Normal edges leave from
 * 2b+1, exception edges from 2b. Block parameters are defined in 2b, results and uses are in 2b+1. So a value defined in a try block does not
 * dominate the handler.
 */
export function computeSplitCfg(body: MirBody): CfgInfo {
  const hit = splitCfgCache.get(body);
  if (hit !== undefined && hit.epoch === body.cfgEpoch) return hit.cfg;
  const entry = body.entryBlock;
  const cfg = computeGraph(entry >= 0 ? entry * 2 : -1, body.blockCount * 2, (n) => {
    const b = n >> 1;
    if ((n & 1) === 0) {
      const u = body.unwindBlock(b);
      return u >= 0 ? [n + 1, u * 2] : [n + 1];
    }
    const out = body.edgeTargets(b);
    for (let k = 0; k < out.length; k++) out[k] = out[k]! * 2;
    return out;
  });
  splitCfgCache.set(body, { epoch: body.cfgEpoch, cfg });
  return cfg;
}

function computeGraph(entry: number, nodeCap: number, successors: (n: number) => number[]): CfgInfo {
  const order: number[] = []; // detour-ok: local postorder accumulator for RPO
  const seen = new Uint8Array(nodeCap);
  const succs = new Array<number[] | undefined>(nodeCap);
  // Iterative depth-first search for the post-order (successors is called once per node)
  const stack: { b: number; succ: number[]; i: number }[] = [];
  if (entry >= 0 && entry < nodeCap) {
    seen[entry] = 1;
    const succ = successors(entry);
    succs[entry] = succ;
    stack.push({ b: entry, succ, i: 0 });
  }
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    if (top.i < top.succ.length) {
      const s = top.succ[top.i++]!;
      if (seen[s] === 0) {
        seen[s] = 1;
        const succ = successors(s);
        succs[s] = succ;
        stack.push({ b: s, succ, i: 0 });
      }
    } else {
      order.push(top.b);
      stack.pop();
    }
  }
  const rpo = order.reverse();
  const n = rpo.length;
  const index = new Int32Array(nodeCap);
  const predLists: number[][] = [];
  const preds = new Map<number, number[]>(); // detour-ok: CfgInfo.preds exposed to CFG consumers
  for (let i = 0; i < n; i++) {
    const b = rpo[i]!;
    index[b] = i;
    const list: number[] = []; // detour-ok: predecessor list per reachable block
    predLists.push(list);
    preds.set(b, list);
  }
  for (let i = 0; i < n; i++) {
    const b = rpo[i]!;
    const succ = succs[b]!;
    // one entry per (s, b) even for repeated edges b → s: b's entries are pushed together, so a repeat is the last one
    for (let k = 0; k < succ.length; k++) {
      const s = succ[k]!;
      const list = predLists[index[s]!]!;
      if (list.length === 0 || list[list.length - 1] !== b) list.push(b);
    }
  }
  const idomArr = new Int32Array(nodeCap).fill(-1);
  if (entry >= 0 && entry < nodeCap) idomArr[entry] = entry;
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 1; i < n; i++) {
      const b = rpo[i]!;
      const ps = predLists[i]!;
      let next = -1;
      for (let k = 0; k < ps.length; k++) {
        const p = ps[k]!;
        if (idomArr[p]! < 0) continue;
        if (next < 0) next = p;
        else {
          let x = p;
          let y = next;
          while (x !== y) {
            while (index[x]! > index[y]!) x = idomArr[x]!;
            while (index[y]! > index[x]!) y = idomArr[y]!;
          }
          next = x;
        }
      }
      if (next >= 0 && idomArr[b] !== next) {
        idomArr[b] = next;
        changed = true;
      }
    }
  }
  return { rpo, preds, idom: new DenseIdomMap(idomArr) };
}

/** Block `a` dominates block `b`. */
export function dominates(cfg: CfgInfo, a: number, b: number): boolean {
  const dense = cfg.idom.arr;
  let cur = b;
  for (;;) {
    if (cur === a) return true;
    const up = cur >= 0 && cur < dense.length ? dense[cur]! : -1;
    if (up < 0 || up === cur) return false;
    cur = up;
  }
}

/** Takes unreachable blocks out of the layout (only a search, no dominators). Returns how many. */
export function pruneUnreachable(body: MirBody): number {
  const cap = body.blockCount;
  if (cap === 0) return 0;
  let unlinked = 0;
  const hit = cfgCache.get(body);
  if (hit !== undefined && hit.epoch === body.cfgEpoch) {
    const idom = hit.cfg.idom;
    for (const b of body.blockOrder()) {
      if (!idom.has(b)) { body.unlinkBlock(b); unlinked++; }
    }
    return unlinked;
  }
  const seen = new Uint8Array(cap);
  const stack = new Int32Array(cap);
  let sp = 0;
  const entry = body.entryBlock;
  if (entry >= 0 && entry < cap) {
    seen[entry] = 1;
    stack[sp++] = entry;
  }
  while (sp > 0) {
    const b = stack[--sp]!;
    for (const t of body.edgeTargets(b)) {
      if (seen[t] === 0) { seen[t] = 1; stack[sp++] = t; }
    }
    const u = body.unwindBlock(b);
    if (u >= 0 && seen[u] === 0) { seen[u] = 1; stack[sp++] = u; }
  }
  for (const b of body.blockOrder()) {
    if (seen[b] === 0) { body.unlinkBlock(b); unlinked++; }
  }
  return unlinked;
}

/** A natural loop: a back edge `latch → header` where header dominates latch; `blocks` includes header. */
export interface NaturalLoop {
  readonly header: number;
  readonly blocks: ReadonlySet<number>;
  /** Predecessors of header outside the loop, over normal and exception edges. */
  readonly outsidePreds: readonly number[];
}

/**
 * The natural loops, inner ones first (by number of blocks, then by header). Back edges to the same header make one loop. An irreducible
 * region (the entry SWITCH of m1-corosplit jumps into loop bodies) is no loop: one with a block that header does not
 * dominate is not reported.
 */
export function computeLoops(body: MirBody, cfg: CfgInfo = computeCfg(body)): NaturalLoop[] {
  const latches = new Map<number, number[]>(); // detour-ok: local header -> latch blocks map for natural loop discovery
  for (const b of cfg.rpo) {
    for (const s of body.successors(b)) {
      if (!dominates(cfg, s, b)) continue;
      let list = latches.get(s);
      if (list === undefined) {
        list = [b];
        latches.set(s, list);
      } else if (list[list.length - 1] !== b) {
        list.push(b);
      }
    }
  }
  const out: NaturalLoop[] = [];
  for (const [header, ls] of latches) {
    const blocks = new Set<number>([header]); // detour-ok: NaturalLoop.blocks contract
    const work = ls.filter((l) => l !== header);
    for (const l of work) blocks.add(l);
    while (work.length > 0) {
      const b = work.pop()!;
      for (const p of cfg.preds.get(b) ?? []) {
        if (!blocks.has(p)) {
          blocks.add(p);
          work.push(p);
        }
      }
    }
    let reducible = true;
    for (const b of blocks) {
      if (!dominates(cfg, header, b)) { reducible = false; break; }
    }
    if (!reducible) continue;
    const outsidePreds = (cfg.preds.get(header) ?? []).filter((p) => !blocks.has(p));
    out.push({ header, blocks, outsidePreds });
  }
  out.sort((x, y) => x.blocks.size - y.blocks.size || x.header - y.header);
  return out;
}

/** How often each value is used (aliases resolved): by operands, terminators and arguments of edges. */
export function computeUseCounts(body: MirBody): Map<number, number> {
  const counts = new Map<number, number>();
  visitUses(body, v => counts.set(v, (counts.get(v) ?? 0) + 1));
  return counts;
}

export function computeDenseUseCounts(body: MirBody, candidates?: number[]): Int32Array {
  const counts = new Int32Array(body.valueCount);
  visitUses(body, v => { counts[v]!++; }, candidates);
  return counts;
}

function visitUses(body: MirBody, visit: (value: number) => void, candidates?: number[]): void {
  const bump = (v: number) => visit(body.resolve(v));
  for (const b of body.blockOrder()) {
    for (let i = body.firstInst(b); i >= 0; i = body.nextInst(i)) {
      body.forEachSlot(i, (kind, pos) => { if (kind === SLOT_VAL) bump(body.readSlot(i, pos)); });
      if (candidates && body.result(i) >= 0) candidates.push(i);
    }
    const tv = body.termVal(b);
    if (tv >= 0) bump(tv);
    for (const e of body.edges(b)) for (const a of e.args) bump(a);
  }
}

/** Normal edges only. Mutating passes read fresh arguments using from and k. */
export interface IncomingEdge { readonly from: number; readonly k: number; readonly args: readonly number[] }

export function indexIncomingEdges(body: MirBody, blocks: readonly number[] = body.blockOrder()): Map<number, IncomingEdge[]> {
  const incoming = new Map<number, IncomingEdge[]>();
  for (const from of blocks) {
    body.edges(from).forEach(({ target, args }, k) => {
      const edge = { from, k, args };
      const list = incoming.get(target);
      if (list) list.push(edge);
      else incoming.set(target, [edge]);
    });
  }
  return incoming;
}

/**
 * The values that are live at the entry of each block. An exception edge leaves from the entry of the source block, so what
 * is live at the handler is live there too. Propagates backwards; each (block, value) is queued once.
 */
export function liveAtBlockEntries(body: MirBody): ReadonlyMap<number, ReadonlySet<number>> {
  const { rpo: blocks, preds } = computeCfg(body);
  const ue = new Map<number, Set<number>>(); // detour-ok: block -> upward-exposed / live-in value set
  const defBlock = new Int32Array(body.valueCount).fill(-1);
  for (const b of blocks) {
    for (const p of body.blockParams(b)) defBlock[p] = b;
    const u = new Set<number>(); // detour-ok: per-block live-in value set
    const use = (v0: number): void => {
      const v = body.resolve(v0);
      if (defBlock[v] !== b) u.add(v);
    };
    for (const i of body.instsOf(b)) {
      body.forEachSlot(i, (kind, pos) => { if (kind === SLOT_VAL) use(body.readSlot(i, pos)); });
      const r = body.result(i);
      if (r >= 0) defBlock[r] = b;
    }
    const tv = body.termVal(b);
    if (tv >= 0) use(tv);
    for (const e of body.edges(b)) for (const a of e.args) use(a);
    ue.set(b, u);
  }
  const qBlocks: number[] = []; // detour-ok: flat backward liveness worklist (block column)
  const qValues: number[] = []; // detour-ok: flat backward liveness worklist (value column)
  for (let k = blocks.length - 1; k >= 0; k--) {
    const block = blocks[k]!;
    for (const value of ue.get(block)!) {
      qBlocks.push(block);
      qValues.push(value);
    }
  }
  for (let k = 0; k < qBlocks.length; k++) {
    const block = qBlocks[k]!;
    const value = qValues[k]!;
    for (const pred of preds.get(block)!) {
      if (body.unwindBlock(pred) !== block && defBlock[value] === pred) continue;
      const live = ue.get(pred)!;
      if (!live.has(value)) {
        live.add(value);
        qBlocks.push(pred);
        qValues.push(value);
      }
    }
  }
  return ue;
}
