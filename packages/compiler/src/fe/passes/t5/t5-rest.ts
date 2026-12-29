// @typelith/compiler/fe t5-bind: call sites pack the arguments of a rest parameter into one array.
//
// HIR convention: a rest parameter (`...b: T[]`) takes one array. When the callee signature has one, arguments from index r (its position) on are packed into
// `HK_ARRAY_LIT` (`HK_TUPLE_LIT` when the rest type is a tuple), and optional arguments missing before r are filled with `undefined` (defaults still apply).
// Direct calls pack by the implementation signature of the callee declaration (overload signatures only give literals their context); calls
// bound to a std implementation pack by the implementation's signature (packFlat in t5-stdbind.ts); both pack once. With several call signatures, the one with a rest parameter is used (positions must agree).
// Calls with a dynamic spread do not come here (lowerCallArguments in t5-calls cuts the spread result into fixed arguments + rest array by signature).
//
// Exception (no packing): when the program has no std, calls of ambient lib members (receiver is a lib global or its type's owner is in lib, or the callee / `new` target
// is a lib global) are left as they are: dev host stubs (`console.log` etc.) read arguments as written. With std in the program these calls are bound to
// std implementations in t5 (t5-stdbind.ts) and packed by the implementation signature.
// No node:* dependency, no TS enum, no mutable module state.

import { NO_TYPE, type ExprId, type LocalTypeId, type ModuleKey, type NodeId } from "../../../hir/ids.ts";
import { readPropObject, type HirEditor } from "../../../hir/tree/ops.ts";
import { HK_PROP, TK_CALL, TK_NEW } from "../../../hir/schema.ts";
import type { ReadableSeg } from "../../../hir/tree/segment.ts";
import { TY_ARRAY, TY_FUNC, TY_OBJECT, TY_TUPLE, type FuncSig, TypeTable } from "../../../hir/types/types.ts";
import { libGlobalOfExpr, libOwnersOfType } from "../../assemble/stdlib.ts";
import { extractExpandedSigPlan } from "../../shared/typemodel.ts";

/** Handling of rest parameters for arguments: keep (primitives) / pack except ambient lib members (see file header) / always pack */
export const REST_KEEP = 0 as const;
export const REST_PACK = 1 as const;
export const REST_PACK_ALWAYS = 2 as const;
/**
 * Indirect call (HK_CALL_CLOSURE): arguments are always flat. Rest arguments are not packed by the caller's static signature; static spreads are flattened and a dynamic spread becomes one
 * array as the last argument marked FLAG_CALL_SPREAD (the backend flattens it into argv); the callee's closure adapter entry packs rest parameters by its own declaration.
 */
export const REST_FLAT = 3 as const;
export type RestMode = typeof REST_KEEP | typeof REST_PACK | typeof REST_PACK_ALWAYS | typeof REST_FLAT;

/** Whether the callee of a call site (TK_CALL / TK_NEW) is an ambient lib member (libModules: lib modules that do not pack; absent means no exception) */
export function isLibAmbientCallSite(
  seg: ReadableSeg, table: TypeTable, callSiteId: NodeId, libModules: ReadonlySet<ModuleKey> | undefined,
): boolean {
  if (libModules === undefined || libModules.size === 0) return false;
  const k = seg.kindOf(callSiteId);
  if (k !== TK_CALL && k !== TK_NEW) return false;
  const callee = seg.slotA(callSiteId) as NodeId;
  if (libGlobalOfExpr(seg, callee, libModules) !== undefined) return true;
  if (k === TK_CALL && seg.kindOf(callee) === HK_PROP) {
    const prop = seg.at(callee, HK_PROP);
    const recv = readPropObject(seg, prop) as NodeId;
    if (libGlobalOfExpr(seg, recv, libModules) !== undefined) return true;
    const owners = new Set<string>();
    libOwnersOfType(table, seg.typeOf(recv), libModules, owners);
    return owners.size > 0;
  }
  return false;
}

/** Rest parameter of the callee signature: position and type (type arguments substituted); undefined without one or when overloads disagree */
export function restParamOf(table: TypeTable, sigTypeId: LocalTypeId): { index: number; type: LocalTypeId } | undefined {
  if (sigTypeId === NO_TYPE) return undefined;
  const entry = table.getType(TypeTable.unwrapLocalType(table, sigTypeId));
  const sigs: readonly FuncSig<LocalTypeId>[] | undefined =
    entry?.tag === TY_FUNC ? entry.signatures : entry?.tag === TY_OBJECT ? entry.callSignatures : undefined;
  if (sigs === undefined) return undefined;
  let index = -1;
  let raw: LocalTypeId = NO_TYPE;
  for (let s = 0; s < sigs.length; s++) {
    const ps = sigs[s]!.params;
    for (let i = 0; i < ps.length; i++) {
      if (!ps[i]!.rest) continue;
      if (index >= 0 && index !== i) return undefined;
      index = i;
      if (raw === NO_TYPE) raw = ps[i]!.type;
    }
  }
  if (index < 0) return undefined;
  const rawEntry = table.getType(TypeTable.unwrapLocalType(table, raw));
  if (rawEntry?.tag === TY_TUPLE) return { index, type: raw };
  const plan = extractExpandedSigPlan(table, sigTypeId);
  const substituted = plan?.hasRest === true ? plan.restArrayType : raw;
  const arr = table.getType(TypeTable.unwrapLocalType(table, substituted));
  return { index, type: arr?.tag === TY_ARRAY ? substituted : table.internArray(table.internUnknown(), false) };
}

/**
 * Packs rest arguments by the callee signature (`args` correspond to the signature's parameters in order): optional arguments missing before the rest parameter get `undefined`, the following ones go into one array;
 * unchanged when the signature has no rest parameter.
 */
export function packRestArgs(ed: HirEditor, table: TypeTable, args: readonly ExprId[], sigTypeId: LocalTypeId): readonly ExprId[] {
  const rest = restParamOf(table, sigTypeId);
  if (rest === undefined) return args;
  const out = args.slice(0, rest.index);
  while (out.length < rest.index) {
    out.push(ed.litUndef(table.internUndefined()));
  }
  const tail = args.slice(rest.index);
  const isTuple = table.getType(TypeTable.unwrapLocalType(table, rest.type))?.tag === TY_TUPLE;
  out.push(isTuple ? ed.tupleLit(rest.type, tail) : ed.arrayLit(rest.type, tail));
  return out;
}
