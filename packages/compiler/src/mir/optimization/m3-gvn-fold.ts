import { numericSemantics, type NumericSemantics } from "../../util/numeric-semantics.ts";
import { computeDenseUseCounts } from "../analysis/derived.ts";
import { IntTupleInterner } from "../../hir/types/int-tuples.ts";
// Pass 11 `m3-gvn-fold` (release only): value numbering, whitelist folding and redundant-check elimination over the dominator tree.
//
// - Value numbering: preorder walk of the split-block dominator tree (derived.ts computeSplitCfg: exception edges leave from the entry of
//   the source block), with a scoped hash table keyed by (opcode, subop, flags, result type, operand slots); duplicates become VK_ALIAS -> first.
//   Numbered are instructions whose result depends only on operand values and that read no mutable state: EFF_PURE opcodes, plus typeof /
//   truthy / strict.eq / str.cmp / instanceof, which read immutable things (strings are immutable, an object's class does not change),
//   and convert.check (a dominated identical check: the first passed, so the second passes with the same result; a tuple check reads
//   elements and holds only without a write in between, unwrittenSince).
// - A dominated tdz.check of the same global is deleted (the "initialized" flag is only set, never cleared).
// - Whitelist folding (no arithmetic identities outside this list): `x + (-0)`, `x - (+0)` -> x; `strict.eq(x, x)` -> constant when x is
//   proven narrow and its type has no number (string / boolean / class instance); plus comparisons of constants (`num.cmp` and `===` of
//   numbers; IEEE comparison equals JS) and `bool.not` / `truthy` of a constant boolean, which give m3-simplify-cfg constants.
// - Finally: pure instructions with unused results are deleted (not convert.check: it throws).
// - Checked unboxes are inserted only later, by M4 (release-facts.ts): a narrow operation whose operand may be a Value can throw TypeError
//   in M4, so it is not deleted as dead code, and `x + (-0) -> x` also requires x to be known narrow (else the due exception is swallowed).
// Not done (needs the flow narrowing of M2): folding instanceof / typeof by the arriving type set, and path conditions (nullish.test in the true / false subtree of a BR).

import type { MirBody } from "../ir/body.ts";
import { computeCfg, computeSplitCfg } from "../analysis/derived.ts";
import { joinF64 } from "../../hir/tree/ops.ts";
import {
  EFF_CALL, EFF_PURE, EFF_WRITE, F_CHECK_AT_USE, F_ENTRY_CHECK, OP_BOOL_NOT, OP_CONST_BOOL, OP_INTRINSIC, OP_CONST_NUM, OP_CONVERT_CHECK, OP_NUM_BINOP, OP_NUM_CMP,
  OP_STR_CONCAT, OP_STR_JOIN, OP_STRICT_EQ, F_TDZ_EARLY, OP_TDZ_CHECK, OP_TRUTHY, SLOT_VAL, VALUE_READS, VK_INST, opInfo, OP_CONVERT_WIDEN,
  OP_ARR_NEW, OP_BOX_NEW, OP_CLOSURE_MAKE, OP_OBJ_NEW, OP_ARR_GET, OP_ARR_LEN, OP_GLOBAL_GET,
} from "../ir/ops.ts";
import type { TypeLookup } from "../ir/type-class.ts";
import { canThrowAfterRepLegalize, type ProvenNarrow } from "../facts/release-facts.ts";
import { subtypeCtxOf, type ProgramView } from "../ir/program-view.ts";
import { isSubtypeOf } from "../../hir/types/subtype-driver.ts";
import { intrinsicId, IN_IS_BOOLEAN, IN_IS_NUMBER, IN_IS_STRING } from "../../hir/intrinsics/registry-defs.ts";
import { INTR_REGISTRY_BASE } from "../../fe/shared/registry.ts";
import { CLS_BOOLEAN, CLS_NUMBER, CLS_STRING, REFK_FUNCTION, classDefOf, classOf, guardReadsElements, isArrayLike, isPureCallableGuard, refKindOf, repOfType } from "../ir/type-class.ts";
import { isMachineRep } from "../legalization/m4-legalize-rep.ts";
import { foldCompare, foldStrictEq, strictEqSense, zeroIdentity } from "./opt-rules.gen.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

