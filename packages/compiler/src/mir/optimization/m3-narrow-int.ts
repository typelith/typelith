import { numericSemantics } from "../../util/numeric-semantics.ts";
import { indexIncomingEdges } from "../analysis/derived.ts";
// Pass 12 `m3-narrow-int` (release only): integer range analysis that turns number values proven to be "always an integer in [-2^53, 2^53]"
// into MTY_INT (i64 representation).
//
// - Lattice: each value is [lo, hi] (integer, finite, not -0 / NaN); TOP = unknown (maybe a fraction, NaN, -0 or beyond ±2^53). Sources:
//   integer constants, bit operations (always int32, `>>>` uint32, narrowed by constant shifts / non-negative masks), `arr.len`, machine
//   i32; `+ - *` when both sides are integers and the result bound does not exceed 2^53 (f64 integer arithmetic is exact there, so i64 is
//   bit for bit the same); `*` also must not produce -0 (0 times a negative); `%` needs a non-negative dividend and a divisor of at least 1
//   (no -0, no division by 0); negation must exclude 0. A block parameter is the union of its incoming arguments; handler block parameters are TOP.
// - Branch narrowing: when a block has one predecessor ending in `BR(num.cmp)`, in the block (and its dominator subtree) one side of the
//   comparison is narrowed by the bound of the other (on the true edge of `i < n`, i ≤ n.hi - 1; on the false edge i ≥ n.lo, ...); edge
//   arguments take the narrowing of the predecessor block. A loop `for (i = 0; i < n; i++)` gets [0, n.hi] this way. The condition of the
//   edge from the immediate dominator also applies when the predecessors are that dominator plus blocks it dominates (inner loop header: the
//   BR of the outer header jumps straight in, the rest are back edges): every arrival passed the last execution of the dominator through
//   this edge (back edges are reachable only through the block), and the values in the condition were not redefined since.
// - Field reads: `fieldRange(i)` gives the integer range of all writes of the field read by field.get i (M2 ClosedWorldPlan.fieldIntRange).
// - `x ± 1` (a loop counter `i++`) does not escape when x can reach ±2^53: f64 2^53 + 1 rounds back to 2^53, so the result is a clamped
//   x ± 1; the instruction gets F_SAT53 and is clamped at emission (a counter stays integer even with an unknown bound such as a parameter or field).
// - Fixpoint: iterate in reverse post-order; after a block parameter grows WIDEN_AFTER times, the growing end goes straight to ±2^53 (beyond
//   is TOP), so it terminates; then two rounds without widening (narrowing) bring widened bounds back to the branch bounds.
// - Rewrite: proven `num.binop` / `num.unop` / block parameters become MTY_INT, and so do their integer constant operands (the 1 of
//   `i + 1`, the 64 of `i < 64`); uses that do not take the integer representation (calls, field writes, string concatenation, ...) get a
//   `convert.widen(v → number)` in front, which m4-legalize-rep turns back into f64. M4 / M5 emit `add nsw i64` / `icmp` / bit operations
//   on the low 32 bits directly by representation (m4-legalize-rep.ts numOperands).
// - Values already MTY_INT (proven in a callee and inlined) stay: when the analysis is unsure they take [-2^53, 2^53] (the earlier proof holds).

import type { MirBody } from "../ir/body.ts";
import { computeCfg, dominates } from "../analysis/derived.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import {
  BOP_ADD, BOP_BIT_OR, BOP_GE, BOP_GT, BOP_LE, BOP_LT, BOP_MOD, BOP_MUL, BOP_SUB, BOP_USHR,
  UOP_BIT_NOT, UOP_NEG,
} from "../../hir/schema.ts";
import {
  F_SAT53, MTY_INT, MTY_NUMBER, OP_ARR_GET, OP_ARR_LEN, OP_ARR_SET, OP_BOOL_NOT, OP_CONST_I32, OP_CONST_NUM, OP_CONVERT_CHECK, OP_CONVERT_WIDEN, OP_FIELD_GET, OP_INTRINSIC,
  OP_NUM_BINOP, OP_NUM_CMP, OP_NUM_UNOP, OP_STRICT_EQ, OP_TRUTHY, REP_F64, REP_I32, REP_U32, SLOT_VAL, T_BR, VK_BLOCK_PARAM, VK_INST, VK_PARAM, packWord0,
} from "../ir/ops.ts";
import { SCALAR_OPS } from "../../hir/intrinsics/registry-defs.ts";
import { TY_NUMBER } from "../../hir/types/types.ts";
import { intLoadRange, intrinsicInfo, isIndexParam, isIntStoreValue } from "../lowering/intrinsics.ts";
import type { ProgramView } from "../ir/program-view.ts";
import { CLS_NUMBER, classOf, repOfType } from "../ir/type-class.ts";
import { INT_LIMIT, SAFE_INT, type IntRange, binopRange, clampedRange, exactRange, saturatedRange, unopRange } from "./opt-rules.gen.ts";

