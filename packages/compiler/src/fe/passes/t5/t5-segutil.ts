// @typelith/compiler/fe small segment helpers of t5-bind:
// receiver shape tests of `.call / .apply / .bind`.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_NODE, asExprId, type ExprId, type NodeId,
} from "../../../hir/ids.ts";
import { HK_LIT_NULL, HK_LIT_UNDEF, HK_LOCAL_GET, HK_THIS, HK_UNARY, TK_IDENT, UOP_VOID } from "../../../hir/schema.ts";
import type { ReadableSeg } from "../../../hir/tree/segment.ts";
import { isEffectFreeToDrop, skipWiden } from "../../shared/eval-order.ts";

export function isStaticNullOrUndefInSeg(seg: ReadableSeg, exprId: ExprId): boolean {
  const cur = skipWiden(seg, exprId);
  const k = seg.kindOf(cur);
  return k === HK_LIT_UNDEF || k === HK_LIT_NULL;
}

export function isNullishOrVoidThisArgInSeg(seg: ReadableSeg, exprId: ExprId): boolean {
  const cur = skipWiden(seg, exprId);
  const k = seg.kindOf(cur);
  return k === HK_LIT_UNDEF || k === HK_LIT_NULL || (k === HK_UNARY && seg.slotB(cur) === UOP_VOID);
}

export function extractVoidSideEffectExprInSeg(seg: ReadableSeg, exprId: ExprId): ExprId | undefined {
  const cur = skipWiden(seg, exprId);
  if (seg.kindOf(cur) === HK_UNARY && seg.slotB(cur) === UOP_VOID) {
    const operand = asExprId(seg.slotA(cur));
    if (operand !== NO_NODE && !isEffectFreeToDrop(seg, operand)) return operand;
  }
  return undefined;
}

export function isSameOriginReceiverInSeg(seg: ReadableSeg, recvExprOr0: NodeId, thisArgExpr: ExprId): boolean {
  const t = skipWiden(seg, thisArgExpr);
  const tk = seg.kindOf(t);
  if (recvExprOr0 === NO_NODE) return tk === HK_THIS;
  const r = skipWiden(seg, asExprId(recvExprOr0));
  const rk = seg.kindOf(r);
  if (rk === HK_THIS && tk === HK_THIS) return true;
  if ((rk === TK_IDENT || rk === HK_LOCAL_GET) && (tk === TK_IDENT || tk === HK_LOCAL_GET)) {
    const rb = seg.slotA(r);
    return rb > 0 && rb === seg.slotA(t);
  }
  return false;
}