function numberable(code: number): boolean {
  const info = opInfo(code);
  return info.result && (info.effect === EFF_PURE || VALUE_READS.has(code) || code === OP_CONVERT_CHECK);
}

/** No write and no call on the only path from the definition of `v` to the instruction `at`. */
function unwrittenSince(body: MirBody, v: number, at: number, preds: ReadonlyMap<number, readonly number[]>): boolean {
  if (body.valueKind(v) !== VK_INST) return false;
  const def = body.valueDef(v), seen = new Set<number>(); // detour-ok: blocks already walked, one backward walk
  let block = body.instBlock(at);
  for (let i = body.prevInst(at); ; i = body.prevInst(i)) {
    while (i < 0) {
      const from = preds.get(block) ?? [];
      if (block === body.entryBlock || from.length !== 1 || seen.has(from[0]!)) return false;
      block = from[0]!;
      seen.add(block);
      i = body.lastInst(block);
    }
    if (i === def) return true;
    if ((opInfo(body.op(i)).effect & (EFF_WRITE | EFF_CALL)) !== 0) return false;
  }
}

/**
 * `frozenRead(i)`: the `global.get` at row i reads a frozen constant array (m2-frozen-globals.ts). Its elements always have the
 * declared tuple's element types, so `arr.get` / `arr.len` on it may use a dominating `convert.check` of a read of that global to an
 * array type: M4 then unboxes nothing at the element read (no per-read tuple validation).
 */