/**
 * Bound of ordinary operation results (opt-rules.gen.ts SAFE_INT = 2^53 - 1): interval arithmetic itself is f64, and a sum / product whose
 * exact value exceeds 2^53 may round to exactly 2^53 (2^53 + 1 -> 2^53), so only results strictly below 2^53 are accepted (an exact value ≥ 2^53 always computes to ≥ 2^53). Exactly ±2^53 (INT_LIMIT)
 * arises only from clamped `x ± 1` (saturatedRange) and widening.
 */
const I32_MIN = -(2 ** 31);
const I32_MAX = 2 ** 31 - 1;
const U32_MAX = 2 ** 32 - 1;
/** Widen after a block parameter has grown this many times. */
const WIDEN_AFTER = 2;
/** Iteration limit (beyond it the function is given up and not rewritten). */
const MAX_ROUNDS = 64;

/** An integer range; null = TOP. */
type Fact = IntRange | null;

const I32_RANGE: IntRange = { lo: I32_MIN, hi: I32_MAX };
const U32_RANGE: IntRange = { lo: 0, hi: U32_MAX };
const INT_RANGE: IntRange = { lo: -INT_LIMIT, hi: INT_LIMIT };
const INDEX_RANGE: IntRange = { lo: 0, hi: SAFE_INT };

/** Opcodes that take MTY_INT operands directly when their result is integer; other uses get a convert.widen in front. */
const INT_AWARE: ReadonlySet<number> = new Set([
  OP_NUM_BINOP, OP_NUM_UNOP, OP_NUM_CMP, OP_STRICT_EQ, OP_TRUTHY, OP_CONVERT_WIDEN, OP_ARR_GET, OP_ARR_SET,
]);

/** Index arguments of primitives (ST_INDEX, IntrinsicInfo.index): the integer representation is passed as i64 directly. */
function indexOperand(body: MirBody, i: number, k: number): boolean {
  if (body.op(i) !== OP_INTRINSIC) return false;
  const info = intrinsicInfo(body.a(i));
  return info !== undefined && isIndexParam(info, k);
}

/** Values written by integer-element byte stores (ByteElem): the integer representation is passed as i64, and emission takes the low bits. */
function intStoreOperand(body: MirBody, i: number, k: number): boolean {
  if (body.op(i) !== OP_INTRINSIC) return false;
  const info = intrinsicInfo(body.a(i));
  return info !== undefined && isIntStoreValue(info, k);
}

/** Range of an integer-element byte load (ByteElem); undefined otherwise. The result may become MTY_INT (emission extends the bits without going through double). */
function intLoad(body: MirBody, i: number): IntRange | undefined {
  if (body.op(i) !== OP_INTRINSIC) return undefined;
  const info = intrinsicInfo(body.a(i));
  return info === undefined ? undefined : intLoadRange(info);
}

/** A primitive whose result is an index (ST_INDEX, such as bytes.len): an integer in [0, 2^53), may become MTY_INT. */
function indexResult(body: MirBody, i: number): boolean {
  return body.op(i) === OP_INTRINSIC && intrinsicInfo(body.a(i))?.indexResult === true;
}

/** Rounding primitives that return an integer argument unchanged (f64.floor / Ceil / Trunc / Nearest, ScalarOp.keepsIntegers). */
function keepsIntegers(body: MirBody, i: number): boolean {
  if (body.op(i) !== OP_INTRINSIC) return false;
  const op = intrinsicInfo(body.a(i))?.reg?.op ?? -1;
  return op >= 0 && SCALAR_OPS[op]!.keepsIntegers;
}

/**
 * Instructions whose result is their integer argument: rounding primitives, and convert.widen / convert.check with number (left by inlining
 * at return values and locals; the argument is already a number). The result follows the argument (same block; aliased to it after the change).
 */
