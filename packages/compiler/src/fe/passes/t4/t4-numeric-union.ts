// @typelith/compiler/fe t4-desugar: operations on the union `number | bigint` dispatch on the runtime type.
// JS ToNumeric lets one union value be number or bigint: unary `-` / `~`, `++` / `--` and relational comparison take the branch of the actual type;
// comparisons with different types on the two sides compare mathematical values (bigint against number uses big.cmpNum in m1). Written as HIR is.bigint tests plus narrowed arms;
// operands in the arms are no longer unions, so M1 lowers by type class as usual. Plain number / bigint and unions with other members are not handled here.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import type { ExprId, LocalTypeId } from "../../../hir/ids.ts";
import type { HirEditor } from "../../../hir/tree/ops.ts";
import { BOP_GE, BOP_GT, BOP_LE, BOP_LT, CONV_WIDEN, type BOp } from "../../../hir/schema.ts";
import { LIT_BIGINT, LIT_NUMBER, TY_BIGINT, TY_DELAYED, TY_LIT, TY_NUMBER, TY_TPARAM, TY_UNION, type TypeTable } from "../../../hir/types/types.ts";
import { INTR_IS_BIGINT } from "../t5/t5-libbind.ts";

/** Runtime kinds a type can hold: number (N), bigint (B); undefined when unclear (other members). */
export type NumericKinds = { readonly num: boolean; readonly big: boolean };

export function numericKindsOf(types: TypeTable, t: LocalTypeId, depth = 0): NumericKinds | undefined {
  if (depth > 16) return undefined;
  const e = types.getType(t);
  if (e === undefined) return undefined;
  switch (e.tag) {
    case TY_NUMBER: return { num: true, big: false };
    case TY_BIGINT: return { num: false, big: true };
    case TY_LIT: return e.lit.kind === LIT_NUMBER ? { num: true, big: false } : e.lit.kind === LIT_BIGINT ? { num: false, big: true } : undefined;
    case TY_TPARAM: return numericKindsOf(types, e.constraint, depth + 1);
    case TY_DELAYED: return e.resolved === 0 ? undefined : numericKindsOf(types, e.resolved as LocalTypeId, depth + 1);
    case TY_UNION: {
      let num = false, big = false;
      for (const m of e.members) {
        const k = numericKindsOf(types, m, depth + 1);
        if (k === undefined) return undefined;
        num ||= k.num;
        big ||= k.big;
      }
      return { num, big };
    }
    default: return undefined;
  }
}

/** A union that can be either kind at run time (`number | bigint`, literal members count). */
export function isNumberBigintUnion(types: TypeTable, t: LocalTypeId): boolean {
  const k = numericKindsOf(types, t);
  return k !== undefined && k.num && k.big;
}

export const IS_RELATIONAL = (op: BOp): boolean => op === BOP_LT || op === BOP_LE || op === BOP_GT || op === BOP_GE;

/** An operand bound to a temporary local: reading it can give the narrowed type. */
export interface NumericOperand {
  readonly type: LocalTypeId;
  readonly read: (narrow?: LocalTypeId) => ExprId;
}

export interface NumericDispatchCtx {
  readonly ed: HirEditor;
  readonly types: TypeTable;
}

function armsOf(ctx: NumericDispatchCtx, x: NumericOperand): { readonly narrow: LocalTypeId; readonly big: boolean }[] {
  const k = numericKindsOf(ctx.types, x.type)!;
  const arms: { narrow: LocalTypeId; big: boolean }[] = [];
  if (k.big) arms.push({ narrow: k.num ? ctx.types.internBigInt() : x.type, big: true });
  if (k.num) arms.push({ narrow: k.big ? ctx.types.internNumber() : x.type, big: false });
  return arms;
}

/**
 * Expands by the runtime kinds of the operands: one is.bigint test per union operand; in the leaves the operands are narrowed to number or bigint.
 * `leaf` gets the narrowed operand reads and gives the arm value; `resTy` is the type of the whole expression (arm values are widened to it).
 */
export function dispatchNumeric(
  ctx: NumericDispatchCtx, resTy: LocalTypeId, operands: readonly NumericOperand[], leaf: (reads: readonly ExprId[]) => ExprId,
): ExprId {
  const { ed, types } = ctx;
  const boolTy = types.internBoolean();
  // Read nodes are created only in the leaves: each node has one parent (arms do not share).
  const go = (i: number, narrows: readonly LocalTypeId[]): ExprId => {
    if (i === operands.length) return leaf(operands.map((x, j) => x.read(narrows[j])));
    const x = operands[i]!;
    const arms = armsOf(ctx, x);
    if (arms.length === 1) return go(i + 1, [...narrows, arms[0]!.narrow]);
    const test = ed.intrinsic(boolTy, INTR_IS_BIGINT, [x.read()]) as ExprId;
    return ed.cond(resTy, test, go(i + 1, [...narrows, arms[0]!.narrow]), go(i + 1, [...narrows, arms[1]!.narrow])) as ExprId;
  };
  return go(0, []);
}

/** Widens when the arm value type differs from the whole expression type (number / bigint arms into a union result). */
export function widenTo(ed: HirEditor, resTy: LocalTypeId, armTy: LocalTypeId, e: ExprId): ExprId {
  return armTy === resTy ? e : ed.convert(resTy, CONV_WIDEN, e) as ExprId;
}
