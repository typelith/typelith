import { numericSemantics } from "../../util/numeric-semantics.ts";
import { foldBooleanOperand } from "./m3-gvn-fold.ts";
import { indexIncomingEdges } from "../analysis/derived.ts";
// Pass 10 `m3-simplify-cfg` (release only): control-flow simplification to a fixpoint.
//   1. A BR (const.bool) / SWITCH (const.i32) on a constant becomes a JUMP (keeping the block arguments of the chosen edge);
//   2. blocks unreachable from the entry are removed;
//   3. a block parameter that every incoming edge gives the same value (or itself): it becomes an alias of that value and the argument is removed;
//   4. an empty forwarding block (no parameters, no instructions, JUMP): predecessors jump straight to its target (with its edge arguments);
//   5. adjacent blocks where the only successor has only this incoming edge (and the same unwindBlock) are merged.
// Incoming edges of a handler block (the unwindBlock of some block) are exception edges: its parameters are not touched and it is not merged
// or bypassed. Changing the CFG bumps cfgEpoch (body.ts does this itself).

import type { Edge, MirBody, MirModule } from "../ir/body.ts";
import { computeCfg, computeUseCounts, pruneUnreachable } from "../analysis/derived.ts";
import { stringDispatch, type DispatchDest } from "../lowering/switch-dispatch.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import { BOP_EQ } from "../../hir/schema.ts";
import { CLS_STRING, classOf } from "../ir/type-class.ts";
import type { ProgramView } from "../ir/program-view.ts";
import {
  OP_CONST_BOOL, OP_CONST_I32, T_JUMP, T_SWITCH, MTY_BOOLEAN, MTY_I32, MTY_STRING, OP_CONST_NUM, OP_CONST_STR, OP_GLOBAL_GET, OP_NUM_IS_I32, OP_NUM_TO_I32, OP_REP_BOX,
  OP_TDZ_CHECK, OP_STRICT_EQ, REP_BOOL, REP_F64, REP_I32, REP_REF, T_BR, VK_INST, packWord0, OP_INTRINSIC, IN_STR_HASH, T_UNREACHABLE, VK_BLOCK_PARAM,
} from "../ir/ops.ts";

export function simplifyCfg(body: MirBody): number {
  let changed = 0;
  for (let round = 0; ; round++) {
    if (round > 1000) throw new Error("m3-simplify-cfg: no fixpoint after 1000 rounds");
    const d0 = foldConstBranches(body);
    const d1 = dropUnreachable(body);
    let ins = inEdges(body);
    const d2 = dropUniformParams(body, ins);
    const d3 = threadEmptyBlocks(body, ins);
    if (d3 > 0) ins = inEdges(body);
    const d4 = mergeChains(body, ins);
    const n = d0 + d1 + d2 + d3 + d4;
    if (n === 0) return changed;
    changed += n;
  }
}

function constDef(body: MirBody, v: number, op: number): number | undefined {
  const r = body.resolve(v);
  if (body.valueKind(r) !== VK_INST) return undefined;
  const d = body.valueDef(r);
  return d >= 0 && body.op(d) === op ? body.a(d) : undefined;
}

export function foldConstBranches(body: MirBody): number {
  let n = 0;
  for (const b of body.blockOrder()) {
    const term = body.termOp(b);
    let pick: Edge | undefined;
    if (term === T_BR) {
      // Dropping a uniform block parameter can expose a constant predicate
      // from an inlined call after value numbering has already run.
      const condition = body.resolve(body.termVal(b));
      if (body.valueKind(condition) === VK_INST) foldBooleanOperand(body, body.valueDef(condition));
      const c = constDef(body, condition, OP_CONST_BOOL);
      if (c !== undefined) pick = body.edges(b)[c !== 0 ? 0 : 1];
    } else if (term === T_SWITCH) {
      const c = constDef(body, body.termVal(b), OP_CONST_I32);
      if (c !== undefined) {
        const k = body.switchCases(b).indexOf(c);
        pick = body.edges(b)[k + 1]; // no matching case (k = -1) takes the default edge edges[0]
      }
    }
    if (pick === undefined) continue;
    body.setTerm(b, T_JUMP, -1, body.encodeEdge(pick), -1);
    n++;
  }
  return n;
}