function passthrough(body: MirBody, types: Pick<ProgramView, "types">["types"], i: number): boolean {
  if (keepsIntegers(body, i)) return true;
  const code = body.op(i);
  if (code !== OP_CONVERT_WIDEN && code !== OP_CONVERT_CHECK) return false;
  const x = body.resolve(body.a(i));
  const t = body.valueType(x);
  // The result must be the full number (a convert.check to a number literal type can fail)
  const r = body.valueType(body.result(i));
  const plain = r === MTY_NUMBER || (r > 0 && types.getType(r)?.tag === TY_NUMBER);
  return plain && classOf(types, t) === CLS_NUMBER && (t === MTY_INT || repOfType(types, t) === REP_F64);
}

// opt-rules.gen.ts exactRange (BitAndOptRules.lean exactRange_exact / _add / _sub).
function range(lo: number, hi: number): Fact {
  return exactRange(lo, hi) ? { lo, hi } : null;
}

/** Ranges whose bounds may be exactly ±2^53 (clamping and widening). */
// opt-rules.gen.ts clampedRange (BitAndOptRules.lean clampedRange_step).
function wideRange(lo: number, hi: number): Fact {
  return clampedRange(lo, hi) ? { lo, hi } : null;
}

/** A branch condition: `a OP b` holds in the block. */
interface Cond { readonly a: number; readonly b: number; readonly op: number }

/** Chain of dominating branch conditions per value (maintained by push/pop on the dominator-tree DFS, avoiding O(D^2) array copies and scans of unrelated conditions). */
interface ValCondLink {
  readonly op: number;
  readonly other: number;
  readonly prev: ValCondLink | undefined;
}

const NEGATE: ReadonlyMap<number, number> = new Map([[BOP_LT, BOP_GE], [BOP_LE, BOP_GT], [BOP_GT, BOP_LE], [BOP_GE, BOP_LT]]);
const SWAP: ReadonlyMap<number, number> = new Map([[BOP_LT, BOP_GT], [BOP_LE, BOP_GE], [BOP_GT, BOP_LT], [BOP_GE, BOP_LE]]);

