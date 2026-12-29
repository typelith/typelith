// @typelith/compiler/fe direct calls of t5 to std language items (`@lang`): runtime operations only std implements (array slice / concat,
// dictionaries, typed array indexing, template objects, dynamic import, computed-key `in`) are bound by the front end straight to the language item declaration as HK_CALL_DIRECT;
// argument order and rest packing follow the item's own signature, once. The backend has no primitive-to-language-item relay.
// References to language items are given by worker-entry from StdIndex (T5BindOptions.langItem); std is always in a dev program,
// so a missing item is an internal error with no fallback implementation.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { NO_TYPE, asNodeId, type DefRef, type ExprId, type LocalTypeId, type NodeId } from "../../../hir/ids.ts";
import type { HirEditor } from "../../../hir/tree/ops.ts";
import { CONV_CHECK, FLAG_SELECTOR_KEY, HK_BLOCK_EXPR, HK_COND, HK_CONVERT, HK_LIT_STR, HK_LOGICAL, HK_SEQ } from "../../../hir/schema.ts";
import type { WorkSeg } from "../../../hir/tree/segment.ts";
import { TY_FUNC, TY_UNKNOWN, TY_VOID, TypeTable } from "../../../hir/types/types.ts";
import {
  LANG_ARRAY_CONCAT, LANG_ARRAY_SLICE, LANG_DELETE_PROPERTY, LANG_GET_ELEMENT, LANG_GET_PROPERTY, LANG_IN, LANG_REFLECT_HAS_MEMBER,
  LANG_SET_PROPERTY, LANG_SHADOW_READ,
} from "./t5-libbind.ts";

/**
 * Mark the string literals that flow into a dynamic property key of a node reachability reads by name (`k in o`, `o[k]`) so it
 * retains the members of that name.
 */
export function markSelectorKey(work: WorkSeg, id: NodeId): void {
  if (id === 0) return;
  const k = work.kindOf(id);
  if (k === HK_LIT_STR) work.setFlags(id, work.flagsOf(id) | FLAG_SELECTOR_KEY);
  else if (k === HK_CONVERT || k === HK_BLOCK_EXPR) markSelectorKey(work, asNodeId(work.slotA(id)));
  else if (k === HK_COND) {
    const off = work.slotB(id);
    markSelectorKey(work, asNodeId(work.extraAt(off)));
    markSelectorKey(work, asNodeId(work.extraAt(off + 1)));
  } else if (k === HK_LOGICAL) {
    markSelectorKey(work, asNodeId(work.slotA(id)));
    markSelectorKey(work, asNodeId(work.slotB(id)));
  } else if (k === HK_SEQ) markSelectorKey(work, asNodeId(work.slotB(id)));
}

/** Reference to a language item in this segment (an import record, or this module's own declaration) and its type (of this segment) */
export interface LangItemRef {
  readonly ref: DefRef;
  readonly type: LocalTypeId;
}

/** T5BindOptions.langItem: undefined when the program has no such item (no std) */
export type LangItemLookup = (work: WorkSeg, types: TypeTable, name: string) => LangItemRef | undefined;

/** Builds a call to language item `name` */
export type LangCall = (name: string, resTy: LocalTypeId, args: readonly ExprId[]) => ExprId;

function isCheckedNarrowTarget(table: TypeTable, t: LocalTypeId): boolean {
  const tag = t === NO_TYPE ? undefined : table.getType(TypeTable.unwrapLocalType(table, t))?.tag;
  return tag !== undefined && tag !== TY_UNKNOWN && tag !== TY_VOID;
}

/**
 * Return type of a language item (a std function declaration with one signature). Failing to get it means an upstream gap (StdIndex / worker-entry gave no item type, or std added an overload):
 * an ICE, rather than silently typing the node at the call site and losing the checked narrowing.
 */
function returnTypeOf(work: WorkSeg, table: TypeTable, name: string, fnTy: LocalTypeId): LocalTypeId {
  const e = fnTy !== NO_TYPE ? table.getType(TypeTable.unwrapLocalType(table, fnTy)) : undefined;
  if (e?.tag !== TY_FUNC || e.signatures.length !== 1) {
    throw new Error(`[ICE] t5 (${work.moduleKey}): std's @lang ${name} has no single-signature function type`);
  }
  return e.signatures[0]!.returnType;
}

function itemOf(work: WorkSeg, table: TypeTable, lookup: LangItemLookup | undefined, name: string): LangItemRef {
  const item = lookup?.(work, table, name);
  if (item === undefined) {
    throw new Error(`t5 (${work.moduleKey}): needs std's @lang ${name}, which is not in the program (std is always compiled with the program)`);
  }
  return item;
}

export function makeLangCall(work: WorkSeg, table: TypeTable, ed: HirEditor, lookup: LangItemLookup | undefined): LangCall {
  return (name, resTy, args): ExprId => {
    const item = itemOf(work, table, lookup, name);
    const ret = returnTypeOf(work, table, name, item.type);
    // A literal key names its member at the site; reachability judges the key through the lang item's body (fe/assemble/open-keys.ts).
    const keyAt = name === LANG_IN ? 0 : name === LANG_GET_PROPERTY || name === LANG_SET_PROPERTY || name === LANG_DELETE_PROPERTY || name === LANG_REFLECT_HAS_MEMBER ? 1 : -1;
    if (keyAt >= 0 && args[keyAt] !== undefined) markSelectorKey(work, args[keyAt]!);
    const call = ed.callDirect(ret, item.ref, args);
    // The item returns unknown (dynamic key read `@lang getProperty`, typed array indexing) while the node type is narrowed to number / boolean / string / array: the data is unchecked,
    // so narrow with a check (`Record<string, number>` written through an unknown alias with a string throws TypeError on read; own/dev-record-dictionary).
    // `shadowRead` is the named member read it replaces (its fallback operand is that read): an absent or setter-only
    // member gives undefined and a lying structural view gives the stored value, both narrowed only where a consumer
    // unboxes them. Checking the call against the site's flow type here would make the
    // read itself throw (soundness/c02_setter_only, c06_bool_view, own/obj-destructure).
    if (name !== LANG_SHADOW_READ && table.getType(TypeTable.unwrapLocalType(table, ret))?.tag === TY_UNKNOWN && isCheckedNarrowTarget(table, resTy)) {
      // An absent key (an element out of range) returns undefined even with noUncheckedIndexedAccess disabled.
      const target = name === LANG_GET_PROPERTY || name === LANG_GET_ELEMENT ? table.internUnion([resTy, table.internUndefined()]) : resTy;
      return ed.convert(target, CONV_CHECK, call);
    }
    if (ret !== resTy) work.setType(call, resTy);
    return call;
  };
}

/** `a.slice(start)` (`@lang arraySlice`, result is a new array) */
export function langSlice(lang: LangCall, ed: HirEditor, table: TypeTable, resTy: LocalTypeId, arr: ExprId, start: number): ExprId {
  return lang(LANG_ARRAY_SLICE, resTy, [arr, ed.litNum(table.internNumber(), start)]);
}

/** `segs[0].concat(...segs.slice(1))` (`@lang arrayConcat(a, ...items)`: rest arguments are packed here; result is a new array) */
export function langConcat(lang: LangCall, ed: HirEditor, table: TypeTable, resTy: LocalTypeId, segs: readonly ExprId[]): ExprId {
  const items = ed.arrayLit(table.internArray(table.internUnknown(), false), segs.slice(1));
  return lang(LANG_ARRAY_CONCAT, resTy, [segs[0]!, items]);
}
