// Pass `m3-string-builder` (release only): a string only accumulated by `s += x` in a loop becomes a buffer and is built once on leaving the loop.
//
// Shape: the header H of natural loop L has block parameter s; in the loop, the only use of s is as the left operand of a chain of
// `str.concat` (c1 = s + x1, c2 = c1 + x2, ...; convert.coerce to the same string type may sit between, ToString of a string is identity),
// each intermediate used only by the next, the last only as the argument at s's position on the single back edge. One append may be
// conditional (`if (c) s += x`, or an append in both arms) and meet at a two-input join. Uses of s outside the loop are unrestricted.
// There may also be throw-only exit blocks (T_THROW, or ending in unreachable with a check in the block that throws, as the failure blocks
// of m3-thread-guards; not in a try, not reading s, exit edge not carrying s).
// If the initial value is proven a string: at the end of the preheader (L's only outside predecessor, ending in JUMP)
// `buf = intrinsic strbuf.new(s0)`; each ci becomes `intrinsic strbuf.append(buf, xi)`; H's parameter s and the matching edge arguments go
// away; in E, the target of L's only exit edge X -> E (E has only that predecessor), `m = intrinsic strbuf.string(buf)` comes first and s
// becomes an alias of m.
// If not proven, H carries the buffer or undefined instead. The initial value is checked and the buffer made at the first append; an exit without any append takes the initial value.
//
// Exceptions: only loops with no block in a try region (unwindBlock < 0) are changed. A throw from the loop (from any instruction) leaves
// the function; s is an uncaught local (a block parameter; captured variables live in capture boxes) that nobody can read afterwards, so
// as in JS it is unobservable. The only exception of the concatenation itself (length over 2^32 - 1 code units, RangeError: Invalid string
// length) is thrown by strbuf.append at the same append (the buffer keeps the total length, emit/ir/m5-registry.ts), so later side effects do
// not happen, as in JS. An s that lives across await / yield is in the coroutine frame, not a block parameter, and is not selected.
// Each ci runs at most once between two executions of H (an inner loop recomputing the candidate would run it repeatedly, and the buffer
// would keep every segment while s takes only the last).
// Certificate: the buffer is a fresh Value array and appends use counted push (the path of arr.push); no new rc.* / Birth / write barrier shape to check.

import type { MirBody } from "../ir/body.ts";
import { computeCfg, computeLoops, computeUseCounts, type NaturalLoop } from "../analysis/derived.ts";
import {
  IN_STRBUF_APPEND, IN_STRBUF_NEW, IN_STRBUF_STRING, MTY_BOOLEAN, MTY_STRING, MTY_UNDEFINED, MTY_UNKNOWN, OP_CONST_UNDEF,
  OP_CONVERT_CHECK, OP_CONVERT_COERCE, OP_INTRINSIC, OP_NULLISH_TEST, OP_STR_CONCAT, T_BR, T_JUMP, T_THROW, T_UNREACHABLE, VK_BLOCK_PARAM, VK_INST, packWord0,
} from "../ir/ops.ts";
import type { ProvenNarrow } from "../facts/release-facts.ts";

export function stringBuilders(body: MirBody, narrowOf: () => ProvenNarrow): number {
  let cfg = computeCfg(body);
  const handlers = body.handlerBlocks();
  let rewrites = 0;
  let narrow: ProvenNarrow | undefined;
  let updated: Map<number, NaturalLoop> | undefined;
  for (const original of computeLoops(body, cfg)) {
    let loop = updated === undefined ? original : updated.get(original.header)!;
    if (handlers.has(loop.header) || [...loop.blocks].some((b) => body.unwindBlock(b) >= 0)) continue;
    let shape = loopShape(body, loop, cfg.preds);
    if (shape === undefined) continue;
    const params = body.blockParams(loop.header);
    for (let j = params.length - 1; j >= 0; j--) {
      const initial = body.edges(shape.pre)[0]!.args[j]!;
      const eager = (narrow ??= narrowOf())(initial);
      if (!rewrite(body, loop, shape, j, eager)) continue;
      rewrites++;
      narrow = undefined;
      if (!eager) {
        // Splitting the append and exit can move the latch, an enclosing loop's blocks or the next loop's preheader.
        cfg = computeCfg(body);
        updated = new Map(computeLoops(body, cfg).map(l => [l.header, l])); // detour-ok: current natural loops by stable header
        loop = updated.get(loop.header)!;
        shape = loopShape(body, loop, cfg.preds);
        if (!shape) break;
      }
    }
  }
  return rewrites;
}