function dropUnreachable(body: MirBody): number {
  return pruneUnreachable(body);
}

/** Block -> incoming edges (predecessor block and its index in the predecessor's edges()); handler blocks and the entry block are recorded separately. */
interface InEdges {
  readonly edges: ReturnType<typeof indexIncomingEdges>;
  readonly handlers: ReadonlySet<number>;
}

function inEdges(body: MirBody): InEdges {
  const handlers = body.handlerBlocks();
  // Resume instrumentation belongs at block entry. Threading or merging
  // that entry into a predecessor could fire it on unrelated paths.
  const protectedEntries = body.debugSuspends ? new Set([...handlers, ...body.debugSuspends.values()]) : handlers; // detour-ok: protected block set for one simplifyCfg round
  return { edges: indexIncomingEdges(body), handlers: protectedEntries };
}

function dropUniformParams(body: MirBody, ins: InEdges): number {
  let n = 0;
  for (const b of body.blockOrder()) {
    if (b === body.entryBlock || ins.handlers.has(b)) continue;
    const params = body.blockParams(b);
    const incoming = ins.edges.get(b) ?? [];
    if (params.length === 0 || incoming.length === 0) continue;
    const keep: number[] = [];
    const drop: number[] = [];
    params.forEach((p, k) => {
      let same: number | undefined;
      let uniform = true;
      for (const { from, k: ek } of incoming) {
        const a = body.resolve(body.edges(from)[ek]!.args[k]!);
        if (a === p) continue;
        if (same === undefined) same = a;
        else if (same !== a) uniform = false;
      }
      if (uniform && same !== undefined) {
        body.makeAlias(p, same);
        drop.push(k);
      } else keep.push(k);
    });
    if (drop.length === 0) continue;
    body.projectBlockParams(b, keep, incoming.map(e => e.from));
    n += drop.length;
  }
  return n;
}

function threadEmptyBlocks(body: MirBody, ins: InEdges): number {
  let n = 0;
  for (const e of body.blockOrder()) {
    if (e === body.entryBlock || ins.handlers.has(e) || body.termOp(e) !== T_JUMP) continue;
    if (body.firstInst(e) >= 0 || body.blockParams(e).length > 0) continue;
    const out = body.edges(e)[0]!;
    if (out.target === e) continue;
    for (const from of new Set((ins.edges.get(e) ?? []).map((x) => x.from))) {
      const old = body.edges(from);
      if (!old.some((x) => x.target === e)) continue;
      // With two edges from one predecessor with different arguments into one block, the emitter must add a hop block back for one (m5-function edgeBlocks): no gain, so not bypassed
      if (old.length > 1 && old.some((x) => x.target === out.target)) continue;
      body.setEdges(from, old.map((x) => (x.target === e ? out : x)));
      n++;
    }
  }
  return n;
}

function mergeChains(body: MirBody, ins: InEdges): number {
  // After merging t into b, the outgoing edges of t are issued by b: incoming edge counts are unchanged, so inEdges computed once stays valid for the round
  const gone = new Set<number>(); // detour-ok: blocks unlinked during mergeChains
  let n = 0;
  for (const b of body.blockOrder()) {
    if (gone.has(b)) continue;
    while (body.termOp(b) === T_JUMP) {
      const s = body.edges(b)[0]!;
      const t = s.target;
      if (t === b || t === body.entryBlock || ins.handlers.has(t)) break;
      if ((ins.edges.get(t) ?? []).length !== 1 || body.unwindBlock(b) !== body.unwindBlock(t)) break;
      body.blockParams(t).forEach((p, k) => body.makeAlias(p, s.args[k]!));
      for (const i of body.instsOf(t)) body.moveInstToEnd(i, b);
      body.moveTerm(t, b);
      body.unlinkBlock(t);
      gone.add(t);
      n++;
    }
  }
  return n;
}

