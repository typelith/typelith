// @typelith/compiler/fe part of t5-bind: typing freshly built array literals by their contextual type.
//
// An array literal picks its initial storage by context and elements are typed recursively by the target element type.
// Landing sites (T5Binder types them as soon as it has lowered their subtree in the same pass; there is no separate segment scan): initializer of `HK_LET` (binding type),
// plain `=` `TK_ASSIGN` (binding or lvalue type), `HK_RETURN` and expression bodies in functions (returnTargetOf: the return type of the function type; not for async /
// generators), call arguments (lowerCallArguments through fitArgsToSignature, when the callee has one signature), class field initializers (field type) and
// `as` assertions (target type of `HK_CONVERT`).
// A union target takes its only array member; a non-array target changes nothing.
// Object literals are not typed by the target: their shape has only the keys written, and optional members absent from it go into the object's ext table when written later.
// No node:* dependency, no TS enum, no mutable module state.

import { NO_TYPE, asDefRef, type ExprId, type LocalTypeId, type NodeId } from "../../../hir/ids.ts";
import { readSliceAt, readSliceLen, readStructSlot } from "../../../hir/tree/ops.ts";
import {
  FLAG_FN_ASYNC, FLAG_FN_GENERATOR, HK_ARRAY_LIT, HK_BLOCK_EXPR, HK_COND,
} from "../../../hir/schema.ts";
import { defRefIndex, isLocalDefRef, type WorkSeg } from "../../../hir/tree/segment.ts";
import { TY_ARRAY, TY_FUNC, TY_UNION, TypeTable } from "../../../hir/types/types.ts";

/** Array type of a target (the only array member of a union); NO_TYPE if none */
function arrayTargetOf(table: TypeTable, target: LocalTypeId): LocalTypeId {
  if (target === NO_TYPE) return NO_TYPE;
  const t = TypeTable.unwrapLocalType(table, target);
  const e = table.getType(t);
  if (e?.tag === TY_ARRAY) return t;
  if (e?.tag !== TY_UNION) return NO_TYPE;
  let found: LocalTypeId = NO_TYPE;
  for (const m of e.members) {
    const mu = TypeTable.unwrapLocalType(table, m);
    if (table.getType(mu)?.tag !== TY_ARRAY) continue;
    if (found !== NO_TYPE && found !== mu) return NO_TYPE;
    found = mu;
  }
  return found;
}

/** A fresh array literal `expr` landing on `target`: change it to the target's array type (see file header). Returns the number of nodes changed. */
export function fitFresh(work: WorkSeg, table: TypeTable, expr: NodeId, target: LocalTypeId, depth = 0): number {
  if (expr === 0 || depth > 16) return 0;
  const k = work.kindOf(expr);
  if (k === HK_COND) {
    return fitFresh(work, table, readStructSlot(work, expr, 0) as NodeId, target, depth + 1) +
      fitFresh(work, table, readStructSlot(work, expr, 1) as NodeId, target, depth + 1);
  }
  if (k === HK_BLOCK_EXPR) return fitFresh(work, table, work.slotA(expr) as NodeId, target, depth + 1);
  if (k !== HK_ARRAY_LIT) return 0;
  const arr = arrayTargetOf(table, target);
  if (arr === NO_TYPE) return 0;
  const own = TypeTable.unwrapLocalType(table, work.typeOf(expr));
  if (table.getType(own)?.tag !== TY_ARRAY) return 0;
  let n = 0;
  if (own !== arr) {
    work.setType(expr, arr);
    n++;
  }
  const e = table.getType(arr);
  const elem = e?.tag === TY_ARRAY ? e.elem : NO_TYPE;
  for (let i = 0; i < readSliceLen(work, expr); i++) n += fitFresh(work, table, readSliceAt(work, expr, i), elem, depth + 1);
  return n;
}

/** Types call arguments by the parameter types of the callee's (only) signature; arguments are already in parameter order (rest arguments packed). */
export function fitArgsToSignature(work: WorkSeg, table: TypeTable, args: readonly ExprId[], sigTypeId: LocalTypeId): void {
  if (sigTypeId === NO_TYPE) return;
  const e = table.getType(TypeTable.unwrapLocalType(table, sigTypeId));
  if (e?.tag !== TY_FUNC || e.signatures.length !== 1) return;
  const ps = e.signatures[0]!.params;
  if (e.signatures[0]!.typeParams.length > 0) return; // generic: parameter types contain type parameters, and argument types are already substituted
  for (let i = 0; i < args.length && i < ps.length; i++) fitFresh(work, table, args[i]!, ps[i]!.type);
}

/** Landing type of `return` and expression bodies in a function node (TK_FUNC_DECL / TK_FN_EXPR / TK_ARROW_FN): the return type; NO_TYPE for async / generators and multiple signatures */
export function returnTargetOf(work: WorkSeg, table: TypeTable, fn: NodeId): LocalTypeId {
  if ((work.flagsOf(fn) & (FLAG_FN_ASYNC | FLAG_FN_GENERATOR)) !== 0) return NO_TYPE;
  let ty = work.typeOf(fn);
  const def = asDefRef(work.slotA(fn)); // functions with a declaration (top-level function, method): the type is on the declaration
  if (ty === NO_TYPE && work.slotA(fn) > 0 && isLocalDefRef(def) && defRefIndex(def) < work.declCount) ty = work.getDecl(defRefIndex(def)).typeId;
  const e = table.getType(TypeTable.unwrapLocalType(table, ty));
  return e?.tag === TY_FUNC && e.signatures.length === 1 ? e.signatures[0]!.returnType : NO_TYPE;
}