export function narrowInts(body: MirBody, view: Pick<ProgramView, "types" | "target">, fieldRange?: (get: number) => IntRange | undefined): number {
  // Both interval arithmetic and SAT53 require the binary64 proof domain.
  if (!numericSemantics(view.target).supportsProvedIntNarrowing) return 0;
  const types = view.types;
  const cfg = computeCfg(body);
  const handlers = body.handlerBlocks();
  const candidates = candidatesOf(body, types, cfg.rpo, handlers);
  if (candidates.values.length === 0) return 0;
  const facts = new Map<number, Fact>();

  // The comparisons holding in each block: walking the dominator tree, maintain the live condition chain per compared value by push/pop, and record chain heads only for operands the block uses.
  const domKids = new Map<number, number[]>(); // detour-ok: local dominator-tree children for push/pop condition walk
  for (const b of cfg.rpo) {
    const up = cfg.idom.get(b);
    if (up === undefined || up === b) continue;
    let list = domKids.get(up);
    if (list === undefined) { list = []; domKids.set(up, list); }
    list.push(b);
  }
  const condsAt = new Map<number, Map<number, ValCondLink>>(); // detour-ok: block -> (value -> dominating condition chain head)
  const active = new Map<number, ValCondLink>(); // detour-ok: incremental push/pop condition stack during dominator DFS
  const setActive = (v: number, link: ValCondLink | undefined): void => {
    if (link === undefined) active.delete(v);
    else active.set(v, link);
  };
  interface CondUndo {
    readonly block: number;
    entered: boolean;
    ra: number;
    prevA: ValCondLink | undefined;
    rb: number;
    prevB: ValCondLink | undefined;
  }
  const dfs: CondUndo[] = cfg.rpo.length > 0
    ? [{ block: cfg.rpo[0]!, entered: false, ra: -1, prevA: undefined, rb: -1, prevB: undefined }]
    : [];
  while (dfs.length > 0) {
    const frame = dfs[dfs.length - 1]!;
    if (frame.entered) {
      if (frame.ra >= 0) setActive(frame.ra, frame.prevA);
      if (frame.rb >= 0) setActive(frame.rb, frame.prevB);
      dfs.pop();
      continue;
    }
    frame.entered = true;
    const b = frame.block;
    const up = cfg.idom.get(b);
    const preds = cfg.preds.get(b) ?? [];
    let p = preds.length === 1 ? preds[0]! : -1;
    if (p < 0 && up !== undefined && up !== b && preds.includes(up) && preds.every((q) => q === up || dominates(cfg, b, q))) p = up;
    const c = p >= 0 && !handlers.has(b) ? edgeCond(body, p, b) : undefined;
    if (c !== undefined && SWAP.has(c.op)) {
      const ra = body.resolve(c.a);
      const rb = body.resolve(c.b);
      frame.ra = ra;
      frame.prevA = active.get(ra);
      active.set(ra, { op: c.op, other: rb, prev: frame.prevA });
      const swapOp = SWAP.get(c.op);
      if (rb !== ra && swapOp !== undefined) {
        frame.rb = rb;
        frame.prevB = active.get(rb);
        active.set(rb, { op: swapOp, other: ra, prev: frame.prevB });
      }
    }
    if (active.size > 0) {
      let local: Map<number, ValCondLink> | undefined;
      const recordUse = (raw: number): void => {
        const v = body.resolve(raw);
        const link = active.get(v);
        if (link === undefined) return;
        if (local === undefined) {
          local = new Map<number, ValCondLink>(); // detour-ok: per-block slice of active value conditions
          condsAt.set(b, local);
        }
        if (!local.has(v)) local.set(v, link);
      };
      for (const i of body.instsOf(b)) {
        body.forEachSlot(i, (kind, pos) => {
          if (kind === SLOT_VAL) recordUse(body.readSlot(i, pos));
        });
      }
      for (const e of body.edges(b)) for (const a of e.args) recordUse(a);
    }
    const kids = domKids.get(b);
    if (kids !== undefined) {
      for (let k = kids.length - 1; k >= 0; k--) {
        dfs.push({ block: kids[k]!, entered: false, ra: -1, prevA: undefined, rb: -1, prevB: undefined });
      }
    }
  }

  const isInt = (v: number): boolean => body.valueType(v) === MTY_INT;
  /** Range of a value (without branch narrowing); undefined = not computed yet (bottom). */
  const base = (v0: number): Fact | undefined => {
    const v = body.resolve(v0);
    const kind = body.valueKind(v);
    if (kind === VK_INST) {
      const i = body.valueDef(v);
      const code = i >= 0 ? body.op(i) : -1;
      if (code === OP_CONST_NUM) {
        const c = joinF64(body.a(i), body.b(i));
        return Number.isInteger(c) && !Object.is(c, -0) ? wideRange(c, c) : null;
      }
      if (code === OP_CONST_I32) return range(body.a(i), body.a(i));
    }
    // Instruction results and block parameters are bottom until computed (arguments on back edges are not defined in the first round)
    if (kind === VK_INST || kind === VK_BLOCK_PARAM) return facts.get(v);
    if (kind === VK_PARAM) return typeFact(v);
    return null;
  };
  const typeFact = (v: number): Fact => {
    if (isInt(v)) return INT_RANGE;
    const rep = repOfType(types, body.valueType(v));
    return rep === REP_U32 ? U32_RANGE : rep === REP_I32 ? I32_RANGE : null;
  };
  /** Range when v is used in block b (plus the comparisons holding in b). */
  const at = (v0: number, b: number): Fact | undefined => {
    const v = body.resolve(v0);
    const r = base(v);
    if (r === undefined || r === null) return r;
    let cur = condsAt.get(b)?.get(v);
    if (cur === undefined) return r;
    let lo = r.lo;
    let hi = r.hi;
    for (; cur !== undefined; cur = cur.prev) {
      const o = base(cur.other);
      if (o === undefined || o === null) continue;
      const op = cur.op;
      if (op === BOP_LT) hi = Math.min(hi, o.hi - 1);
      else if (op === BOP_LE) hi = Math.min(hi, o.hi);
      else if (op === BOP_GT) lo = Math.max(lo, o.lo + 1);
      else if (op === BOP_GE) lo = Math.max(lo, o.lo);
    }
    // Infeasible path (lo > hi): no narrowing
    return lo <= hi ? { lo, hi } : r;
  };

  /** The `x ± 1` whose result must be clamped (as of the last round). */
  const sat = new Set<number>();
  const evalInst = (i: number, b: number): Fact | undefined => {
    const r = body.result(i);
    const code = body.op(i);
    let out: Fact | undefined;
    if (code === OP_NUM_BINOP) {
      const x = at(body.a(i), b);
      const y = at(body.b(i), b);
      out = x === undefined || y === undefined ? undefined : binopRange(body.subop(i), x ?? undefined, y ?? undefined) ?? null;
      // `x ± 1` past ±2^53 is clamped by f64 rounding (F_SAT53)
      const s = out === null && x != null && y != null ? saturatedRange(body.subop(i), x, y) ?? null : null;
      if (s !== null) { out = s; sat.add(i); } else sat.delete(i);
    }
    else if (code === OP_NUM_UNOP) {
      const x = at(body.a(i), b);
      out = x === undefined ? undefined : unopRange(body.subop(i), x ?? undefined) ?? null;
    }
    else if (code === OP_ARR_LEN) out = U32_RANGE;
    else if (indexResult(body, i)) out = INDEX_RANGE;
    else if (intLoad(body, i) !== undefined) out = intLoad(body, i);
    else if (keepsIntegers(body, i)) out = at(body.listOperands(i)[0]!, b);
    else if (code === OP_CONST_NUM || code === OP_CONST_I32) out = base(r);
    else if ((code === OP_CONVERT_WIDEN || code === OP_CONVERT_CHECK) && classOf(types, body.valueType(r)) === CLS_NUMBER) out = at(body.a(i), b);
    else if (code === OP_FIELD_GET) out = fieldRange?.(i) ?? typeFact(r);
    else out = typeFact(r);
    if (out === null && isInt(r)) return INT_RANGE;
    return out;
  };

  // Incoming edges: target block -> [predecessor, argument]
  const incoming = indexIncomingEdges(body, cfg.rpo);
  const grown = new Map<number, number>();
  const round = (widen: boolean): boolean => {
    let changed = false;
    const set = (v: number, f: Fact | undefined): void => {
      if (f === undefined) return;
      const old = facts.get(v);
      if (old !== undefined && same(old, f)) return;
      facts.set(v, f);
      changed = true;
    };
    for (const b of cfg.rpo) {
      const params = body.blockParams(b);
      params.forEach((p, k) => {
        if (handlers.has(b) || b === body.entryBlock) { set(p, isInt(p) ? INT_RANGE : null); return; }
        let joined: Fact | undefined;
        for (const e of incoming.get(b) ?? []) {
          const f = at(e.args[k]!, e.from);
          if (f === undefined) continue;
          joined = join(joined, f);
        }
        if (joined === undefined) return;
        const old = facts.get(p);
        // Ascending phase joins with the old value (monotone); the narrowing phase takes the new value
        let f: Fact = widen && old !== undefined ? join(old, joined) : joined;
        if (widen && old !== undefined && old !== null && f !== null && !same(old, f)) {
          const n = (grown.get(p) ?? 0) + 1;
          grown.set(p, n);
          if (n > WIDEN_AFTER) f = wideRange(f.lo < old.lo ? -INT_LIMIT : f.lo, f.hi > old.hi ? INT_LIMIT : f.hi);
        }
        if (f === null && isInt(p)) f = INT_RANGE;
        set(p, f);
      });
      for (const i of body.instsOf(b)) {
        const r = body.result(i);
        if (r >= 0) set(r, evalInst(i, b));
      }
    }
    return changed;
  };
  // Without a back edge reverse postorder computes every value after all that it is computed from: one round is the fixpoint
  const order = new Map(cfg.rpo.map((b, k) => [b, k] as const));
  if (cfg.rpo.every((b) => (cfg.preds.get(b) ?? []).every((p) => (order.get(p) ?? -1) < order.get(b)!))) round(true);
  else {
    let rounds = 0;
    while (round(true)) if (++rounds > MAX_ROUNDS) return 0;
    // narrowing: two more rounds without widening from the post-fixpoint (monotonically decreasing, still a post-fixpoint)
    round(false);
    round(false);
  }

  return rewrite(body, types, cfg.rpo, facts, candidates, sat);
}