// Collapse strict-equality chains only after release has proved the declaring module initialized.
// Matched instructions are private to the comparison. All other instructions and edge arguments keep their order.
interface SwitchArm {
  readonly disc: number;
  readonly key: number | string;
  readonly hit: Edge;
  readonly miss: Edge;
  readonly instructions: number[];
  /** A constant label the arm shares with its hit side (a shadow-aware member read keyed by the same string): it may lead
   * the arm block and moves to the chain head, which dominates every arm and hit block as long as the arm is entered from
   * the chain only. -1 when there is none. */
  readonly lift: number;
}

export function dispatchInitializedCases(view: ProgramView, mod: MirModule, body: MirBody, initialized: (d: number) => boolean): boolean {
  const numbers = numericSemantics(view.target);
  let uses: Map<number, number> | undefined;
  const def = (v: number) => body.valueKind(v) === VK_INST ? body.valueDef(v) : -1;
  function arm(block: number, first: boolean): SwitchArm | undefined {
    if (body.termOp(block) !== T_BR || (!first && body.blockParams(block).length !== 0)) return undefined;
    const cmp = body.lastInst(block);
    if (cmp < 0 || body.op(cmp) !== OP_STRICT_EQ || body.subop(cmp) !== BOP_EQ || body.result(cmp) !== body.termVal(block)) return undefined;
    const read = def(body.b(cmp));
    if (read < 0) return undefined;
    const code = body.op(read);
    let key: number | string | undefined;
    if (code === OP_GLOBAL_GET && initialized(body.a(read))) key = view.switchKey(mod.def(body.a(read)));
    if (code === OP_CONST_NUM) key = numbers.caseKey(joinF64(body.a(read), body.b(read)));
    if (code === OP_CONST_STR) key = mod.string(body.a(read));
    if (key === undefined) return undefined;
    const box = def(body.a(cmp));
    const boxed = box >= 0 && body.op(box) === OP_REP_BOX;
    // Val32 boxing consumes a float payload bit. Bypassing it can change equality.
    if (boxed && typeof key === "number" && view.target?.pointerWidth === 32) return undefined;
    const disc = boxed ? body.a(box) : body.a(cmp);
    if (typeof key === "number" ? body.valueRep(disc) !== REP_F64 :
        body.valueRep(disc) !== REP_REF || classOf(view.types, body.valueType(disc)) !== CLS_STRING) return undefined;
    uses ??= computeUseCounts(body);
    // A constant label may be shared or hoisted out of the arm (m3-licm-bce moves loop-invariant constants to the preheader):
    // the arm then only owns its comparison, and the constant stays where it is.
    const shared = code !== OP_GLOBAL_GET && (body.instBlock(read) !== block || uses.get(body.result(read)) !== 1);
    const instructions = [...(shared ? [] : [read]), ...(boxed ? [box] : []), cmp];
    for (const i of instructions) if (uses.get(body.result(i)) !== 1 || body.instBlock(i) !== block) return undefined;
    let start = cmp;
    for (let k = 1; k < instructions.length; k++) start = body.prevInst(start);
    if (start < 0 || !instructions.includes(start)) return undefined;
    const lift = shared && code !== OP_GLOBAL_GET && body.instBlock(read) === block && body.prevInst(start) === read ? read : -1;
    const lead = lift >= 0 ? lift : start;
    if (!first && body.firstInst(block) !== lead) return undefined;
    const prev = body.prevInst(lead);
    if (prev >= 0 && body.op(prev) === OP_TDZ_CHECK) return undefined;
    for (let i = start; i >= 0; i = body.nextInst(i)) if (!instructions.includes(i)) return undefined;
    const [hit, miss] = body.edges(block);
    return { disc, key, hit: hit!, miss: miss!, instructions, lift };
  }
  const consumed = new Set<number>();
  for (const block of body.blockOrder()) {
    if (consumed.has(block)) continue;
    const head = arm(block, true);
    if (!head) continue;
    const keys = new Map<number | string, Edge>();
    const chain = new Set<number>([block]);
    keys.set(head.key, head.hit);
    let miss = head.miss;
    const lifted: number[] = [];
    while (miss.args.length === 0 && !chain.has(miss.target)) {
      const next = arm(miss.target, false);
      if (!next || next.disc !== head.disc || typeof next.key !== typeof head.key) break;
      if (next.lift >= 0 && computeCfg(body).preds.get(miss.target)!.some(p => !chain.has(p))) break;
      chain.add(miss.target);
      if (next.lift >= 0) lifted.push(next.lift);
      if (!keys.has(next.key)) keys.set(next.key, next.hit);
      miss = next.miss;
    }
    if (chain.size < 2 || chain.has(miss.target)) continue;
    for (const b of chain) consumed.add(b);
    for (const i of head.instructions) body.removeInst(i);
    for (const i of lifted) body.moveInstToEnd(i, block);
    function emit(b: number, code: number, ty: number, rep: number, a: number, c = 0, sub = 0): number {
      const v = body.emitValue(b, packWord0(code, sub), ty, a, c);
      body.setValueRep(v, rep);
      return v;
    }
    function child(): Edge {
      const target = body.newBlockLike(block);
      return { target, args: [] };
    }
    const branch = (b: number, v: number, yes: Edge, no: Edge) =>
      body.setTerm(b, T_BR, v, body.encodeEdge(yes), body.encodeEdge(no));
    const disc = head.disc;
    if (typeof head.key === "number") {
      const sw = child();
      branch(block, emit(block, OP_NUM_IS_I32, MTY_BOOLEAN, REP_BOOL, disc), sw, miss);
      const di = emit(sw.target, OP_NUM_TO_I32, MTY_I32, REP_I32, disc);
      body.setSwitch(sw.target, di, miss, [...keys].map(([key, edge]) => ({ value: key as number, edge })));
    } else {
      const order = [...keys.keys()].map(k => k as string);
      const to = (dest: DispatchDest): Edge => dest === "miss" ? miss : "hit" in dest ? keys.get(order[dest.hit]!)! : { target: dest.block, args: [] };
      const param = (b: number, kind: "string" | "i32"): number => {
        const v = body.newValue(VK_BLOCK_PARAM, kind === "string" ? MTY_STRING : MTY_I32, b);
        body.setValueRep(v, kind === "string" ? REP_REF : REP_I32);
        body.setBlockParams(b, [...body.blockParams(b), v]);
        return v;
      };
      stringDispatch({
        block: () => child().target,
        param,
        hash: (b) => emit(b, OP_INTRINSIC, MTY_I32, REP_I32, IN_STR_HASH, body.allocExtra([1, disc])),
        str: (b, key) => emit(b, OP_CONST_STR, MTY_STRING, REP_REF, mod.internString(key)),
        i32: (b, value) => emit(b, OP_CONST_I32, MTY_I32, REP_I32, value),
        equals: (b, str) => emit(b, OP_STRICT_EQ, MTY_BOOLEAN, REP_BOOL, disc, str, BOP_EQ),
        br: (b, cond, yes, no) => branch(b, cond, to(yes), to(no)),
        jump: (b, dest, args) => body.setTerm(b, T_JUMP, -1, body.encodeEdge({ ...to(dest), args }), -1),
        switchOn: (b, value, otherwise, cases) => body.setSwitch(b, value, to(otherwise), cases.map(c => ({ value: c.value, edge: to(c.to) }))),
        unreachable: (b) => body.setTerm(b, T_UNREACHABLE, -1, -1, -1),
      }, block, order);
    }
  }
  if (consumed.size > 0) pruneUnreachable(body);
  return consumed.size > 0;
}