export function gvnFold(body: MirBody, view: Pick<ProgramView, "types" | "subtypeCtx" | "target">, narrow: ProvenNarrow,
    frozenRead?: (getInst: number) => boolean): number {
  const types = view.types;
  const numbers = numericSemantics(view.target);
  let changed = mergeStringConcats(body, view, narrow);
  const split = computeSplitCfg(body);
  let cfgPreds: ReadonlyMap<number, readonly number[]> | undefined;
  const preds = (): ReadonlyMap<number, readonly number[]> => cfgPreds ??= computeCfg(body).preds;
  const children = new Map<number, number[]>();
  for (const n of split.rpo) {
    const up = split.idom.get(n);
    if (up === undefined || up === n) continue;
    const list = children.get(up) ?? [];
    list.push(n);
    children.set(up, list);
  }
  const tuples = new IntTupleInterner();
  const table = new Map<number, number>();
  const tdz = new Set<number>();
  // frozen global (its def index) -> a dominating convert.check of a read of it to an array type. The global is set once and never
  // written, so a check that passed on one read covers every later read of it
  const arrayChecks = new Map<number, number>();
  const frozenSource = (v: number): number => {
    let x = body.resolve(v);
    while (body.valueKind(x) === VK_INST && body.op(body.valueDef(x)) === OP_CONVERT_WIDEN) x = body.resolve(body.a(body.valueDef(x)));
    const d = body.valueKind(x) === VK_INST ? body.valueDef(x) : -1;
    return frozenRead !== undefined && d >= 0 && body.op(d) === OP_GLOBAL_GET && frozenRead(d) ? body.a(d) : -1;
  };
  const keyOf = (i: number): number => {
    const parts: number[] = [body.op(i), body.subop(i), body.flags(i) & ~F_ENTRY_CHECK, body.valueType(body.result(i))];
    body.forEachSlot(i, (kind, pos) => {
      const raw = body.readSlot(i, pos);
      parts.push(kind === SLOT_VAL ? body.resolve(raw) : raw);
    });
    return tuples.intern(new Int32Array(parts), 0, parts.length);
  };
  // Iterative preorder walk; on leaving a node its additions to the tables are undone
  const stack: { node: number; added: number[]; addedTdz: number[]; addedChecks: number[]; entered: boolean }[] = [];
  if (split.rpo.length > 0) stack.push({ node: split.rpo[0]!, added: [], addedTdz: [], addedChecks: [], entered: false });
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    if (top.entered) {
      // Undo in reverse order: several writes in one block can shadow the same leader.
      for (let i = top.added.length - 2; i >= 0; i -= 2) {
        const key = top.added[i]!, previous = top.added[i + 1]!;
        if (previous < 0) table.delete(key);
        else table.set(key, previous);
      }
      for (const d of top.addedTdz) tdz.delete(d);
      for (const v of top.addedChecks) arrayChecks.delete(v);
      stack.pop();
      continue;
    }
    top.entered = true;
    if ((top.node & 1) === 1) {
      for (const i of body.instsOf(top.node >> 1)) {
        const code = body.op(i);
        if (code === OP_TDZ_CHECK) {
          // An early-only check may be erased at link time. It cannot replace an unconditional one.
          const d = body.a(i) * 2 + ((body.flags(i) & F_TDZ_EARLY) !== 0 ? 1 : 0);
          if (tdz.has(d)) {
            body.removeInst(i);
            changed++;
          } else {
            tdz.add(d);
            top.addedTdz.push(d);
          }
          continue;
        }
        if (frozenRead !== undefined && (code === OP_ARR_GET || code === OP_ARR_LEN)) {
          const src = frozenSource(body.a(i));
          const check = src < 0 ? undefined : arrayChecks.get(src);
          if (check !== undefined && body.resolve(body.a(i)) !== check) {
            body.setA(i, check);
            changed++;
          }
        }
        const r = body.result(i);
        if (code === OP_CONVERT_CHECK && r >= 0 && frozenRead !== undefined && isArrayLike(types, body.valueType(r))) {
          const src = frozenSource(body.a(i));
          if (src >= 0 && !arrayChecks.has(src)) {
            arrayChecks.set(src, r);
            top.addedChecks.push(src);
          }
        }
        if (code === OP_INTRINSIC && r >= 0 && foldTypeTest(body, types, narrow, i)) changed++;
        if (r < 0 || !numberable(body.op(i))) continue;
        if (fold(body, view, numbers, narrow, preds, i)) {
          changed++;
          if (body.blockOf(i) < 0) continue;
        }
        const key = keyOf(i);
        const leader = table.get(key);
        if (leader !== undefined && (code !== OP_CONVERT_CHECK || !guardReadsElements(types, body.valueType(r)) ||
            unwrittenSince(body, leader, i, preds()))) {
          body.makeAlias(r, leader);
          body.removeInst(i);
          changed++;
        } else {
          table.set(key, r);
          top.added.push(key, leader ?? -1);
        }
      }
    }
    for (const c of children.get(top.node) ?? []) stack.push({ node: c, added: [], addedTdz: [], addedChecks: [], entered: false });
  }
  return changed + removeDeadPure(body, view, narrow);
}