/** Holds a number as f64: what may change its representation. */
function isF64Number(body: MirBody, types: Pick<ProgramView, "types">["types"], v: number): boolean {
  return body.valueType(v) !== MTY_INT && repOfType(types, body.valueType(v)) === REP_F64 && classOf(types, body.valueType(v)) === CLS_NUMBER;
}

/** The values that become MTY_INT if proven integers, and the passthrough instructions among their definitions. */
interface Candidates {
  readonly values: readonly number[];
  /** Instruction -> the type of its result, to restore it (the result of convert.check must match the check target). */
  readonly throughs: ReadonlyMap<number, number>;
}

function candidatesOf(
  body: MirBody, types: Pick<ProgramView, "types">["types"], rpo: readonly number[], handlers: ReadonlySet<number>,
): Candidates {
  const values: number[] = [];
  const throughs = new Map<number, number>();
  for (const b of rpo) {
    if (!handlers.has(b) && b !== body.entryBlock) for (const p of body.blockParams(b)) if (isF64Number(body, types, p)) values.push(p);
    for (const i of body.instsOf(b)) {
      const r = body.result(i);
      const code = body.op(i);
      const through = passthrough(body, types, i);
      const intOp = code === OP_NUM_BINOP || code === OP_NUM_UNOP || code === OP_ARR_LEN || indexResult(body, i) || intLoad(body, i) !== undefined || through;
      if (r >= 0 && intOp && isF64Number(body, types, r)) {
        values.push(r);
        if (through) throughs.set(i, body.valueType(r));
      }
    }
  }
  return { values, throughs };
}

