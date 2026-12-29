// Type-parameter substitution over a segment's type table: a generic signature's types with its parameters bound (the verifier's
// call checks, and TypeQueries.instantiateParams for macros).
import { NO_TYPE, type LocalTypeId } from "../ids.ts";
import {
  TY_ARRAY, TY_CLASS, TY_FUNC, TY_IFACE, TY_NULL, TY_OBJECT, TY_TPARAM, TY_TUPLE, TY_UNDEFINED, TY_UNION,
} from "./type-tags.ts";
import { TypeTable, type FuncTypeParam } from "./types.ts";
import { internTypeEntry, remapTypeEntryIds } from "../wire/type-wire.ts";

/**
 * Bind type parameters by type id (`byId`) or by `owner#index` (`byOwnerIndex`); a type that mentions none keeps its id. A recursive
 * type closes over its own instance through a reserved slot, as in ForeignTypeImporter, never over the template.
 */
export function substituteLocalType(
  table: TypeTable,
  root: LocalTypeId,
  byId: ReadonlyMap<LocalTypeId, LocalTypeId>,
  byOwnerIndex: ReadonlyMap<string, LocalTypeId>,
): LocalTypeId {
  const done = new Map<LocalTypeId, LocalTypeId>(); // detour-ok: memo of one substitution
  const open = new Map<LocalTypeId, LocalTypeId>(); // detour-ok: types under construction -> the slot a cycle asked for
  const bound = (id: LocalTypeId): LocalTypeId | undefined => {
    const entry = table.getType(id);
    return byId.get(id) ?? (entry?.tag === TY_TPARAM ? byOwnerIndex.get(`${entry.owner}#${entry.index}`) : undefined);
  };
  const mentionsBound = (id: LocalTypeId): boolean => {
    const seen = new Set([id]); // detour-ok: visited set of one walk
    for (const t of seen) {
      if (bound(t) !== undefined) return true;
      const entry = table.getType(t);
      if (entry !== undefined && entry.tag !== TY_TPARAM) remapTypeEntryIds(entry, child => { seen.add(child); return child; }, NO_TYPE);
    }
    for (const t of seen) done.set(t, t);
    return false;
  };
  const visit = (id: LocalTypeId): LocalTypeId => {
    const known = id === NO_TYPE ? id : bound(id) ?? done.get(id);
    if (known !== undefined) return known;
    let slot = open.get(id);
    if (slot !== undefined) {
      if (slot === NO_TYPE) open.set(id, slot = table.reserveSlot());
      return slot;
    }
    const entry = table.getType(id);
    if (entry === undefined || !mentionsBound(id)) return id;
    open.set(id, NO_TYPE);
    const built = internTypeEntry(table, remapTypeEntryIds(entry, visit, NO_TYPE));
    slot = open.get(id)!;
    open.delete(id);
    const out = slot === NO_TYPE ? built : table.fillSlot(slot, table.getType(built)!);
    done.set(id, out);
    return out;
  };
  return visit(root);
}