/** Fuse single-use, adjacent string chains; never move allocation/checks across observable effects. */
function mergeStringConcats(body: MirBody, view: Pick<ProgramView, "types">, narrow: ProvenNarrow): number {
  let uses: Int32Array | undefined;
  let posOf: Int32Array | undefined;
  const ensureUses = (): Int32Array => uses ??= computeDenseUseCounts(body);
  let changed = 0;
  for (const block of body.blockOrder()) {
    let hasConcat = false;
    for (let i = body.firstInst(block); i >= 0; i = body.nextInst(i)) {
      if (body.op(i) === OP_STR_CONCAT) { hasConcat = true; break; }
    }
    if (!hasConcat) continue;
    const insts = body.instsOf(block);
    const idxMap = (posOf ??= new Int32Array(body.instCount).fill(-1));
    for (let idx = 0; idx < insts.length; idx++) idxMap[insts[idx]!] = idx;
    const useCounts = ensureUses();
    for (let k = insts.length - 1; k >= 0; k--) {
      const root = insts[k]!;
      if (body.blockOf(root) < 0 || body.op(root) !== OP_STR_CONCAT ||
          !narrow(body.a(root)) || !narrow(body.b(root))) continue;
      const removed = new Set<number>(); // detour-ok: absorbed str.concat rows within one root fusion
      const parts: number[] = []; // detour-ok: flattened str.join operands
      let verifiedFrom = k;
      const canCrossFrom = (at: number): boolean => {
        if (at + 1 < verifiedFrom) {
          for (let idx = verifiedFrom - 1; idx > at; idx--) {
            const mid = insts[idx]!;
            if (!removed.has(mid) && (opInfo(body.op(mid)).effect !== EFF_PURE || canThrowAfterRepLegalize(view, body, mid, narrow))) {
              verifiedFrom = idx + 1;
              return false;
            }
          }
          verifiedFrom = at + 1;
        }
        return true;
      };
      const append = (operand: number): void => {
        const v = body.resolve(operand);
        const def = body.valueKind(v) === VK_INST ? body.valueDef(v) : -1;
        const at = def >= 0 && body.blockOf(def) === block ? idxMap[def]! : -1;
        if (at >= 0 && at < k && body.op(def) === OP_STR_CONCAT &&
            useCounts[v] === 1 && narrow(body.a(def)) && narrow(body.b(def)) && canCrossFrom(at)) {
          removed.add(def);
          if (at < verifiedFrom) verifiedFrom = at;
          append(body.a(def));
          append(body.b(def));
        } else parts.push(v);
      };
      // Visit the right side first so a balanced chain can absorb the preceding left side too.
      append(body.b(root));
      const right = parts.splice(0);
      append(body.a(root));
      pushAll(parts, right);
      if (removed.size === 0) continue;
      body.setOp(root, OP_STR_JOIN);
      body.setA(root, 0);
      body.setB(root, body.allocExtra([parts.length, ...parts]));
      for (const i of removed) body.removeInst(i);
      changed += removed.size;
    }
  }
  return changed;
}

const IS_PLAIN_OBJECT = INTR_REGISTRY_BASE + intrinsicId("meta.isPlainObject");

/** Registry primitives is.number / is.string / is.boolean and the class each recognizes. */
const TYPE_TESTS: ReadonlyMap<number, number> = new Map([
  [INTR_REGISTRY_BASE + IN_IS_NUMBER, CLS_NUMBER], [INTR_REGISTRY_BASE + IN_IS_STRING, CLS_STRING], [INTR_REGISTRY_BASE + IN_IS_BOOLEAN, CLS_BOOLEAN],
]);

/**
 * `is.number(x)` (same for is.string / is.boolean): always true when x (or its value before widening) is narrow with exactly that static
 * class (the test left after inlining widens a number argument into an unknown parameter, __rt_typedArraySet). Becomes const.bool in place.
 */
function foldTypeTest(body: MirBody, types: TypeLookup, narrow: ProvenNarrow, i: number): boolean {
  // A structural type can also hold a class instance. Only the allocation
  // itself proves the anonymous shape flag, even after indexed writes.
  if (body.a(i) === IS_PLAIN_OBJECT) {
    const source = body.stripWiden(body.listOperands(i)[0]!, narrow);
    if (constOf(body, source)?.op !== OP_OBJ_NEW) return false;
    toBool(body, i, true);
    return true;
  }
  const want = TYPE_TESTS.get(body.a(i));
  if (want === undefined) return false;
  const x = body.stripWiden(body.listOperands(i)[0]!, narrow);
  if (classOf(types, body.valueType(x)) !== want || !narrow(x)) return false;
  toBool(body, i, true);
  return true;
}

function constOf(body: MirBody, v: number): { readonly op: number; readonly i: number } | undefined {
  const r = body.resolve(v);
  if (body.valueKind(r) !== VK_INST) return undefined;
  const d = body.valueDef(r);
  return d >= 0 && body.blockOf(d) >= 0 ? { op: body.op(d), i: d } : undefined;
}

function numConst(body: MirBody, numbers: NumericSemantics, v: number): number | undefined {
  const c = constOf(body, v);
  return c !== undefined && c.op === OP_CONST_NUM ? numbers.materialize(joinF64(body.a(c.i), body.b(c.i))) : undefined;
}

