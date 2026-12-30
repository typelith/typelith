// Local facts shared by the M3 passes: M3 runs before m4-legalize-rep and does not see the checked `rep.unbox` inserted later. A value that
// is a Value representation in M4 (global slot, a read that may give undefined out of bounds, optional parameter, block parameter fed by a
// Value, ...) makes the narrow operations consuming it (arithmetic, comparison, `bool.not`, `str.cmp`) unbox first and possibly throw TypeError
// after M4, even if its static type is number / boolean / string (with noUncheckedIndexedAccess off, `xs[0]` has type number and may be undefined).
// So M3 treats such instructions as "may throw": no unconditional hoisting (LICM), no dead-code deletion, no identity folding.
//
// `provenNarrowOf(...)(v)`: v is certainly a non-Value narrow representation after M4 (not narrowed by a checked unbox). Decided from the definition only:
//   - parameter: its representation in this instance's direct entry signature (calleeSig in m4-legalize-rep.ts) is not REP_VALUE;
//   - instruction result: opcodes whose result is always narrow (number / boolean / string constants and operations, comparisons, typeof, string
//     concatenation), or convert.check / convert.coerce whose result representation is not Value (narrow after the check), or convert.widen with
//     a narrow operand and non-Value result representation;
//   - block parameter: its type's representation is not Value and every incoming argument is narrow (optimistic start, iterated to a fixpoint); handler block parameters are not narrow;
//   - field.get: `fieldNarrow(i)`: the field's storage representation is not Value, or it is narrowly stored and the declared type's
//     representation is not Value (M4 unboxes unchecked with PROOF_FIELD and cannot throw); not narrow if not given;
//   - intrinsic: the registry result representation is not Value (ret in mir/lowering/intrinsics.ts, the same as RepRules.natural).
// Everything else (global.get, reads, call results, const.null / const.undef, ...) is not narrow.

import type { MirBody } from "../ir/body.ts";
import { intrinsicInfo } from "../lowering/intrinsics.ts";
import {
  F_CHECK_AT_USE, OP_ALLOC_STACK, OP_ARR_GET, OP_ARR_LEN, OP_ARR_NEW, OP_BOOL_NOT, OP_BOX_NEW, OP_CLASS_NEW, OP_CLOSURE_MAKE, OP_CLOSURE_STATIC,
  OP_CONST_BOOL, OP_CONST_I32, OP_CONST_NUM, OP_CONST_STR, OP_CONVERT_CHECK, OP_CONVERT_COERCE, OP_CONVERT_WIDEN,
  OP_FIELD_GET, OP_INSTANCEOF, OP_INTRINSIC, OP_NULLISH_TEST, OP_NUM_BINOP, OP_NUM_CMP, OP_NUM_IS_I32, OP_NUM_TO_I32, OP_NUM_UNOP, OP_OBJ_NEW,
  OP_STR_CMP, OP_STR_CONCAT, OP_STR_JOIN, OP_STRICT_EQ, OP_TRUTHY, OP_TYPEOF, REP_NONE, REP_REF, REP_VALUE, REP_VOID, VK_BLOCK_PARAM, VK_INST, VK_PARAM,
} from "../ir/ops.ts";
import { indexIncomingEdges } from "../analysis/derived.ts";
import { initializerRep } from "../legalization/m4-legalize-rep.ts";
import { classOf, CLS_VOID, repOfType, type TypeLookup } from "../ir/type-class.ts";
import type { ProgramView } from "../ir/program-view.ts";

/** Opcodes whose result is always narrow (matches RepRules.natural of m4-legalize-rep.ts). */
const NARROW_RESULT: ReadonlySet<number> = new Set([
  OP_CONST_NUM, OP_CONST_BOOL, OP_CONST_STR, OP_CONST_I32, OP_NUM_UNOP, OP_NUM_BINOP, OP_NUM_CMP, OP_BOOL_NOT, OP_TRUTHY,
  OP_STRICT_EQ, OP_STR_CMP, OP_NULLISH_TEST, OP_INSTANCEOF, OP_NUM_IS_I32, OP_NUM_TO_I32, OP_TYPEOF, OP_STR_CONCAT, OP_STR_JOIN,
  OP_ARR_LEN,
  // Heap / stack allocation results are always REP_REF
  OP_CLASS_NEW, OP_ARR_NEW, OP_CLOSURE_MAKE, OP_CLOSURE_STATIC, OP_OBJ_NEW, OP_BOX_NEW, OP_ALLOC_STACK,
]);

/** M1 has only the definition. M3 can also prove operands and field storage after specialization.
 * A void signature discards the result statically, but does not constrain the runtime value.
 * Unchecked reads and calls (including send) are deliberately absent from the allowlist. */
export function checkedNarrow(
  types: TypeLookup, body: MirBody, v: number, narrow?: ProvenNarrow, fieldNarrow?: (get: number) => boolean,
): boolean {
  if (body.valueKind(v) !== VK_INST) return false;
  const i = body.valueDef(v);
  const type = body.valueType(v);
  if (i < 0 || classOf(types, type) === CLS_VOID) return false;
  const code = body.op(i);
  if (NARROW_RESULT.has(code)) return true;
  if (code === OP_CONVERT_CHECK || code === OP_CONVERT_COERCE) return repOfType(types, type) !== REP_VALUE;
  if (code === OP_CONVERT_WIDEN) return repOfType(types, type) !== REP_VALUE && narrow?.(body.a(i)) === true;
  if (code === OP_FIELD_GET) return fieldNarrow?.(i) === true;
  if (code === OP_INTRINSIC) {
    const ret = intrinsicInfo(body.a(i))?.ret;
    return ret !== undefined && ret !== REP_VALUE && ret !== REP_VOID && ret !== REP_NONE;
  }
  return false;
}