interface LoopShape {
  readonly pre: number;
  readonly latch: number;
  readonly exit: number;
  /** Source block of the exit edge (in the loop). */
  readonly exitFrom: number;
  readonly throwing: readonly number[];
}

/** The only outside predecessor (ending in JUMP), the only back-edge source, and the only exit edge (whose target has only that predecessor). */
function loopShape(body: MirBody, loop: NaturalLoop, preds: ReadonlyMap<number, readonly number[]>): LoopShape | undefined {
  if (loop.outsidePreds.length !== 1) return undefined;
  const pre = loop.outsidePreds[0]!;
  if (body.termOp(pre) !== T_JUMP || body.edges(pre).length !== 1) return undefined;
  const latches = [...loop.blocks].filter((b) => body.edges(b).some((e) => e.target === loop.header));
  if (latches.length !== 1 || body.edges(latches[0]!).filter((e) => e.target === loop.header).length !== 1) return undefined;
  const exits: { from: number; to: number; args: readonly number[] }[] = [];
  for (const b of loop.blocks) {
    for (const e of body.edges(b)) if (!loop.blocks.has(e.target)) exits.push({ from: b, to: e.target, args: e.args });
  }
  // Throw-only exit blocks (T_THROW / unreachable, no handler): control leaves the function and s cannot be read, as long as the block itself does not use s (checked in rewrite)
  const throwing = exits.filter((e) => body.unwindBlock(e.to) < 0 &&
    ((body.termOp(e.to) === T_THROW && e.args.length === 0) || body.termOp(e.to) === T_UNREACHABLE));
  const normal = exits.filter((e) => !throwing.includes(e));
  if (normal.length !== 1) return undefined;
  const exit = normal[0]!;
  if ((preds.get(exit.to) ?? []).length !== 1 || exit.to === body.entryBlock) return undefined;
  return { pre, latch: latches[0]!, exit: exit.to, exitFrom: exit.from, throwing: [...new Set(throwing.map((e) => e.to))] };
}