function boolConst(body: MirBody, v: number): boolean | undefined {
  // Inlined predicates widen their boolean result at the return boundary.
  const c = constOf(body, body.stripWiden(v, () => true));
  return c !== undefined && c.op === OP_CONST_BOOL ? body.a(c.i) !== 0 : undefined;
}

/** Both truthiness and negation are total on an already constant boolean, even before type mapping. */
export function foldBooleanOperand(body: MirBody, i: number): boolean {
  const op = body.op(i);
  if (op !== OP_TRUTHY && op !== OP_BOOL_NOT) return false;
  const x = boolConst(body, body.a(i));
  if (x === undefined) return false;
  toBool(body, i, op === OP_BOOL_NOT ? !x : x);
  return true;
}

export function toBool(body: MirBody, i: number, value: boolean): void {
  body.setOp(i, OP_CONST_BOOL, 0);
  body.setFlags(i, 0);
  body.setA(i, value ? 1 : 0);
  body.setB(i, 0);
}

/** Folds in place; deletes the instruction when the result becomes an alias. Returns whether anything changed. */
function fold(body: MirBody, view: Pick<ProgramView, "types" | "subtypeCtx">, numbers: NumericSemantics, narrow: ProvenNarrow,
    preds: () => ReadonlyMap<number, readonly number[]>, i: number): boolean {
  const types = view.types;
  const code = body.op(i);
  const r = body.result(i);
  switch (code) {
    case OP_CONVERT_CHECK: {
      // A check on a proven-narrow value whose static type is already a subtype of the target (or any narrow
      // function checked against a type whose runtime guard tests callability only) cannot fail and folds
      // directly to the underlying value — benefiting both live code and dead-code cleanup.
      // Value-represented sources are kept: they may come from an unchecked read.
      const x = body.stripWiden(body.a(i), (_, widen) => !canThrowAfterRepLegalize(view, body, widen, narrow));
      if (!narrow(x)) return false;
      const have = body.valueType(x), want = body.valueType(r);
      if (have !== want) {
        if (have <= 0 || want <= 0) return false;
        // Machine-representation conversions (e.g. `5 as i32`, `i32 -> number`) change representation in M4.
        if (isMachineRep(repOfType(types, have)) || isMachineRep(repOfType(types, want))) return false;
        const ok = (refKindOf(types, have) === REFK_FUNCTION && isPureCallableGuard(types, want))
          || isSubtypeOf(subtypeCtxOf(view), have, want);
        if (!ok) return false;
      }
      // The static type of a parameter, a field or an element only says that the value passed once; its elements may have been written
      // since, out of sight. Only a check in this body vouches for them. The argument of an inlined call is asked no more than the call would.
      if ((body.flags(i) & F_ENTRY_CHECK) === 0 && guardReadsElements(types, want) && !(body.valueKind(x) === VK_INST && body.op(body.valueDef(x)) === OP_CONVERT_CHECK && unwrittenSince(body, x, i, preds()))) return false;
      // The uses were written for the target type, and a boxed one makes them check: only the test goes, not the conversion.
      if (have !== want && repOfType(types, have) !== repOfType(types, want)) {
        body.setOp(i, OP_CONVERT_WIDEN, 0);
        body.setFlags(i, 0);
        body.setA(i, x);
        return true;
      }
      body.makeAlias(r, x);
      body.removeInst(i);
      return true;
    }
    case OP_CONVERT_WIDEN: {
      // An inlined identity returns its argument: at the argument's own type the value needs no view and no second check.
      if ((body.flags(i) & F_CHECK_AT_USE) === 0) return false;
      const x = body.stripWiden(body.a(i), (_, widen) => !canThrowAfterRepLegalize(view, body, widen, narrow));
      const have = body.valueType(x), want = body.valueType(r);
      // Between two representations the view stays: a member access written for an object type has no lowering on a bare number.
      if (have !== want && !(have > 0 && want > 0 && narrow(x) && repOfType(types, have) === repOfType(types, want) &&
          isSubtypeOf(subtypeCtxOf(view), have, want))) return false;
      body.makeAlias(r, x);
      body.removeInst(i);
      return true;
    }
    case OP_NUM_BINOP: {
      const x = body.resolve(body.a(i));
      const y = numConst(body, numbers, body.b(i));
      const sub = body.subop(i);
      // opt-rules.gen.ts zeroIdentity (proof zeroIdentity_sound; NaN payloads: gvnSignalingWitness).
      if (y === 0 && zeroIdentity(sub, Object.is(y, -0)) && x !== r && body.valueType(x) === body.valueType(r) && narrow(x)) {
        body.makeAlias(r, x);
        body.removeInst(i);
        return true;
      }
      return false;
    }
    case OP_NUM_CMP: {
      const x = numConst(body, numbers, body.a(i));
      const y = numConst(body, numbers, body.b(i));
      if (x === undefined || y === undefined) return false;
      // opt-rules.gen.ts foldCompare (BitAndOptRules.lean foldCompare_sound).
      const v = foldCompare(body.subop(i), x, y);
      if (v === undefined) return false;
      toBool(body, i, v);
      return true;
    }
    case OP_STRICT_EQ: {
      const strict = strictEqSense(body.subop(i));
      if (strict === undefined) return false;
      const a = body.resolve(body.a(i));
      const b = body.resolve(body.b(i));
      if (a === b) {
        if (!narrow(a)) return false;
        const t = body.valueType(a);
        const c = classOf(types, t);
        if (c !== CLS_STRING && c !== CLS_BOOLEAN && classDefOf(types, t) === undefined) return false;
        toBool(body, i, strict);
        return true;
      }
      const x = numConst(body, numbers, a);
      const y = numConst(body, numbers, b);
      if (x === undefined || y === undefined) return false;
      // opt-rules.gen.ts foldStrictEq (BitAndOptRules.lean foldStrictEq_sound; unordered NaNs included).
      toBool(body, i, foldStrictEq(strict, x, y));
      return true;
    }
    case OP_BOOL_NOT:
    case OP_TRUTHY:
      return foldBooleanOperand(body, i);
    default:
      return false;
  }
}

