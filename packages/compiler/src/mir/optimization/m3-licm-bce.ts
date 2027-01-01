// The LICM half of pass 13 `m3-licm-bce` (release only): hoists loop-invariant pure instructions to a preheader.
// Natural loops, inner first (derived.ts computeLoops; irreducible regions are not reported). The preheader is the only predecessor of
// the header from outside and ends in JUMP; if there is none (several outside predecessors, or one ending in BR / SWITCH), one is made at
// the first hoist: same parameters as the header, all outside edges redirected to it, JUMP to the header with them, laid out just before
// it. Loops whose header is a handler block are skipped. Hoisted: instructions that do not throw and whose result depends only on operands
// (EFF_PURE plus typeof / truthy / strict.eq / str.cmp / instanceof), with all operands defined outside the loop or already hoisted;
// computing once more when the loop runs zero times has no observable effect. A narrow operation whose operand may be a Value gets a
// checked unbox after M4 and may throw (release-facts.ts), so it is not hoisted.
// The preheader has the header's unwindBlock: hoisting needs all outside predecessors to have the same unwindBlock as the header (so a
// reused or new preheader is inside the header's try).
// Class field reads (a prop.get that lands on a field, which M4 lowerProp turns into field.get; and field.get) are hoisted too: the object
// is a narrow reference defined outside the loop, and the loop has no instruction that may write a field of that name (same-name field
// writes; calls, sends, getters / setters, by-name tables, conversions that run user code, and primitives not marked fieldFree in
// registry-defs.ts FIELD_FREE). Reading a field of a reference object cannot fail, so one extra read for zero iterations is invisible.
// Checks that the first iteration must reach (tdz.check, convert.check to a class / number / boolean / string) are hoisted: the header
// has no side effects, every outside edge's constant comparison in the header enters the same in-loop block (guaranteedBody), the check is
// in that block with no side effect or other throwing instruction before it, and its operand is outside the loop. Iteration 0 does the
// same check at the same moment; once it succeeds, later iterations succeed too. That block must have the header's unwindBlock: with the
// loop body in a try and the header not, hoisting would carry an exception that belongs in the catch outside the try.
// BCE (INBOUNDS) is not done and has no Lean proof. Removing a check first needs a proof that no call, write or alias in the loop body
// shortens the array. There is also no consumer: arr.get always calls lith_cg_array_get for a REP_VALUE and the emitter does not accept an unchecked unbox.

import type { MirBody } from "../ir/body.ts";
import type { NaturalLoop } from "../analysis/derived.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import { canThrowAfterRepLegalize, type ProvenNarrow } from "../facts/release-facts.ts";
import type { ProgramView } from "../ir/program-view.ts";
import { computeCfg, computeLoops } from "../analysis/derived.ts";
import { foldCompare } from "./opt-rules.gen.ts";
import { CLS_BOOLEAN, CLS_NUMBER, CLS_STRING, classDefOf, classOf } from "../ir/type-class.ts";
import {
  EFF_CALL, EFF_PURE, EFF_THROWS, EFF_WRITE, OP_BOOL_NOT, OP_CONST_NUM, OP_CONVERT_CHECK, OP_CONVERT_COERCE, OP_FIELD_GET,
  OP_FIELD_SET, OP_GET_TABLE, OP_GLOBAL_GET, OP_GLOBAL_SET, OP_HAS_TABLE, OP_INSTANCEOF_VALUE, OP_INTRINSIC,
  OP_NUM_CMP, OP_SET_TABLE, OP_TDZ_CHECK, OP_TDZ_MARK, T_BR, T_JUMP,
  VALUE_READS, VK_BLOCK_PARAM, VK_INST, VK_PARAM, opInfo,
} from "../ir/ops.ts";
import { intrinsicInfo } from "../lowering/intrinsics.ts";
const EFFECT_MASK = EFF_WRITE | EFF_THROWS | EFF_CALL;