function rewrite(body: MirBody, loop: NaturalLoop, shape: LoopShape, j: number, eager: boolean): boolean {
  const header = loop.header;
  const s = body.blockParams(header)[j]!;
  // Uses in the loop: a chain of str.concat left operands, the end used only as a back-edge argument
  const chain: number[] = [];
  const coerces: number[] = [];
  // if (cond) s += x: a bypass carries s unchanged to a two-input join.
  let bypass: Use | undefined;
  let otherAppend = -1, otherCoerce = -1;
  let join: { block: number; pos: number; sources: number[] } | undefined;
  let cur = s;
  for (;;) {
    const uses = usesInside(body, loop, cur);
    if (cur === s && uses.length === 2) {
      const index = uses.findIndex(u => u.inst === -1 && u.target !== header && loop.blocks.has(u.target));
      if (index >= 0) {
        bypass = uses.splice(index, 1)[0];
      } else {
        // Both arms append. The second result must go directly to the
        // same join as the first. Neither arm may reach the other or
        // execute twice before the loop header.
        const arm = uses.pop()!;
        let i = arm.inst, left = s;
        if (i >= 0 && body.op(i) === OP_CONVERT_COERCE && body.result(i) >= 0 &&
            body.valueType(body.result(i)) === body.valueType(s)) {
          otherCoerce = i;
          left = body.result(i);
          const next = usesInside(body, loop, left);
          if (next.length !== 1 || next[0]!.block !== arm.block) return false;
          i = next[0]!.inst;
        }
        if (i < 0 || body.op(i) !== OP_STR_CONCAT || body.resolve(body.a(i)) !== left ||
            body.resolve(body.b(i)) === left || body.result(i) < 0 || body.termOp(arm.block) !== T_JUMP) return false;
        const edges = usesInside(body, loop, body.result(i));
        if (edges.length !== 1 || edges[0]!.inst !== -1 || edges[0]!.block !== arm.block ||
            edges[0]!.target === header || !loop.blocks.has(edges[0]!.target)) return false;
        otherAppend = i;
        bypass = edges[0];
      }
    }
    if (uses.length !== 1) return false;
    const u = uses[0]!;
    if (u.inst < 0) {
      if (bypass && !join) {
        if (chain.length === 0 || u.target !== bypass.target || u.pos !== bypass.pos ||
            u.block === bypass.block || body.termOp(u.block) !== T_JUMP ||
            [...chain, ...coerces].some(i => body.instBlock(i) !== u.block)) return false;
        const sources = computeCfg(body).preds.get(u.target) ?? [];
        if (sources.length !== 2 || !sources.includes(bypass.block) || !sources.includes(u.block) ||
            reachesWithoutBackEdge(body, loop, u.target, u.block)) return false;
        if (otherAppend >= 0) {
          if (reachesWithoutBackEdge(body, loop, u.target, bypass.block)) return false;
          chain.push(otherAppend);
          if (otherCoerce >= 0) coerces.push(otherCoerce);
        }
        cur = body.blockParams(u.target)[u.pos]!;
        if (computeUseCounts(body).get(cur) !== 1) return false;
        join = { block: u.target, pos: u.pos, sources: [...sources] };
        continue;
      }
      // The argument on the back edge (only at s's own position, and not s itself)
      if (cur === s || u.block !== shape.latch || u.target !== header || u.pos !== j) return false;
      break;
    }
    if (join) return false;
    if (body.op(u.inst) === OP_CONVERT_COERCE && body.resolve(body.a(u.inst)) === cur && body.result(u.inst) >= 0 &&
      body.valueType(body.result(u.inst)) === body.valueType(cur)) {
      // The left side of `s += x` goes through ToString first: string to the same string type is identity with no effect (m1 writes it; GVN may not have removed it)
      coerces.push(u.inst);
      cur = body.result(u.inst);
      continue;
    }
    if (body.op(u.inst) !== OP_STR_CONCAT || body.resolve(body.a(u.inst)) !== cur || body.resolve(body.b(u.inst)) === cur) return false;
    chain.push(u.inst);
    cur = body.result(u.inst);
    if (cur < 0) return false;
  }
  if (chain.length === 0) return false;
  // The buffer keeps every appended segment, while s keeps only the last result: an append may run at most once between two
  // visits of the header. An inner loop that recomputes `next = s; next += x` runs it once per attempt.
  if (chain.some(c => repeatsWithoutBackEdge(body, loop, body.instBlock(c)))) return false;
  // After the first append the exit must not be reachable without the back edge: otherwise the buffer would hold this round's segment on leaving while s holds the value from the start of the round
  // (`for (;;) { const sep = s + ","; if (i >= n) return s; s = sep + x; }`). In one block the exit branch is the terminator and always comes after.
  if (reachesWithoutBackEdge(body, loop, body.instBlock(chain[0]!), shape.exitFrom)) return false;
  // Intermediates and the end must not be used outside the loop either (only by the next concatenation / back edge)
  const counts = computeUseCounts(body);
  if ([...chain, ...coerces].some((c) => counts.get(body.result(c)) !== 1)) return false;
  // Throw-only exit blocks read neither s nor values of the chain
  const chainValues = new Set([s, ...chain.map((c) => body.result(c)), ...coerces.map((c) => body.result(c))]);
  for (const t of shape.throwing) {
    for (const i of body.instsOf(t)) if (body.valueOperands(i).some((o) => chainValues.has(body.resolve(o)))) return false;
    if (body.termVal(t) >= 0 && chainValues.has(body.resolve(body.termVal(t)))) return false;
  }
  // Exit edges carry no form of s
  for (const b of loop.blocks) for (const e of body.edges(b)) {
    if (!loop.blocks.has(e.target) && e.args.some((a) => body.resolve(a) === s)) return false;
  }
  const first = chain[0]!;
  // An explicit ToString of a boxed seed can do real work. Keep it at its original point on the first append.
  const firstCoerce = coerces.find(c => c !== otherCoerce && body.resolve(body.a(c)) === s);
  if (!eager && firstCoerce !== undefined && body.instBlock(firstCoerce) !== body.instBlock(first)) return false;
  const site = body.instSites.get(first) ?? -1;
  const s0 = body.edges(shape.pre)[0]!.args[j]!;
  const buf = body.newValue(eager ? VK_INST : VK_BLOCK_PARAM, MTY_UNKNOWN, -1);
  const other = !eager && otherAppend >= 0 ? body.newValue(VK_BLOCK_PARAM, MTY_UNKNOWN, -1) : buf;
  for (const c of coerces) if (eager || (c !== firstCoerce && c !== otherCoerce)) body.removeInst(c);
  for (const c of chain) {
    const x = body.resolve(body.b(c));
    body.setOp(c, OP_INTRINSIC, 0);
    body.setFlags(c, 0);
    body.setResult(c, -1);
    body.setA(c, IN_STRBUF_APPEND);
    body.setB(c, body.allocExtra([2, c === otherAppend ? other : buf, x]));
  }
  if (!eager) {
    // Keep the original merge points, carrying the buffer instead of the accumulated string.
    const state = body.newValue(VK_BLOCK_PARAM, MTY_UNKNOWN, header);
    body.setBlockParams(header, body.blockParams(header).map(p => p === s ? state : p));
    const pass = (from: number, to: number, pos: number, value: number): void => {
      body.setEdges(from, body.edges(from).map(e => e.target !== to ? e :
        { target: to, args: e.args.map((a, k) => k === pos ? value : a) }));
    };
    pass(shape.pre, header, j, body.emitValue(shape.pre, packWord0(OP_CONST_UNDEF), MTY_UNDEFINED, 0, 0, site));
    if (join) {
      body.setValueType(body.blockParams(join.block)[join.pos]!, MTY_UNKNOWN);
      pass(body.instBlock(first), join.block, join.pos, buf);
      pass(bypass!.block, join.block, join.pos, otherAppend >= 0 ? other : state);
    } else pass(shape.latch, header, j, buf);
    guardBuffer(body, body.instBlock(first), firstCoerce ?? first, state, s0, buf, IN_STRBUF_NEW, site);
    if (otherAppend >= 0) guardBuffer(body, body.instBlock(otherAppend), otherCoerce >= 0 ? otherCoerce : otherAppend, state, s0, other, IN_STRBUF_NEW, site);
    guardBuffer(body, shape.exit, body.firstInst(shape.exit), state, s0, s, IN_STRBUF_STRING, site);
    return true;
  }
  body.appendInst(shape.pre, packWord0(OP_INTRINSIC), buf, IN_STRBUF_NEW, body.allocExtra([1, s0]), site);
  if (join) {
    const pos = join.pos;
    body.projectBlockParams(join.block, body.blockParams(join.block).map((_, k) => k).filter(k => k !== pos), join.sources);
  }
  const keep = body.blockParams(header).map((_, k) => k).filter(k => k !== j);
  body.projectBlockParams(header, keep, [shape.pre, shape.latch]);
  const m = body.newValue(VK_INST, body.valueType(s), -1);
  body.insertInstBefore(shape.exit, body.firstInst(shape.exit), packWord0(OP_INTRINSIC), m, IN_STRBUF_STRING, body.allocExtra([1, buf]), site);
  body.makeAlias(s, m);
  return true;
}

