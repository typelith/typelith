// M1 already ended each suspension with a return. Install the state dispatch,
// route source returns and uncaught exceptions, then spill live SSA values.
// Frame slots are not shared. Constants are rematerialized at their uses.

import type { MirBody, MirFunc, MirModule } from "../ir/body.ts";
import { liveAtBlockEntries, pruneUnreachable } from "../analysis/derived.ts";
import { MirIce } from "../verification/ice.ts";
import { type CoroCtx, type CoroKind, type FrameLayout } from "./m1-lower-coro.ts";
import {
  IN_CORO_AG_RETURN, IN_CORO_AG_THROW, IN_CORO_ASYNC_RETURN, IN_CORO_ASYNC_THROW,
  IN_CORO_GEN_RETURN, IN_CORO_GEN_THROW, MTY_BOOLEAN, MTY_I32, MTY_NUMBER, MTY_UNDEFINED, MTY_UNKNOWN, OP_CONST_BOOL,
  OP_CONST_I32, OP_CONST_NULL, OP_CONST_NUM, OP_CONST_STR, OP_CONST_UNDEF, OP_CORO_LOAD,
  OP_CORO_SAVE, OP_DBG_SAFEPOINT, OP_ENV_GET, OP_INTRINSIC, OP_LOCAL_GET, OP_LOCAL_SET, OP_NUM_TO_I32, SLOT_VAL, T_JUMP, T_RETURN, VK_BLOCK_PARAM, VK_INST, VK_PARAM, packWord0,
} from "../ir/ops.ts";


const RETURN_LANG: Readonly<Record<CoroKind, number>> = { 1: IN_CORO_ASYNC_RETURN, 2: IN_CORO_GEN_RETURN, 3: IN_CORO_AG_RETURN };
const THROW_LANG: Readonly<Record<CoroKind, number>> = { 1: IN_CORO_ASYNC_THROW, 2: IN_CORO_GEN_THROW, 3: IN_CORO_AG_THROW };
const CONST_OPS: readonly number[] = [OP_CONST_NUM, OP_CONST_STR, OP_CONST_BOOL, OP_CONST_NULL, OP_CONST_UNDEF, OP_CONST_I32];

function callLang(body: MirBody, block: number, id: number, args: readonly number[]): void {
  body.emitValue(block, packWord0(OP_INTRINSIC), MTY_UNKNOWN, id, body.allocExtra([args.length, ...args]));
}