export function licm(body: MirBody, view: Pick<ProgramView, "types">, narrowOf: () => ProvenNarrow): number {
  const cfg = computeCfg(body);
  const loops = computeLoops(body, cfg);
  if (loops.length === 0) return 0;
  const narrow = narrowOf();
  const rpoPos = new Int32Array(body.blockCount).fill(-1);
  for (let k = 0; k < cfg.rpo.length; k++) rpoPos[cfg.rpo[k]!] = k;
  const handlers = body.handlerBlocks();
  // A new preheader is added to the enclosing outer loops (their hoisting tests "inside the loop" by the block set)
  const blocksOf = new Map<NaturalLoop, Set<number>>(loops.map((l) => [l, new Set(l.blocks)])); // detour-ok: mutable per-loop block set when preheaders split
  let moved = 0;
  for (const loop of loops) {
    if (loop.outsidePreds.length === 0 || handlers.has(loop.header)) continue;
    // The preheader takes the header's unwindBlock. Skipped when outside predecessors are not in the same try (the loop header is the first block of a try): an exception edge
    // on the preheader that the predecessors lack would give the handler a path around definitions in them and break dominance; without it the preheader is not in the header's try
    const u = body.unwindBlock(loop.header);
    if (loop.outsidePreds.some((p) => body.unwindBlock(p) !== u)) continue;
    const inside = blocksOf.get(loop)!;
    const only = loop.outsidePreds.length === 1 ? loop.outsidePreds[0]! : -1;
    let pre = only >= 0 && body.termOp(only) === T_JUMP ? only : -1;
    const preheader = (): number => {
      if (pre >= 0) return pre;
      pre = splitPreheader(body, loop.header, loop.outsidePreds);
      for (const [other, set] of blocksOf) if (other !== loop && set.has(loop.header)) set.add(pre);
      return pre;
    };
    // The defining block is looked up by value (hoisting changes instruction row numbers; the value's def is updated)
    const inLoop = (v: number): boolean => {
      const r = body.resolve(v);
      const kind = body.valueKind(r);
      if (kind === VK_PARAM) return false;
      if (kind === VK_BLOCK_PARAM) return inside.has(body.valueDef(r));
      if (kind === VK_INST) return inside.has(body.blockOf(body.valueDef(r)));
      return true;
    };
    const marked = new Set<number>(); // detour-ok: globals with tdz.mark inside this loop
    const written = new Set<number>(); // detour-ok: globals with global.set inside this loop
    // One slot may have several checks; reads may follow to the preheader only after all of them have been moved.
    const checks = new Map<number, number>(); // detour-ok: remaining tdz.check count per global inside this loop
    const fields = loopWrites(body, inside, marked, written, checks);
    const entryBody = guaranteedBody(body, view, loop, inside, narrow);
    const loopRpo = [...loop.blocks].sort((a, b) => rpoPos[a]! - rpoPos[b]!);
    for (const b of loopRpo) {
      let noPriorEffect = b === entryBody;
      for (const i of body.instsOf(b)) {
        const code = body.op(i);
        const info = opInfo(code);
        if (code === OP_TDZ_CHECK) {
          const g = body.a(i);
          if (noPriorEffect && fields !== "any" && !marked.has(g)) {
            checks.set(g, checks.get(g)! - 1);
            body.moveInstToEnd(i, preheader());
            moved++;
            continue;
          }
          noPriorEffect = false;
          continue;
        }
        // An explicit check can itself throw. Only primitive or nominal class checks that the first iteration must reach, in the same exception region with unchanged input, are moved.
        if (code === OP_CONVERT_CHECK) {
          if (noPriorEffect && !inLoop(body.a(i)) && narrow(body.result(i))) {
            const rt = body.valueType(body.result(i));
            const cls = classOf(view.types, rt);
            if (classDefOf(view.types, rt) !== undefined || cls === CLS_NUMBER || cls === CLS_BOOLEAN || cls === CLS_STRING) {
              body.moveInstToEnd(i, preheader());
              moved++;
              continue;
            }
          }
          noPriorEffect = false;
          continue;
        }
        let hoist = false;
        if (info.result && body.result(i) >= 0) {
          if (code === OP_FIELD_GET) {
            hoist = fields !== "any" && !fields.has(body.fixOperand(i, 1)) && narrow(body.a(i));
          } else if (code === OP_GLOBAL_GET) {
            const g = body.a(i);
            hoist = fields !== "any" && !written.has(g) && !marked.has(g) && !checks.get(g);
          } else {
            hoist = info.effect === EFF_PURE || VALUE_READS.has(code);
          }
        }
        if (hoist && !body.valueOperands(i).some(inLoop) && !canThrowAfterRepLegalize(view, body, i, narrow)) {
          body.moveInstToEnd(i, preheader());
          moved++;
          continue;
        }
        if (noPriorEffect && ((info.effect & EFFECT_MASK) !== 0 || canThrowAfterRepLegalize(view, body, i, narrow))) {
          noPriorEffect = false;
        }
      }
    }
  }
  return moved;
}

/**
 * The loop body block that iteration 0 certainly enters (header without side effects, every outside edge makes the header's constant
 * comparisons go to the same in-loop block, and that block has the header's unwindBlock); else -1.
 */