/** At an append, state ?? new(seed). At the exit, state == null ? seed : string(state).
 * Keep both unboxes on the taken path. The seed itself may be any Value, including undefined. */
function guardBuffer(body: MirBody, block: number, before: number, state: number, seed: number, result: number,
    op: typeof IN_STRBUF_NEW | typeof IN_STRBUF_STRING, site: number): void {
  const empty = body.newValue(VK_INST, MTY_BOOLEAN, -1);
  const test = body.insertInstBefore(block, before, packWord0(OP_NULLISH_TEST), empty, state, 0, site);
  const call = body.newBlockLike(block);
  const init = op === IN_STRBUF_NEW;
  let arg = state;
  if (init) {
    if (body.op(before) === OP_CONVERT_COERCE) {
      body.setA(before, seed);
      arg = body.result(before);
      body.moveInstToEnd(before, call);
    } else {
      // The incoming value can have a wider type than the string accumulator at the concat.
      arg = body.emitValue(call, packWord0(OP_CONVERT_CHECK), MTY_STRING, seed, MTY_STRING, site);
    }
  }
  const tail = body.splitAfter(test);
  body.setValueDef(result, tail);
  body.setBlockParams(tail, [result]);
  const value = body.emitValue(call, packWord0(OP_INTRINSIC), body.valueType(result), op, body.allocExtra([1, arg]), site);
  const skip = body.encodeEdge({ target: tail, args: [init ? state : seed] });
  body.setTerm(block, T_BR, empty, init ? call : skip, init ? skip : call);
  body.setTerm(call, T_JUMP, -1, body.encodeEdge({ target: tail, args: [value] }), -1);
}