/** The comparison that holds in b when predecessor p ends in `BR(num.cmp)` and b is one of its branch targets. */
function edgeCond(body: MirBody, p: number, b: number): Cond | undefined {
  if (body.termOp(p) !== T_BR) return undefined;
  const [t, f] = body.edges(p);
  if (t === undefined || f === undefined || t.target === f.target) return undefined;
  let truth = t.target === b;
  let v = body.resolve(body.termVal(p));
  for (;;) {
    if (body.valueKind(v) !== VK_INST) return undefined;
    const i = body.valueDef(v);
    if (body.op(i) === OP_BOOL_NOT) { truth = !truth; v = body.resolve(body.a(i)); continue; }
    if (body.op(i) !== OP_NUM_CMP) return undefined;
    const op = truth ? body.subop(i) : NEGATE.get(body.subop(i));
    return op === undefined ? undefined : { a: body.a(i), b: body.b(i), op };
  }
}

function same(a: Fact, b: Fact): boolean {
  return a === null ? b === null : b !== null && a.lo === b.lo && a.hi === b.hi;
}

function join(a: Fact | undefined, b: Fact): Fact {
  if (a === undefined) return b;
  if (a === null || b === null) return null;
  return { lo: Math.min(a.lo, b.lo), hi: Math.max(a.hi, b.hi) };
}

