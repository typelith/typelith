// The host side of the generated subtype checker (subtype.gen.ts, from formal/LithFormal/EngineTypes/Subtype.lean):
// the TypeContext it queries and the JS UTF-16 template-literal span matching , which stays out of Lean.

import type { DefKey, LocalTypeId } from "../ids.ts";
import { entryOf, expandFiniteStrings, SUBTYPE_FUEL } from "./subtype.gen.ts";
import { LIT_STRING, TY_BOOLEAN, TY_LIT, TY_NUMBER, TY_STRING, TY_UNION, TY_UNKNOWN, type TemplateSpan, type TypeEntry, type TypeTable } from "./types.ts";

export type VarianceKind = "invariant" | "covariant" | "contravariant" | "bivariant";

export type ConvertKind = "noop" | "widen" | "check";

/**
 * Read-only type queries, generic over the type id (LocalTypeId for one TypeTable, ProgramTypeId for the program pool).
 * A TypeTable is itself a TypeContext<LocalTypeId>.
 */
export interface TypeContext<Id extends number = LocalTypeId> {
  getType(id: Id): TypeEntry<Id> | undefined;

  /** The type arguments of supDef when subDef(subArgs) is (or extends) supDef; undefined without that relation. */
  projectSuperclassArgs?(subDef: DefKey, subArgs: readonly Id[], supDef: DefKey): readonly Id[] | undefined;

  /** Nominal inheritance (used when projectSuperclassArgs is absent). */
  isSubclassOf?(subDef: DefKey, supDef: DefKey): boolean;

  /** Variance of a class or interface type parameter (invariant when absent, TSS1035). */
  getTypeParamVariance?(def: DefKey, paramIndex: number): VarianceKind;

  /** An interface as a structural object type id. */
  expandIface?(def: DefKey, typeArgs: readonly Id[]): Id | undefined;

  /** A class or interface as a structural object type id (class <: iface / structural object). */
  expandNominalStructure?(def: DefKey, typeArgs: readonly Id[]): Id | undefined;
}

export function createTableContext(
  table: TypeTable,
  hooks?: Omit<TypeContext<LocalTypeId>, "getType">,
): TypeContext<LocalTypeId> {
  return {
    getType: (id: LocalTypeId) => table.getType(id),
    ...(hooks?.projectSuperclassArgs !== undefined ? { projectSuperclassArgs: hooks.projectSuperclassArgs } : {}),
    ...(hooks?.isSubclassOf !== undefined ? { isSubclassOf: hooks.isSubclassOf } : {}),
    ...(hooks?.getTypeParamVariance !== undefined ? { getTypeParamVariance: hooks.getTypeParamVariance } : {}),
    ...(hooks?.expandIface !== undefined ? { expandIface: hooks.expandIface } : {}),
    ...(hooks?.expandNominalStructure !== undefined ? { expandNominalStructure: hooks.expandNominalStructure } : {}),
  };
}

/** Whether `text` matches the template `head${span0}lit0${span1}lit1…`. */
export function matchTemplate<Id extends number>(
  ctx: TypeContext<Id>,
  text: string,
  head: string,
  spans: readonly TemplateSpan<Id>[],
): boolean {
  return text.startsWith(head) && matchSpans(ctx, text, head.length, spans, 0);
}

function matchSpans<Id extends number>(
  ctx: TypeContext<Id>,
  text: string,
  pos: number,
  spans: readonly TemplateSpan<Id>[],
  idx: number,
): boolean {
  if (idx >= spans.length) return pos === text.length;
  const sp = spans[idx]!;
  const choices = expandFiniteStrings(SUBTYPE_FUEL, ctx, [], sp.type);
  if (choices !== undefined) {
    for (const ch of choices) {
      const seg = ch + sp.literal;
      if (text.startsWith(seg, pos) && matchSpans(ctx, text, pos + seg.length, spans, idx + 1)) return true;
    }
    return false;
  }

  // string / number / boolean holes: try every end of the hole the following literal allows.
  const lit = sp.literal;
  if (idx === spans.length - 1 && lit.length === 0) return holeAdmits(ctx, text.slice(pos), sp.type);
  let searchFrom = pos;
  while (searchFrom <= text.length) {
    const found = lit.length === 0 ? searchFrom : text.indexOf(lit, searchFrom);
    if (found < 0) break;
    if (holeAdmits(ctx, text.slice(pos, found), sp.type) && matchSpans(ctx, text, found + lit.length, spans, idx + 1)) {
      return true;
    }
    searchFrom = found + 1;
  }
  return false;
}

/** Whether a template hole of type `id` can print as `piece`. */
function holeAdmits<Id extends number>(ctx: TypeContext<Id>, piece: string, id: Id): boolean {
  const e = entryOf(ctx, id);
  if (!e) return false;
  if (e.tag === TY_STRING || e.tag === TY_UNKNOWN) return true;
  if (e.tag === TY_BOOLEAN) return piece === "true" || piece === "false";
  if (e.tag === TY_NUMBER) return piece.trim().length > 0 && !Number.isNaN(Number(piece));
  if (e.tag === TY_LIT && e.lit.kind === LIT_STRING) return piece === e.lit.value;
  if (e.tag === TY_UNION) return e.members.some((m) => holeAdmits(ctx, piece, m));
  return false;
}