/**
 * Containers whose only effect is the allocation: an unused one is dropped like a pure value (its operands are
 * values already computed, so nothing observable goes with it). `class.new` is not here: its constructor call uses it.
 */
const DEAD_ALLOC: ReadonlySet<number> = new Set([OP_CLOSURE_MAKE, OP_ARR_NEW, OP_OBJ_NEW, OP_BOX_NEW]);

/** Deletes unused pure instructions and unused container allocations (DEAD_ALLOC): one pass with use counts, cascading to a fixpoint. */
function removeDeadPure(body: MirBody, view: Pick<ProgramView, "types">, narrow: ProvenNarrow): number {
  const removable = (i: number): boolean => {
    const r = body.result(i);
    if (r < 0 || body.blockOf(i) < 0) return false;
    const code = body.op(i);
    return code !== OP_CONVERT_CHECK && (numberable(code) || DEAD_ALLOC.has(code)) && !canThrowAfterRepLegalize(view, body, i, narrow);
  };
  const candidates: number[] = [];
  const uses = computeDenseUseCounts(body, candidates);
  const work: number[] = []; // detour-ok: dead instruction cascade stack
  for (let k = candidates.length - 1; k >= 0; k--) {
    const i = candidates[k]!;
    if (uses[body.result(i)] === 0 && removable(i)) work.push(i);
  }
  let removed = 0;
  while (work.length > 0) {
    const i = work.pop()!;
    if (body.blockOf(i) < 0) continue;
    const ops: number[] = []; // detour-ok: value operands of dead instruction being unlinked
    body.forEachSlot(i, (kind, pos) => { if (kind === SLOT_VAL) ops.push(body.resolve(body.readSlot(i, pos))); });
    body.removeInst(i);
    removed++;
    for (let k = 0; k < ops.length; k++) {
      const v = ops[k]!;
      const left = --uses[v]!;
      if (left === 0 && body.valueKind(v) === VK_INST) {
        const def = body.valueDef(v);
        if (def >= 0 && removable(def)) work.push(def);
      }
    }
  }
  return removed;
}