/** Rewrite: proven values become MTY_INT, constant operands of integer operations follow, uses that do not take the integer representation get convert.widen. Returns the number of changed values. */
function rewrite(
  body: MirBody, types: Pick<ProgramView, "types">["types"], rpo: readonly number[], facts: ReadonlyMap<number, Fact>,
  { values, throughs }: Candidates, sat: ReadonlySet<number>,
): number {
  const proven = (v: number): boolean => {
    const f = facts.get(body.resolve(v));
    return f !== undefined && f !== null;
  };
  const numberF64 = (v: number): boolean => isF64Number(body, types, v);
  const retyped = new Set(values.filter(proven));
  for (const v of unprofitable(body, types, retyped, isConstIntOf(body, types, facts, numberF64), sat)) retyped.delete(v);
  if (retyped.size === 0) return 0;
  for (const v of retyped) {
    body.setValueType(v, MTY_INT);
    const i = body.valueKind(v) === VK_INST ? body.valueDef(v) : -1;
    if (i >= 0 && sat.has(i)) body.setFlags(i, body.flags(i) | F_SAT53);
  }
  // passthrough instructions: an integer argument is the result; if the argument stays f64 (it is not in the changed block), so does the result
  for (const v of retyped) {
    const i = body.valueKind(v) === VK_INST ? body.valueDef(v) : -1;
    const original = throughs.get(i);
    if (original === undefined) continue;
    const x = body.resolve(body.valueOperands(i)[0]!);
    if (body.valueType(x) !== MTY_INT) { body.setValueType(v, original); continue; }
    body.makeAlias(v, x);
    body.removeInst(i);
  }
  // Block parameter arguments and constant operands of integer operations
  const isConstInt = isConstIntOf(body, types, facts, numberF64);
  const consts = new Set<number>();
  for (const b of rpo) {
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      const ops = body.valueOperands(i);
      const intResult = (code === OP_NUM_BINOP || code === OP_NUM_UNOP) && body.valueType(body.result(i)) === MTY_INT;
      const intCmp = code === OP_NUM_CMP && ops.every((v) => body.valueType(body.resolve(v)) === MTY_INT || isConstInt(v)) &&
        ops.some((v) => body.valueType(body.resolve(v)) === MTY_INT);
      if (intResult || intCmp) for (const v of ops) if (isConstInt(v)) consts.add(body.resolve(v));
    }
    for (const e of body.edges(b)) {
      const params = body.blockParams(e.target);
      e.args.forEach((a, k) => { if (body.valueType(params[k]!) === MTY_INT && isConstInt(a)) consts.add(body.resolve(a)); });
    }
  }
  for (const c of consts) body.setValueType(c, MTY_INT);
  // Uses that do not take the integer representation
  for (const b of body.blockOrder()) {
    for (const i of body.instsOf(b)) {
      if (INT_AWARE.has(body.op(i))) continue;
      let k = -1;
      body.forEachSlot(i, (kind, pos) => {
        if (kind !== SLOT_VAL) return;
        k++;
        if (indexOperand(body, i, k) || intStoreOperand(body, i, k)) return;
        const v = body.resolve(body.readSlot(i, pos));
        if (body.valueType(v) !== MTY_INT) return;
        const w = body.newValue(VK_INST, MTY_NUMBER, -1);
        body.insertInstBefore(b, i, packWord0(OP_CONVERT_WIDEN), w, v, MTY_NUMBER, body.instSites.get(i));
        body.writeSlot(i, pos, w);
      });
    }
  }
  return retyped.size;
}

/**
 * f64 values that are integers without computing (they may become MTY_INT along with integer operations): proven integer constants, and
 * machine i32 used as number (the convert of an i32 field or parameter: rep.conv in M4, a sign extension once MTY_INT).
 */
function isConstIntOf(
  body: MirBody, types: Pick<ProgramView, "types">["types"], facts: ReadonlyMap<number, Fact>, numberF64: (v: number) => boolean,
): (v: number) => boolean {
  return (v) => {
    const r = body.resolve(v);
    if (body.valueKind(r) !== VK_INST || !numberF64(r)) return false;
    const d = body.valueDef(r);
    const code = body.op(d);
    if (code === OP_CONVERT_CHECK || code === OP_CONVERT_WIDEN) {
      const rep = repOfType(types, body.valueType(body.resolve(body.a(d))));
      return rep === REP_I32 || rep === REP_U32;
    }
    const f = facts.get(r);
    return code === OP_CONST_NUM && f !== undefined && f !== null;
  };
}

const ARITH: ReadonlySet<number> = new Set([BOP_ADD, BOP_SUB, BOP_MUL, BOP_MOD]);

/** Gain weights: operands of bit operations (low 32 bits instead of ToInt32), array indices (one unsigned compare instead of rounding and compare), `%` (srem instead of fmod dispatch). */
const GAIN_BITWISE = 4;
const GAIN_INDEX = 3;
const GAIN_MOD = 4;
/** Costs: each use that converts back to f64 (sitofp), each `x ± 1` to clamp (smin + smax). */
const COST_F64_USE = 1;
const COST_SAT = 2;

/**
 * Candidates not worth changing (returns the values to withdraw). Candidates are grouped into connected blocks of values that flow into each
 * other without conversion once changed (integer arithmetic results and their integer operands, block parameters and their arguments); values
 * already MTY_INT (changed in a callee) pin their block. Each block is scored by its uses: bit operands, array indices and `%` add, conversions
 * back to f64 and clamps subtract; blocks scoring at most 0 stay f64 (a loop counter used only as f64 is left alone: every use would need sitofp).
 */