function guaranteedBody(
  body: MirBody, view: Pick<ProgramView, "types">, loop: NaturalLoop, inside: ReadonlySet<number>, narrow: ProvenNarrow,
): number {
  const h = loop.header;
  if (body.termOp(h) !== T_BR) return -1;
  for (const i of body.instsOf(h)) {
    if ((opInfo(body.op(i)).effect & EFFECT_MASK) !== 0 || canThrowAfterRepLegalize(view, body, i, narrow)) return -1;
  }
  let v = body.resolve(body.termVal(h));
  let negated = false;
  while (body.valueKind(v) === VK_INST && body.op(body.valueDef(v)) === OP_BOOL_NOT) {
    negated = !negated;
    v = body.resolve(body.a(body.valueDef(v)));
  }
  if (body.valueKind(v) !== VK_INST || body.op(body.valueDef(v)) !== OP_NUM_CMP) return -1;
  const cmp = body.valueDef(v);
  const sub = body.subop(cmp);
  const a = body.resolve(body.a(cmp));
  const b = body.resolve(body.b(cmp));
  const params = body.blockParams(h);
  const numVal = (x: number): number | undefined => {
    if (body.valueKind(x) !== VK_INST || body.op(body.valueDef(x)) !== OP_CONST_NUM) return undefined;
    const d = body.valueDef(x);
    return joinF64(body.a(d), body.b(d));
  };
  let pk = params.indexOf(a);
  let limit = numVal(b);
  let paramLeft = true;
  if (pk < 0 || limit === undefined) {
    pk = params.indexOf(b);
    limit = numVal(a);
    paramLeft = false;
  }
  if (pk < 0 || limit === undefined) return -1;
  const [tEdge, fEdge] = body.edges(h);
  if (tEdge === undefined || fEdge === undefined) return -1;
  let target = -1;
  for (const from of loop.outsidePreds) {
    for (const e of body.edges(from)) {
      if (e.target !== h) continue;
      const init = numVal(body.resolve(e.args[pk]!));
      if (init === undefined) return -1;
      const res = foldCompare(sub, paramLeft ? init : limit, paramLeft ? limit : init);
      if (res === undefined) return -1;
      const next = (negated ? !res : res) ? tEdge.target : fEdge.target;
      if (!inside.has(next) || (target >= 0 && target !== next)) return -1;
      target = next;
    }
  }
  // The preheader runs in the header's unwind region: a check from another region would change which handler catches it
  return target >= 0 && body.unwindBlock(target) === body.unwindBlock(h) ? target : -1;
}

/** Makes a preheader for header: all incoming edges from outside are redirected to it. Returns the new block. */
function splitPreheader(body: MirBody, header: number, outsidePreds: readonly number[]): number {
  const pre = body.newBlockLike(header);
  const params = body.blockParams(header).map((p) => body.newValue(VK_BLOCK_PARAM, body.valueType(p), pre, body.valueAux(p)));
  body.setBlockParams(pre, params);
  for (const from of outsidePreds) {
    body.setEdges(from, body.edges(from).map((e) => (e.target === header ? { target: pre, args: e.args } : e)));
  }
  body.setTerm(pre, T_JUMP, -1, body.encodeEdge({ target: header, args: params }), -1);
  return pre;
}

/**
 * The class field names the loop may write: those of its field writes; "any" if some instruction may write any field (or run user code).
 */
function loopWrites(
  body: MirBody, inside: ReadonlySet<number>, marked: Set<number>, written: Set<number>, checks: Map<number, number>,
): Set<number> | "any" {
  const out = new Set<number>();
  for (const b of inside) {
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      if (code === OP_GLOBAL_SET) written.add(body.a(i));
      if (code === OP_TDZ_MARK) marked.add(body.a(i));
      if (code === OP_TDZ_CHECK) checks.set(body.a(i), (checks.get(body.a(i)) ?? 0) + 1);
      if (code === OP_FIELD_SET) out.add(body.fixOperand(i, 1));
      if (code === OP_SET_TABLE || code === OP_GET_TABLE || code === OP_HAS_TABLE || code === OP_INSTANCEOF_VALUE || code === OP_CONVERT_COERCE) return "any";
      const effect = opInfo(code).effect;
      // Other writes (locals, capture boxes, environment, globals, array elements, coroutine frames) do not touch class fields
      if (code === OP_INTRINSIC ? !fieldSafeIntrinsic(body.a(i)) : (effect & EFF_CALL) !== 0) return "any";
    }
  }
  return out;
}

/** A primitive that writes no class field and runs no user code (the fieldFree flag of its registry entry). */
function fieldSafeIntrinsic(id: number): boolean {
  return intrinsicInfo(id)?.reg?.fieldFree === true;
}
