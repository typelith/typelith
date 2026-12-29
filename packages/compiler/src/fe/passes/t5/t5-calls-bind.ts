import { callable } from "../../structure.ts";
// @typelith/compiler/fe part of t5-bind: the arrow function synthesized for `.bind`.
//
// `fn.bind(r, a..)` lowers to `{ const $f = fn, $a = a..; (P..) => $f(a.., P..) }`. The parameter list of the arrow must match its node type
// (the type of the bind result, usually the checker's `(...args: B) => R`, tuple rest) item by item: call sites pack arguments by that type (t5-rest.ts,
// a tuple rest takes an HK_TUPLE_LIT) and the closure entry unpacks argv by it. So first fix the arrow type T (resTy if present, else the parameters of the bound function
// minus the bound arguments, expanded), then build parameters from the signature of T: one per fixed parameter, one for a rest parameter (array or tuple).
// In the body, "bound arguments ++ fixed parameters of the arrow" form the argument stream F and the rest parameter its tail T (a tuple is an array too); the stream is
// recut by the signature of the bound function: fixed parameters take F[i] (T[i - |F|] when short) and the rest parameter takes the rest of F ++ the rest of T (array literal / slice / concat,
// tuple rest likewise by tuple type). Thus the arrow type equals its parameter list and the inner call's arguments equal the bound function's signature; each side keeps the HIR convention.
// No node:* dependency, no TS enum, no mutable module state.

import { NO_TYPE, type BindingId, type ExprId, type LocalTypeId } from "../../../hir/ids.ts";
import type { HirEditor, TirNodeBuilder } from "../../../hir/tree/ops.ts";
import type { ConvKind } from "../../../hir/schema.ts";
import { BIND_PARAM, type WorkSeg } from "../../../hir/tree/segment.ts";
import { TUP_OPT, TUP_REST, TY_ARRAY, TY_TUPLE, type FuncSig, TypeTable } from "../../../hir/types/types.ts";
import { expandRestParams } from "../../shared/typemodel.ts";
import { langConcat, langSlice, type LangCall } from "./t5-lang.ts";

export interface BoundArrowPlan {
  readonly boundFnTy: LocalTypeId;
  readonly retTy: LocalTypeId;
  readonly paramIdents: readonly ExprId[];
  readonly innerCallArgs: readonly ExprId[];
}

/** First signature of a function type (TY_FUNC, or an object with call signatures) */
export function firstSigOf(table: TypeTable, ty: LocalTypeId): FuncSig<LocalTypeId> | undefined {
  return callable(table, ty);
}

/** Type read from element k of an array / tuple type (includes undefined for out of range or optional elements) */
function elemTypeAt(table: TypeTable, arrTy: LocalTypeId, k: number): LocalTypeId {
  const e = table.getType(TypeTable.unwrapLocalType(table, arrTy));
  if (e?.tag === TY_ARRAY) return e.elem;
  if (e?.tag === TY_TUPLE) {
    let restEl: LocalTypeId = NO_TYPE;
    for (let i = 0; i < e.elements.length; i++) {
      const el = e.elements[i]!;
      if (el.kind === TUP_REST) { restEl = el.type; break; }
      if (i === k) return el.kind === TUP_OPT ? table.internUnion([el.type, table.internUndefined()]) : el.type;
    }
    if (restEl !== NO_TYPE) return table.internUnion([restEl, table.internUndefined()]);
    return table.internUndefined();
  }
  return table.internUnknown();
}

/**
 * Builds the arrow function of `.bind`: returns its type, parameters (TK_IDENT, in order) and the arguments of the inner call (without this_val; the caller adds
 * the receiver in front when needed and sets FLAG_CALL_THIS). boundTmps are snapshot locals of the bound arguments.
 */
