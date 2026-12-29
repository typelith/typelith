// Facts over both local and program type tables. Paths, not whole traversals, own cycle cuts:
// the same leaf can participate in two different intersection arms.
import { TY_TPARAM, TY_DELAYED, TY_INTERSECTION, TY_UNION, TY_OBJECT, TY_FUNC, TY_IFACE,
  TY_ARRAY, TY_CLASS, TY_TUPLE, TY_UNKNOWN, TY_VOID, TY_UNDEFINED, type TypeEntry, type FuncSig } from "../hir/types/types.ts";

type Lookup<I extends number> = { getType(id: I): TypeEntry<I> | undefined };

export function structuralFold<I extends number, R>(
  types: Lookup<I>, root: I, unknown: R,
  leaf: (entry: TypeEntry<I>, id: I) => R,
  combine: (parts: readonly R[], intersection: boolean) => R,
): R {
  const active = new Set<I>();
  function visit(id: I): R {
    if (!id || active.has(id)) return unknown;
    const e = types.getType(id);
    if (!e) return unknown;
    active.add(id);
    let result: R;
    if (e.tag === TY_TPARAM) result = visit(e.constraint);
    else if (e.tag === TY_DELAYED && e.resolved) result = visit(e.resolved);
    else if (e.tag === TY_UNION || e.tag === TY_INTERSECTION) result = combine(e.members.map(visit), e.tag === TY_INTERSECTION);
    else result = leaf(e, id);
    active.delete(id);
    return result;
  }
  return visit(root);
}

export function allowsUndefined<I extends number>(types: Lookup<I>, id: I, uncertain: boolean, guard?: (id: I) => boolean): boolean {
  return structuralFold<I, boolean>(types, id, uncertain,
    (e, leaf) => guard ? guard(leaf) : e.tag === TY_UNDEFINED || e.tag === TY_VOID || e.tag === TY_UNKNOWN,
    (parts, intersection) => intersection ? parts.every(Boolean) : parts.some(Boolean));
}

export function objectBrand<I extends number>(e: TypeEntry<I>): boolean {
  return e.tag === TY_ARRAY || e.tag === TY_TUPLE || e.tag === TY_CLASS || e.tag === TY_IFACE || e.tag === TY_OBJECT;
}

export function callable<I extends number>(types: Lookup<I>, id: I,
  expand?: (entry: Extract<TypeEntry<I>, { tag: typeof TY_IFACE }>) => TypeEntry<I> | undefined,
): FuncSig<I> | undefined {
  return structuralFold<I, FuncSig<I> | undefined>(types, id, undefined, entry => {
    const e = entry.tag === TY_IFACE ? expand?.(entry) : entry;
    return e?.tag === TY_FUNC ? e.signatures[0] : e?.tag === TY_OBJECT ? e.callSignatures[0] : undefined;
  }, (parts, intersection) => intersection ? parts.find(p => p !== undefined) : undefined);
}