/** Structural pattern match of `patternId` against `actualId` to infer omitted call/JSX type arguments. */
export function inferTypeArgs(
  table: TypeTable,
  patternId: LocalTypeId,
  actualId: LocalTypeId,
  tpParamIds: ReadonlySet<LocalTypeId>,
  tpOwnerKeys: ReadonlySet<string>,
  byId: Map<LocalTypeId, LocalTypeId>,
  byKey: Map<string, LocalTypeId>,
  depth = 0,
): void {
  if (patternId === NO_TYPE || actualId === NO_TYPE || depth > 16) return;
  if (tpParamIds.has(patternId)) {
    if (!byId.has(patternId)) byId.set(patternId, actualId);
    const pe = table.getType(patternId);
    if (pe?.tag === TY_TPARAM && !byKey.has(`${pe.owner}#${pe.index}`)) byKey.set(`${pe.owner}#${pe.index}`, actualId);
    return;
  }
  const pat = table.getType(TypeTable.unwrapLocalType(table, patternId));
  if (!pat) return;
  if (pat.tag === TY_TPARAM) {
    const key = `${pat.owner}#${pat.index}`;
    if (tpOwnerKeys.has(key) && !byKey.has(key)) byKey.set(key, actualId);
    return;
  }
  const act = table.getType(TypeTable.unwrapLocalType(table, actualId));
  if (!act) return;
  const rec = (p: LocalTypeId, a: LocalTypeId): void => inferTypeArgs(table, p, a, tpParamIds, tpOwnerKeys, byId, byKey, depth + 1);
  if (pat.tag === TY_ARRAY && act.tag === TY_ARRAY) rec(pat.elem, act.elem);
  else if (pat.tag === TY_TUPLE && act.tag === TY_TUPLE) {
    for (let i = 0, n = Math.min(pat.elements.length, act.elements.length); i < n; i++) rec(pat.elements[i]!.type, act.elements[i]!.type);
  } else if ((pat.tag === TY_CLASS || pat.tag === TY_IFACE) && act.tag === pat.tag && pat.def === act.def) {
    for (let i = 0, n = Math.min(pat.typeArgs.length, act.typeArgs.length); i < n; i++) rec(pat.typeArgs[i]!, act.typeArgs[i]!);
  } else if (pat.tag === TY_FUNC && act.tag === TY_FUNC && pat.signatures.length === 1 && act.signatures.length === 1) {
    const ps = pat.signatures[0]!, as = act.signatures[0]!;
    for (let i = 0, n = Math.min(ps.params.length, as.params.length); i < n; i++) rec(ps.params[i]!.type, as.params[i]!.type);
    rec(ps.returnType, as.returnType);
  } else if (pat.tag === TY_OBJECT && act.tag === TY_OBJECT) {
    for (const pm of pat.members) {
      if (pm.sym !== 0) continue;
      const am = act.members.find((m) => m.sym === 0 && m.name === pm.name);
      if (am !== undefined) rec(pm.type, am.type);
    }
  } else if (pat.tag === TY_UNION && act.tag !== TY_UNDEFINED && act.tag !== TY_NULL) {
    const nonNull = pat.members.filter((m) => {
      const t = table.getType(TypeTable.unwrapLocalType(table, m))?.tag;
      return t !== TY_UNDEFINED && t !== TY_NULL;
    });
    if (nonNull.length === 1) rec(nonNull[0]!, actualId);
  }
}

/** Resolve defaults (and optional constraint/unknown fallbacks) in declaration order without reading later bindings. */
export function bindTypeArguments(
  table: TypeTable, params: readonly FuncTypeParam[], explicit: readonly LocalTypeId[],
  byId: Map<LocalTypeId, LocalTypeId>, byKey: Map<string, LocalTypeId>, fallbackToConstraint = false,
): boolean {
  if (explicit.length > params.length) return false;
  const slots = params.map((tp, i) => {
    const entry = table.getType(tp.paramId);
    const key = entry?.tag === TY_TPARAM ? `${entry.owner}#${entry.index}` : undefined;
    const supplied = explicit[i] ?? byId.get(tp.paramId) ?? (key === undefined ? undefined : byKey.get(key));
    return { tp, key, supplied };
  });
  byId.clear();
  byKey.clear();
  for (const { tp, key, supplied } of slots) {
    let chosen = supplied ?? substituteLocalType(table, tp.defaultType, byId, byKey);
    if (chosen === NO_TYPE && fallbackToConstraint) {
      chosen = tp.constraint !== NO_TYPE ? substituteLocalType(table, tp.constraint, byId, byKey) : table.internUnknown();
    }
    if (chosen === NO_TYPE) return false;
    if (tp.paramId !== NO_TYPE) byId.set(tp.paramId, chosen);
    if (key !== undefined) byKey.set(key, chosen);
  }
  return true;
}