interface Use { readonly block: number; readonly inst: number; readonly target: number; readonly pos: number }

/** A use of v in the loop: instruction operand (inst ≥ 0), or terminator value / outgoing edge argument (inst = -1; target / pos are the edge target and argument position). */
function usesInside(body: MirBody, loop: NaturalLoop, v: number): Use[] {
  const out: Use[] = [];
  for (const b of loop.blocks) {
    for (const i of body.instsOf(b)) {
      for (const o of body.valueOperands(i)) if (body.resolve(o) === v) out.push({ block: b, inst: i, target: -1, pos: -1 });
    }
    if (body.termVal(b) >= 0 && body.resolve(body.termVal(b)) === v) out.push({ block: b, inst: -2, target: -1, pos: -1 });
    for (const e of body.edges(b)) e.args.forEach((a, k) => {
      if (body.resolve(a) === v) out.push({ block: b, inst: -1, target: e.target, pos: k });
    });
  }
  return out;
}

/** Whether to is reachable from from (from included) inside the loop without taking an edge into the header. */
function reachesWithoutBackEdge(body: MirBody, loop: NaturalLoop, from: number, to: number): boolean {
  const seen = new Set<number>([from]);
  const work = [from];
  while (work.length > 0) {
    const b = work.pop()!;
    if (b === to) return true;
    for (const e of body.edges(b)) {
      if (e.target === loop.header || !loop.blocks.has(e.target) || seen.has(e.target)) continue;
      seen.add(e.target);
      work.push(e.target);
    }
  }
  return false;
}

/** Whether block b can run again in the loop before the header does. */
function repeatsWithoutBackEdge(body: MirBody, loop: NaturalLoop, b: number): boolean {
  return body.edges(b).some(e => e.target !== loop.header && loop.blocks.has(e.target) && reachesWithoutBackEdge(body, loop, e.target, b));
}
