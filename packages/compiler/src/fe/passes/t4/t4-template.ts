// @typelith/compiler/fe t4-desugar: tagged templates `` tag`a${x}b` `` desugar into ordinary calls.
//
// The shape lithEmitTir emits is TK_TAGGED_TEMPLATE(tag, [cooked HK_ARRAY_LIT, raw HK_ARRAY_LIT, ...substitutions]). It is rewritten to
//   TK_CALL(tag, [$tpl$N ?? ($tpl$N = templateObject(cooked, raw)), ...substitutions])
// Each call site gets one module-level cache `$tpl$N` (DECL_GLOBAL): the first evaluation builds the template object through std `@lang templateObject` (__rt_templateObject in string.ts)
// and later ones pass the same object. t5 then lowers it as an ordinary call (callee kind, rest packing and lib binding take the same path as other calls).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { NO_NODE, type ExprId, type LocalTypeId, type NodeId } from "../../../hir/ids.ts";
import {
  readCallArgAt, readCallArgCount, readCallTypeArgAt, readCallTypeArgCount, readSliceAt, readSliceLen, type HirEditor, type TirNodeBuilder,
} from "../../../hir/tree/ops.ts";
import { HK_ARRAY_LIT, HK_LIT_STR, HK_LIT_UNDEF, LOP_NULLISH } from "../../../hir/schema.ts";
import { DECL_GLOBAL, type WorkSeg } from "../../../hir/tree/segment.ts";
import type { TypeTable } from "../../../hir/types/types.ts";
import { TEMPLATE_OBJECT_LANG } from "../../assemble/stdlib.ts";
import { synthDeclPath } from "../../shared/function-decl.ts";
import type { LangItemLookup } from "../t5/t5-lang.ts";

/**
 * Rewrites a TK_TAGGED_TEMPLATE whose arguments and callee are already desugared and returns the replacing TK_CALL. Reports an internal error if the arguments are not `[cooked, raw, ...substitutions]` (both arrays of
 * HK_LIT_STR) or the program has no `@lang templateObject`.
 */
export function desugarTaggedTemplate(
  work: WorkSeg, types: TypeTable, ed: HirEditor, tb: TirNodeBuilder, langItem: LangItemLookup | undefined,
  id: NodeId,
): ExprId {
  const argc = readCallArgCount(work, id);
  const cooked = argc >= 2 ? readCallArgAt(work, id, 0) : undefined;
  const raw = argc >= 2 ? readCallArgAt(work, id, 1) : undefined;
  if (cooked === undefined || raw === undefined || !isTemplateParts(work, cooked, true) || !isTemplateParts(work, raw, false)) {
    throw new Error(`t4 (${work.moduleKey}): a tagged template's arguments are not [cooked, raw, ...substitutions]`);
  }
  const item = langItem?.(work, types, TEMPLATE_OBJECT_LANG);
  if (item === undefined) {
    throw new Error(`t4 (${work.moduleKey}): a tagged template needs std's @lang ${TEMPLATE_OBJECT_LANG}, which is not in the program`);
  }
  const substs: ExprId[] = [];
  for (let i = 2; i < argc; i++) substs.push(readCallArgAt(work, id, i));
  const targs: LocalTypeId[] = [];
  for (let i = 0; i < readCallTypeArgCount(work, id); i++) targs.push(readCallTypeArgAt(work, id, i));
  const tag = work.slotA(id) as ExprId;
  const strArrTy = types.internArray(types.internString(), true);
  const cacheTy = types.internUnion([strArrTy, types.internUndefined()]);
  const name = synthDeclPath(work, "$tpl$");
  const cache = work.addDecl(name, name, DECL_GLOBAL, cacheTy, 0, NO_NODE);
  const make = ed.callDirect(strArrTy, item.ref, [cooked, raw]);
  const obj = ed.logical(strArrTy, LOP_NULLISH, ed.globalGet(cacheTy, cache), ed.globalSet(strArrTy, cache, make));
  return tb.call(work.typeOf(id), tag, [obj, ...substs], targs);
}

function isTemplateParts(work: WorkSeg, arr: ExprId, cooked: boolean): boolean {
  if (work.kindOf(arr) !== HK_ARRAY_LIT) return false;
  for (let i = 0; i < readSliceLen(work, arr); i++) {
    const kind = work.kindOf(readSliceAt(work, arr, i));
    if (kind !== HK_LIT_STR && !(cooked && kind === HK_LIT_UNDEF)) return false;
  }
  return true;
}
