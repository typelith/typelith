// The alloc.stack half of pass 14 `m3-stack-reuse` (release only): non-escaping class.new / obj.new are allocated in the frame.
// Runs per instance after all M3 optimizations (including constructor inlining); no later inlining copies it into another function
// (release-pipeline.ts LATE_PASSES). A class.new / obj.new goes on the stack under five conditions that the certificate checks (mir-cert-verify.gen.ts):
//   ①②③ every use of the result is, in this function, the object operand of field.get / field.set or an argument of a direct call that the
//       escape summary certifies as read-only (not stored, returned, thrown or passed as a block argument: so it does not leave the frame,
//       is not live across iterations, and no callee can write it);
//   ④ the slots written into it are not counted (m4-insert-drc puts no F_RT_COUNTS on such field.set; the emitter does a plain store) and values read out are not rc.dec'ed;
//   ⑤ at most STACK_OBJECT_SLOTS slots (including the ext slot), at most STACK_OBJECTS_MAX objects per frame, header words plus slots at most STACK_FRAME_WORDS 8-byte words.
// Also no stack allocation in <module_init>, and no classes with built-in Error default members (VAL_HOLE slots at construction, read through the ext table).
// Reusing dead arrays in place is not done.

import { BORROW, type EscapeSummary } from "../facts/m2-escape.ts";
import { FK_INIT, type MirBody } from "../ir/body.ts";
import { computeCfg, type CfgInfo } from "../analysis/derived.ts";
import type { MirInstance } from "./m3-instantiate.ts";
import { shapeAccess } from "../legalization/m4-lower-open-poly.ts";
import { type AllocationFates, type EscapeWhy, type HeapWhy, termEscape, useEscape } from "../analysis/escape-report.ts";
import { STACK_FRAME_WORDS, STACK_OBJECTS_MAX, STACK_OBJECT_SLOTS, stackLayoutPlan } from "../verification/mir-cert-verify.gen.ts";
import { classSlotReps, objectFieldSlot } from "../ir/object-layout.ts";
import { OP_ALLOC_STACK, OP_CLASS_NEW, OP_OBJ_NEW, OP_FIELD_GET, OP_FIELD_SET, T_BR, T_RETURN, T_SWITCH, T_THROW, VK_INST, opInfo } from "../ir/ops.ts";
import type { ProgramView } from "../ir/program-view.ts";

/**
 * Rewrites the eligible class.new / obj.new of the instance to alloc.stack; returns how many. `fates` (escape report) is
 * told why each one that stays stays on the heap; it never changes a decision.
 */
export function stackAllocate(view: ProgramView, inst: MirInstance, fates?: AllocationFates, summary?: EscapeSummary): number {
  const body = inst.func.body;
  const keep = (i: number, why: HeapWhy): void => { if (fates !== undefined && body.result(i) >= 0) fates.keptOnHeap(body.result(i), why); };
  if (inst.func.kind === FK_INIT) {
    if (fates !== undefined) for (const b of body.blockOrder()) for (const i of body.instsOf(b)) {
      if (body.op(i) === OP_OBJ_NEW || body.op(i) === OP_CLASS_NEW) keep(i, { reason: "not-eligible", detail: "module-init" });
    }
    return 0;
  }
  const escapes = fates === undefined ? undefined : new Map<number, EscapeWhy>();
  const confined = confinedAllocations(view, inst, escapes, summary);
  let count = 0;
  let words = 0; // header word + slots of the objects placed so far (the certificate's stackFrameWords)
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      const shape = body.op(i) === OP_OBJ_NEW;
      if (!shape && body.op(i) !== OP_CLASS_NEW) continue;
      if (count >= STACK_OBJECTS_MAX) {
        if (fates === undefined) return count;
        keep(i, { reason: "cap-exceeded", cap: "STACK_OBJECTS_MAX", limit: STACK_OBJECTS_MAX, need: count + 1 });
        continue;
      }
      let slots: number;
      let complete: boolean;
      if (shape) {
        const layout = inst.module.shapes[body.fixOperand(i, 0)];
        if (layout === undefined) { keep(i, { reason: "not-eligible", detail: "unknown-layout" }); continue; }
        slots = objectFieldSlot(layout.names.length);
        complete = true; // M1 only interns explicit initialized keys. The planner checks arity.
      } else {
        const cls = view.classInfo(view.canonical(inst.module.def(body.a(i))));
        if (cls === undefined) { keep(i, { reason: "not-eligible", detail: "unknown-layout" }); continue; }
        complete = !cls.fields.some((f) => f.inherited !== undefined);
        slots = classSlotReps(view, cls).length;
      }
      const isConfined = confined.has(body.result(i));
      const tag = stackLayoutPlan(shape, complete, isConfined, slots, shape ? body.listOperands(i).length : 0);
      if (tag < 0 || words + 1 + slots > STACK_FRAME_WORDS) {
        // The label names the first input the generated plan rejects on; the plan alone decided.
        if (fates !== undefined) {
          keep(i, !complete ? { reason: "not-eligible", detail: "inherited-fields" }
            : !isConfined ? escapes!.get(body.result(i)) ?? { reason: "escapes", via: "operand" }
            : slots > STACK_OBJECT_SLOTS ? { reason: "cap-exceeded", cap: "STACK_OBJECT_SLOTS", limit: STACK_OBJECT_SLOTS, need: slots }
            : tag < 0 ? { reason: "not-eligible", detail: "layout-plan" }
            : { reason: "cap-exceeded", cap: "STACK_FRAME_WORDS", limit: STACK_FRAME_WORDS, need: words + 1 + slots });
        }
        continue;
      }
      // Keep obj.new's list visible to valueOperands, flattenAliases and rep
      // legalization until the initializer values are boxed and sealed.
      body.setOp(i, shape ? OP_OBJ_NEW : OP_ALLOC_STACK, tag);
      if (!shape) body.setB(i, slots);
      fates?.placedOnStack(body.result(i));
      count++;
      words += 1 + slots;
    }
  }
  return count;
}