/** Opcodes that need narrow operands: when an operand is a Value in M4, a checked unbox is inserted first. */
const NEEDS_NARROW: ReadonlySet<number> = new Set([
  OP_NUM_UNOP, OP_NUM_BINOP, OP_NUM_CMP, OP_BOOL_NOT, OP_STR_CMP, OP_NUM_IS_I32, OP_NUM_TO_I32, OP_STR_CONCAT, OP_STR_JOIN,
  OP_ARR_GET, OP_ARR_LEN, OP_FIELD_GET,
]);

/** The value is certainly narrow after M4 (without a checked unbox). */
export type ProvenNarrow = (v: number) => boolean;

/**
 * Whether instruction `inst` can throw after m4-legalize-rep because of an unbox check: it needs narrow operands and an operand is not proven
 * narrow here (`provenNarrow`). When true, M3 treats it as EFF_THROWS: no hoisting (LICM), no dead-code deletion (removeDeadPure), no identity folding.
 * This is the only such test; all M3 passes call it.
 */
export function canThrowAfterRepLegalize(view: Pick<ProgramView, "types">, body: MirBody, inst: number, provenNarrow: ProvenNarrow): boolean {
  const code = body.op(inst);
  // Widening to a narrow type (such as a number literal type -> number) with a possibly Value operand: M4 unboxes here
  if (code === OP_CONVERT_WIDEN) {
    const r = body.result(inst);
    if (r < 0 || (body.flags(inst) & F_CHECK_AT_USE) !== 0) return false;
    const rep = repOfType(view.types, body.valueType(r));
    if (rep === REP_VALUE) return false;
    // A pointer is never a number or a boolean: M4 boxes such an operand, and its unboxing fails
    const from = repOfType(view.types, body.valueType(body.resolve(body.a(inst))));
    return !provenNarrow(body.a(inst)) || (from !== REP_VALUE && (from === REP_REF) !== (rep === REP_REF));
  }
  // A number array and a scalar box store unboxed values, so their initialisers are unboxed as well
  if (code === OP_ARR_NEW || code === OP_BOX_NEW) {
    if (initializerRep(view, body, inst) === REP_VALUE) return false;
  } else if (!NEEDS_NARROW.has(code)) return false;
  return body.valueOperands(inst).some((v) => !provenNarrow(v));
}

/**
 * `provenNarrow` over this body. `paramReps[k]` is the representation of `params[k]` (the body's VK_PARAM values, including self) in the direct entry; `fieldNarrow(i)`:
 * whether the value read by field.get i is narrow after M4 without a checked unbox. Recompute after changing the body.
 */
export function provenNarrowOf(
  view: Pick<ProgramView, "types">, body: MirBody, params: readonly number[], paramReps: readonly number[],
  fieldNarrow?: (get: number) => boolean,
): ProvenNarrow {
  const types = view.types;
  const paramNarrow = new Map<number, boolean>();
  params.forEach((p, k) => paramNarrow.set(p, paramReps[k] !== undefined && paramReps[k] !== REP_VALUE && classOf(types, body.valueType(p)) !== CLS_VOID));
  const typeNarrow = (v: number): boolean => repOfType(types, body.valueType(v)) !== REP_VALUE;

  // Block parameters: optimistic start, withdrawn when an incoming argument is not narrow, to a fixpoint
  const handlers = body.handlerBlocks();
  const incoming = indexIncomingEdges(body);
  const bpNarrow = new Map<number, boolean>();
  for (const b of body.blockOrder()) {
    for (const p of body.blockParams(b)) bpNarrow.set(p, !handlers.has(b) && typeNarrow(p) && classOf(types, body.valueType(p)) !== CLS_VOID);
  }
  const memo = new Map<number, boolean>();
  const instNarrow = (v: number): boolean => {
    const hit = memo.get(v);
    if (hit !== undefined) return hit;
    const out = checkedNarrow(types, body, v, narrow, fieldNarrow);
    memo.set(v, out);
    return out;
  };
  const narrow = (v0: number): boolean => {
    const v = body.resolve(v0);
    switch (body.valueKind(v)) {
      case VK_PARAM: return paramNarrow.get(v) === true;
      case VK_BLOCK_PARAM: return bpNarrow.get(v) === true;
      case VK_INST: return instNarrow(v);
      default: return false;
    }
  };
  for (let changed = true; changed;) {
    changed = false;
    for (const b of body.blockOrder()) {
      const params = body.blockParams(b);
      for (const { args } of incoming.get(b) ?? []) {
        params.forEach((p, k) => {
          if (bpNarrow.get(p) === true && !narrow(args[k]!)) {
            bpNarrow.set(p, false);
            memo.clear(); // the result of convert.widen depends on block parameters
            changed = true;
          }
        });
      }
    }
  }
  return narrow;
}