export function coroSplit(mod: MirModule, fn: MirFunc, coro: CoroCtx, layout: FrameLayout): { func: MirFunc; frameSize: number } {
  const body = fn.body;
  const frame = fn.env;
  const entry = body.entryBlock;
  const ice = (what: string): MirIce => new MirIce(mod.moduleKey, -1, `m1-corosplit (${mod.def(fn.defIdx)}): ${what}`);
  // every resume runs it again
  if (body.instsOf(entry).some(i => body.op(i) === OP_LOCAL_SET)) throw ice("the entry block writes a local slot");

  // 1. Local slots become slots of the frame
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      if (code === OP_LOCAL_GET) {
        const slot = layout.frameBase + body.a(i);
        body.setOp(i, OP_CORO_LOAD, 0);
        body.setA(i, frame);
        body.setB(i, slot);
      } else if (code === OP_LOCAL_SET) {
        const slot = layout.frameBase + body.a(i);
        const v = body.b(i);
        body.setOp(i, OP_CORO_SAVE, 0);
        body.setA(i, frame);
        body.setB(i, body.allocExtra([slot, v]));
      }
    }
  }
  let nextSlot = layout.frameBase + fn.localSlots.length;

  // 2. The implicit handler and the join for returns
  const original = body.blockOrder();
  const handler = body.newBlockIn(-1);
  const exc = body.newValue(VK_BLOCK_PARAM, MTY_UNKNOWN, handler);
  body.setBlockParams(handler, [exc]);
  callLang(body, handler, THROW_LANG[coro.kind], [coro.co, exc]);
  body.setTerm(handler, T_RETURN, -1, -1, -1);
  const retBlock = body.newBlockIn(-1);
  const rv = body.newValue(VK_BLOCK_PARAM, MTY_UNKNOWN, retBlock);
  body.setBlockParams(retBlock, [rv]);
  callLang(body, retBlock, RETURN_LANG[coro.kind], [coro.co, rv]);
  body.setTerm(retBlock, T_RETURN, -1, -1, -1);
  if (body.debugScopes) body.debugSuspends = new Map(coro.suspends.map(s => [s.from, s.resumeBlock]));
  const suspended = new Set(coro.suspends.map(s => s.from));
  for (const b of original) {
    if (body.unwindBlock(b) < 0) body.setUnwindBlock(b, handler);
    if (body.termOp(b) === T_RETURN && !suspended.has(b)) {
      let tv = body.termVal(b);
      if (tv < 0) tv = body.emitValue(b, packWord0(OP_CONST_UNDEF), MTY_UNDEFINED, 0, 0);
      body.setTerm(b, T_JUMP, -1, body.encodeEdge({ target: retBlock, args: [tv] }), -1);
    }
  }

  const resumes = coro.suspends.map(s => ({ value: s.stateId, edge: { target: s.resumeBlock, args: [] } }));
  if (resumes.length > 0) {
    const edges = body.edges(entry);
    if (body.termOp(entry) !== T_JUMP || edges.length !== 1 || edges[0]!.args.length !== 0) throw ice("entry block does not end in a plain jump");
    const s = body.emitValue(entry, packWord0(OP_CORO_LOAD), MTY_NUMBER, frame, layout.stateSlot);
    const si = body.emitValue(entry, packWord0(OP_NUM_TO_I32), MTY_I32, s, 0);
    body.setSwitch(entry, si, { target: edges[0]!.target, args: [] }, resumes);
  }

  pruneUnreachable(body);
  const spills = new Map<number, { block: number; slot: number; inst: number }>(); // detour-ok: live-across-suspend SSA spill map for this step function
  if (resumes.length > 0) {
    const liveIn = liveAtBlockEntries(body);
    const live = liveIn.get(body.entryBlock)!;
    for (let v = 0; v < body.valueCount; v++) {
      if (!live.has(v)) continue;
      if (body.valueKind(v) === VK_PARAM) continue;
      const isInst = body.valueKind(v) === VK_INST;
      const defInst = isInst ? body.valueDef(v) : -1;
      const defBlock = isInst ? body.instBlock(defInst) : body.valueDef(v);
      if (body.valueKind(v) !== VK_INST && body.valueKind(v) !== VK_BLOCK_PARAM) throw ice(`v${v} live across a suspend has no definition`);
      const isConst = isInst && CONST_OPS.includes(body.op(defInst));
      const slot = isConst ? -1 : nextSlot++;
      if (!isConst) {
        const save = packWord0(OP_CORO_SAVE);
        if (isInst) body.insertInstAfter(defInst, save, -1, frame, body.allocExtra([slot, v]));
        else body.insertInstBefore(defBlock, body.firstInst(defBlock), save, -1, frame, body.allocExtra([slot, v]));
      }
      spills.set(v, { block: defBlock, slot, inst: defInst });
    }
    // The frame must not keep what nothing reads again. A segment runs from the start or a resumption to the next
    // suspensions; what dies in it (held when it began or written in it, and not read afterwards) is cleared where it ends,
    // once. (Not under a debugger, which shows locals after their last use.)
    if (!body.debugScopes) {
      // A suspension returns, so the CFG shows nothing of what comes after it: walk on by hand.
      const resumeOf = new Map(coro.suspends.map(s => [s.from, s.resumeBlock]));
      const resumed = new Set(resumeOf.values());
      const walk = (start: number, onSuspend: (from: number) => number | undefined): Set<number> => {
        const seen = new Set<number>(), queue = [start];
        for (let b = queue.pop(); b !== undefined; b = queue.pop()) {
          if (seen.has(b)) continue;
          seen.add(b);
          for (const e of body.edges(b)) if (b !== entry || !resumed.has(e.target)) queue.push(e.target);
          if (body.unwindBlock(b) >= 0) queue.push(body.unwindBlock(b));
          const next = resumeOf.has(b) ? onSuspend(b) : undefined;
          if (next !== undefined) queue.push(next);
        }
        return seen;
      };
      const readAfter = new Map(coro.suspends.map(s => {
        const read = new Set<number>();
        const resume = (from: number): number => {
          for (const v of liveIn.get(resumeOf.get(from)!) ?? []) read.add(v);
          return resumeOf.get(from)!;
        };
        walk(resume(s.from), resume);
        return [s.from, read];
      }));
      const dying = new Map(coro.suspends.map(s => [s.from, new Set<number>()]));
      const segment = (start: number, held: ReadonlySet<number>): void => {
        const ends: number[] = [];
        const blocks = walk(start, from => void ends.push(from));
        const written = [...spills].filter(([, spill]) => blocks.has(spill.block)).map(([v]) => v);
        for (const from of ends) for (const v of [...held, ...written]) dying.get(from)!.add(v);
      };
      segment(entry, new Set());
      for (const s of coro.suspends) segment(s.resumeBlock, readAfter.get(s.from)!);
      for (const s of coro.suspends) {
        let undef = -1;
        for (const v of dying.get(s.from)!) {
          const spill = spills.get(v);
          const type = body.valueType(v);
          if (spill === undefined || spill.slot < 0 || readAfter.get(s.from)!.has(v) || type === MTY_NUMBER || type === MTY_BOOLEAN) continue;
          if (undef < 0) undef = body.emitValue(s.from, packWord0(OP_CONST_UNDEF), MTY_UNDEFINED, 0, 0);
          body.appendInst(s.from, packWord0(OP_CORO_SAVE), -1, frame, body.allocExtra([spill.slot, undef]));
        }
      }
    }
  }
  // One pass over original uses. Reload separately at each instruction: a loop
  // backedge can enter a block with a different frame value on each iteration.
  if (spills.size > 0) for (const b of body.blockOrder()) {
    function reload(v: number, before: number): number {
      const spill = spills.get(v);
      if (spill === undefined || spill.block === b) return v;
      const t = body.newValue(VK_INST, body.valueType(v), -1);
      const i = spill.inst;
      if (spill.slot < 0) body.insertInstBefore(b, before, body.word0(i), t, body.a(i), body.b(i));
      else body.insertInstBefore(b, before, packWord0(OP_CORO_LOAD), t, frame, spill.slot);
      return t;
    }
    for (const i of body.instsOf(b)) {
      body.forEachSlot(i, (kind, pos) => {
        if (kind !== SLOT_VAL) return;
        const v = body.readSlot(i, pos);
        const t = reload(v, i);
        if (v !== t) body.writeSlot(i, pos, t);
      });
    }
    const tv = body.termVal(b);
    const result = reload(tv, -1);
    if (tv !== result) body.setTermVal(b, result);
    const edges = body.edges(b);
    let changed = false;
    edges.forEach((e, k) => {
      if (!e.args.length) return;
      const args = e.args.map(v => reload(v, -1));
      if (args.some((v, j) => v !== e.args[j])) {
        edges[k] = { target: e.target, args };
        changed = true;
      }
    });
    if (changed) body.setEdges(b, edges);
  }
  // Suspended frames cannot use the running poll's stack vector. Record
  // only genuine boxed closure slots, including SSA spills, before M4 adds
  // conversions. A temporary without a spill is unavailable after suspend.
  if (body.debugScopes) {
    body.debugCoroSlots = new Map();
    for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      if (body.op(i) !== OP_DBG_SAFEPOINT) continue;
      const slots = body.listOperands(i).map(value => {
        const v = body.resolve(value);
        const spill = spills.get(v);
        if (spill) return spill.slot;
        if (body.valueKind(v) !== VK_INST) return -1;
        const def = body.valueDef(v);
        return (body.op(def) === OP_CORO_LOAD || body.op(def) === OP_ENV_GET) && body.a(def) === frame ? body.b(def) : -1;
      });
      body.debugCoroSlots.set(body.a(i), slots);
    }
  }
  return { func: { ...fn, localSlots: [] }, frameSize: nextSlot };
}