/** A proposal for the generated replayStack checker. After a definition,
 * admit a join only when every predecessor is already in this visit and
 * none is an unwind edge. Rank zero starts a new visit, -1 is outside. */
export function stackRanks(body: MirBody): (origin: number, block: number) => number {
  let cfg: CfgInfo | undefined;
  const regions = new Map<number, Map<number, number>>();
  return (origin, block) => {
    let ranks = regions.get(origin);
    if (ranks === undefined) {
      cfg ??= computeCfg(body);
      ranks = new Map<number, number>();
      ranks.set(origin, 0);
      for (let n = 0; n < cfg.rpo.length; n++) {
        const dest = cfg.rpo[n]!;
        if (dest === origin || dest === body.entryBlock) continue;
        const preds = cfg.preds.get(dest);
        if (preds === undefined || preds.length === 0) continue;
        let forward = true;
        for (const pred of preds) {
          if (!ranks.has(pred) || body.unwindBlock(pred) === dest) { forward = false; break; }
        }
        if (forward) ranks.set(dest, n + 1);
      }
      regions.set(origin, ranks);
    }
    return ranks.get(block) ?? -1;
  };
}

/**
 * The class.new / obj.new results whose every use is the object operand (ordinal 0) of a field.get / field.set or a certified direct argument. `why`
 * (escape report) receives the first use that disqualified each other one.
 */
function confinedAllocations(view: ProgramView, inst: MirInstance, why?: Map<number, EscapeWhy>, summary?: EscapeSummary): Set<number> {
  const body = inst.func.body;
  const rank = stackRanks(body);
  const candidates = new Set<number>();
  const escaped = new Set<number>();
  const escape = (v: number, label: () => EscapeWhy | undefined): void => {
    escaped.add(v);
    if (why !== undefined && !why.has(v)) why.set(v, label() ?? { reason: "escapes", via: "operand", op: opInfo(body.op(body.valueDef(v))).name });
  };
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      if ((body.op(i) === OP_CLASS_NEW || body.op(i) === OP_OBJ_NEW) && body.result(i) >= 0) candidates.add(body.result(i));
      const object = body.op(i) === OP_FIELD_GET || body.op(i) === OP_FIELD_SET;
      body.valueOperands(i).forEach((v, k) => {
        if (body.valueKind(v) !== VK_INST) return;
        const d = body.valueDef(v);
        if (body.op(d) !== OP_CLASS_NEW && body.op(d) !== OP_OBJ_NEW) return;
        const local = k === 0 && (body.op(d) === OP_OBJ_NEW ? shapeAccess(inst.module, body, i, body.fixOperand(d, 0)) : object);
        if (!local && (inst.func.coroStep || summary?.use(inst.func, i, k) !== BORROW)) {
          escape(v, () => useEscape(view, inst.module, body, i, k) ?? { reason: "escapes", via: "operand", op: opInfo(body.op(i)).name });
          return;
        }
        const origin = body.instBlock(d);
        if (origin === b ? !candidates.has(v) : rank(origin, b) <= 0) escape(v, () => ({ reason: "escapes", via: "cross-iteration" }));
      });
    }
    const term = body.termOp(b);
    if (term === T_BR || term === T_SWITCH || term === T_THROW || term === T_RETURN) escape(body.resolve(body.termVal(b)), () => termEscape(term));
    for (const e of body.edges(b)) for (const a of e.args) escape(body.resolve(a), () => ({ reason: "escapes", via: "block-arg" }));
  }
  for (const v of escaped) candidates.delete(v);
  for (const v of candidates) if (body.valueKind(v) !== VK_INST) candidates.delete(v);
  return candidates;
}