export function planBoundArrow(
  work: WorkSeg, ed: HirEditor, tb: TirNodeBuilder, table: TypeTable, lang: LangCall, nextSeq: () => number,
  boundTmps: readonly { readonly bind: BindingId; readonly typeId: LocalTypeId }[],
  calleeSigTy: LocalTypeId, resTy: LocalTypeId,
  classify: (from: LocalTypeId, to: LocalTypeId) => ConvKind,
): BoundArrowPlan {
  const target = firstSigOf(table, calleeSigTy);
  let boundFnTy = firstSigOf(table, resTy) !== undefined ? resTy : NO_TYPE;
  // the checker types `.bind` only on CallableFunction, so the callee always has a call signature (the signature-less fallback was
  // unreachable over the corpus, fuzz-mir 1..400 and the front-end tests)
  if (target === undefined) throw new Error("t5: .bind of a callee without a call signature");
  if (boundFnTy === NO_TYPE) {
    // No result type: the parameters of the bound function minus the bound arguments, expanded (no tuple rest left).
    const remaining = expandRestParams(table, target).slice(boundTmps.length);
    boundFnTy = table.internFunc([{ params: remaining, returnType: target.returnType }]);
  }
  const own = firstSigOf(table, boundFnTy)!;
  const retTy = own.returnType !== NO_TYPE ? own.returnType : target.returnType !== NO_TYPE ? target.returnType : table.internUnknown();

  // Parameters of the arrow: match own.params item by item.
  const paramIdents: ExprId[] = [];
  const F: ExprId[] = boundTmps.map((t) => tb.ident(t.typeId, t.bind));
  let tail: { readonly read: () => ExprId; readonly ty: LocalTypeId } | undefined;
  for (const p of own.params) {
    const b = work.addBind(`$t5_bp${nextSeq()}`, p.type, BIND_PARAM);
    paramIdents.push(tb.ident(p.type, b));
    if (p.rest) tail = { read: () => tb.ident(p.type, b), ty: p.type };
    else F.push(tb.ident(p.type, b));
  }

  const numTy = table.internNumber();
  const argAt = (i: number, paramTy: LocalTypeId): ExprId | undefined => {
    if (i < F.length) return F[i]!;
    if (tail === undefined) return undefined;
    const k = i - F.length;
    const elTy = elemTypeAt(table, tail.ty, k);
    const read = ed.elem(elTy, tail.read(), ed.litNum(numTy, k));
    return paramTy === NO_TYPE || paramTy === elTy ? read : ed.convert(paramTy, classify(elTy, paramTy), read);
  };
  /** The part of the argument stream from i on, built as a value of restTy (array or tuple) */
  const restFrom = (i: number, restTy: LocalTypeId): ExprId => {
    const isTuple = table.getType(TypeTable.unwrapLocalType(table, restTy))?.tag === TY_TUPLE;
    const lit = (xs: readonly ExprId[]): ExprId => (isTuple ? ed.tupleLit(restTy, xs) : ed.arrayLit(restTy, xs));
    if (tail === undefined) return lit(F.slice(i));
    if (i >= F.length) return langSlice(lang, ed, table, restTy, tail.read(), i - F.length);
    return langConcat(lang, ed, table, restTy, [ed.arrayLit(table.internArray(table.internUnknown(), false), F.slice(i)), tail.read()]);
  };

  const innerCallArgs: ExprId[] = [];
  const tps = target.params;
  for (let i = 0; i < tps.length; i++) {
    const p = tps[i]!;
    if (p.rest) {
      while (innerCallArgs.length < i) innerCallArgs.push(ed.litUndef(table.internUndefined()));
      innerCallArgs.push(restFrom(i, p.type));
      break;
    }
    const a = argAt(i, p.type);
    if (a === undefined) {
      // Arguments are used up: if a rest parameter follows, pad with undefined, else stop (missing optional parameters take defaults as usual).
      if (!tps.some((q) => q.rest)) break;
      continue;
    }
    while (innerCallArgs.length < i) innerCallArgs.push(ed.litUndef(table.internUndefined()));
    innerCallArgs.push(a);
  }
  return { boundFnTy, retTy, paramIdents, innerCallArgs };
}