function unprofitable(
  body: MirBody, types: Pick<ProgramView, "types">["types"], candidates: ReadonlySet<number>, isConstInt: (v: number) => boolean,
  sat: ReadonlySet<number>,
): number[] {
  const inSet = (v: number): boolean => candidates.has(v) || body.valueType(v) === MTY_INT;
  const parent = new Map<number, number>();
  const find = (v: number): number => {
    let r = v;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    let x = v;
    while (x !== r) { const n = parent.get(x)!; parent.set(x, r); x = n; }
    return r;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const v of candidates) parent.set(v, v);
  const blocks = body.blockOrder();
  const arith = (i: number): boolean => {
    const code = body.op(i);
    return (code === OP_NUM_BINOP && ARITH.has(body.subop(i))) || (code === OP_NUM_UNOP && body.subop(i) === UOP_NEG) || passthrough(body, types, i);
  };
  for (const b of blocks) {
    for (const i of body.instsOf(b)) {
      // A comparison with both sides candidates: changing both saves the conversion (changing one needs a sitofp on the other)
      const code = body.op(i);
      if (code === OP_NUM_CMP || code === OP_STRICT_EQ) {
        const ops = body.valueOperands(i).map((v) => body.resolve(v));
        if (ops.length === 2 && ops.every(inSet)) {
          for (const v of ops) if (!parent.has(v)) parent.set(v, v);
          union(ops[0]!, ops[1]!);
        }
        continue;
      }
      const r = body.result(i);
      if (r < 0 || !inSet(r) || !arith(i)) continue;
      if (!parent.has(r)) parent.set(r, r);
      for (const v0 of body.valueOperands(i)) {
        const v = body.resolve(v0);
        if (inSet(v)) { if (!parent.has(v)) parent.set(v, v); union(r, v); }
      }
    }
    for (const e of body.edges(b)) {
      const params = body.blockParams(e.target);
      e.args.forEach((a0, k) => {
        const a = body.resolve(a0);
        const p = params[k]!;
        if (inSet(a) && inSet(p)) {
          if (!parent.has(a)) parent.set(a, a);
          if (!parent.has(p)) parent.set(p, p);
          union(a, p);
        }
      });
    }
  }
  const score = new Map<number, number>();
  const pinned = new Set<number>();
  const add = (v: number, n: number): void => {
    const r = find(v);
    score.set(r, (score.get(r) ?? 0) + n);
  };
  for (const v of parent.keys()) if (body.valueType(v) === MTY_INT) pinned.add(find(v));
  const intLike = (v0: number): boolean => {
    const v = body.resolve(v0);
    const rep = repOfType(types, body.valueType(v));
    return inSet(v) || isConstInt(v) || rep === REP_I32 || rep === REP_U32;
  };
  for (const b of blocks) {
    for (const i of body.instsOf(b)) {
      const code = body.op(i);
      const r = body.result(i);
      if (r >= 0 && parent.has(r)) {
        if (code === OP_NUM_BINOP && body.subop(i) === BOP_MOD) add(r, GAIN_MOD);
        if (sat.has(i)) add(r, -COST_SAT);
      }
      const ops = body.valueOperands(i).map((v) => body.resolve(v));
      ops.forEach((v, k) => {
        if (!parent.has(v)) return;
        const bitwise = (code === OP_NUM_BINOP && !ARITH.has(body.subop(i)) && body.subop(i) >= BOP_BIT_OR && body.subop(i) <= BOP_USHR) ||
          (code === OP_NUM_UNOP && body.subop(i) === UOP_BIT_NOT);
        if (bitwise || intStoreOperand(body, i, k)) add(v, GAIN_BITWISE);
        else if (((code === OP_ARR_GET || code === OP_ARR_SET) && k === 1) || indexOperand(body, i, k)) add(v, GAIN_INDEX);
        else if (arith(i) && r >= 0 && parent.has(r) && find(r) === find(v)) return;
        else if ((code === OP_NUM_CMP || code === OP_STRICT_EQ) && ops.every(intLike)) return;
        else if (code === OP_TRUTHY) return;
        else add(v, -COST_F64_USE);
      });
    }
    const tv = body.termVal(b);
    if (tv >= 0 && parent.has(body.resolve(tv)) && body.termOp(b) !== T_BR) add(body.resolve(tv), -COST_F64_USE);
    for (const e of body.edges(b)) {
      const params = body.blockParams(e.target);
      e.args.forEach((a0, k) => {
        const a = body.resolve(a0);
        if (parent.has(a) && !inSet(params[k]!)) add(a, -COST_F64_USE);
      });
    }
  }
  const out: number[] = [];
  for (const v of candidates) {
    const r = find(v);
    if (!pinned.has(r) && (score.get(r) ?? 0) <= 0) out.push(v);
  }
  return out;
}