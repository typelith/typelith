// @typelith/compiler/fe pure type model queries shared by t5-bind: unwrapping delayed types, nullable /
// string / array / dictionary / callable tests, declared field lookup, call signature expansion plans and dynamic import namespace types. Only reads the type table and
// the whole-program index; builds no nodes.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { NO_TYPE, splitDefKey, type LocalTypeId, type ModuleKey } from "../../hir/ids.ts";
import { LIT_BIGINT, LIT_NUMBER, LIT_STRING, MEM_METHOD, OBJ_FLAG_NONNULLISH_TOP, TUP_OPT, TUP_REQ, TUP_REST, TY_ARRAY, TY_BIGINT, TY_CLASS, TY_ENUM, TY_FUNC, TY_IFACE, TY_INTERSECTION, TY_LIT, TY_MACHINE, TY_NULL, TY_NUMBER, TY_OBJECT, TY_STRING, TY_TEMPLATE, TY_TPARAM, TY_TUPLE, TY_UNDEFINED, TY_UNION, TY_VOID, type TypeEntry, type FuncSig, TypeTable } from "../../hir/types/types.ts";
import type { ForeignTypeImporter, ProgramIndex } from "../assemble/program.ts";

export const unwrapLocalType = TypeTable.unwrapLocalType;

export interface ExpandedSigPlan {
  readonly fixedParamTypes: readonly LocalTypeId[];
  readonly optionalCount: number; // of the fixed ones
  readonly hasRest: boolean;
  readonly restArrayType: LocalTypeId;
  readonly returnType: LocalTypeId;
}

/** Universal predicates require a nonempty union. Nullish admission is existential
 * and includes unconstrained parameters. T4 array iteration ignores constraints. */
export function matchLocalType(table: TypeTable, id: LocalTypeId, leaf: (e: TypeEntry<LocalTypeId>) => boolean,
  mode: "all" | "any" | "concrete" = "all", depth = 0): boolean {
  if (id === NO_TYPE || depth > 16) return false;
  const e = table.getType(TypeTable.unwrapLocalType(table, id));
  if (!e) return false;
  const matches = (t: LocalTypeId) => matchLocalType(table, t, leaf, mode, depth + 1);
  if (e.tag === TY_TPARAM && mode !== "concrete") return e.constraint === NO_TYPE ? mode === "any" : matches(e.constraint);
  if (e.tag !== TY_UNION) return leaf(e);
  return mode === "any" ? e.members.some(matches) : e.members.length > 0 && e.members.every(matches);
}

export function isStringLikeLocalType(table: TypeTable, id: LocalTypeId, depth = 0): boolean {
  return matchLocalType(table, id, e => e.tag === TY_STRING || e.tag === TY_TEMPLATE ||
    (e.tag === TY_LIT && e.lit.kind === LIT_STRING) ||
    (e.tag === TY_ENUM && e.members.length > 0 && e.members.every(m => m.kind === LIT_STRING)), "all", depth);
}

export function getFixedTupleElements(
  typeTable: TypeTable,
  typeId: LocalTypeId,
): readonly LocalTypeId[] | undefined {
  if (typeId === NO_TYPE) return undefined;
  const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, typeId));
  if (entry === undefined || entry.tag !== TY_TUPLE) return undefined;
  const out: LocalTypeId[] = [];
  for (let i = 0; i < entry.elements.length; i++) {
    const el = entry.elements[i]!;
    if (el.kind !== TUP_REQ || el.variadic) return undefined;
    out.push(el.type);
  }
  return out;
}

/**
 * The keys a key type admits when it is a finite union of string / number literal types (enum members included):
 * each literal once, in union order; undefined for any other key type (string, number, type parameters, …).
 */
export function finiteLiteralKeys(typeTable: TypeTable, typeId: LocalTypeId, depth = 0): readonly (string | number)[] | undefined {
  if (typeId === NO_TYPE || depth > 16) return undefined;
  const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, typeId));
  if (entry === undefined) return undefined;
  if (entry.tag === TY_LIT) {
    if (entry.lit.kind === LIT_STRING || entry.lit.kind === LIT_NUMBER) return [entry.lit.value];
    return undefined;
  }
  if (entry.tag === TY_ENUM) {
    const members = entry.memberName === "" ? entry.members : entry.members.filter((m) => m.name === entry.memberName);
    if (members.length === 0) return undefined;
    return members.map((m) => (m.kind === LIT_NUMBER ? m.numValue : m.strValue));
  }
  if (entry.tag === TY_UNION && entry.members.length > 0) {
    const out: (string | number)[] = [];
    const seen = new Set<string | number>(); // detour-ok: O(K) union literal key dedup replacing O(K^2) out.some
    let hasPosZero = false;
    let hasNegZero = false;
    for (let i = 0; i < entry.members.length; i++) {
      const keys = finiteLiteralKeys(typeTable, entry.members[i]!, depth + 1);
      if (keys === undefined) return undefined;
      for (let j = 0; j < keys.length; j++) {
        const k = keys[j]!;
        if (k === 0) {
          if (1 / (k as number) < 0) {
            if (hasNegZero) continue;
            hasNegZero = true;
          } else {
            if (hasPosZero) continue;
            hasPosZero = true;
          }
          out.push(k);
        } else if (!seen.has(k)) {
          seen.add(k);
          out.push(k);
        }
      }
    }
    return out;
  }
  return undefined;
}

export function isStaticArrayishType(table: TypeTable, id: LocalTypeId, depth = 0): boolean {
  return matchLocalType(table, id, e => e.tag === TY_ARRAY || e.tag === TY_TUPLE, "all", depth);
}

/**
 * The value type of a string index signature (`Record<string, T>`, `{ [k: string]: T; …members }`, through interfaces,
 * type parameter constraints and unions); undefined without one. Such objects take dynamic keys (the keys
 * outside the static slots live in the object's ext table).
 */
export function stringIndexValueType(
  typeTable: TypeTable,
  program: ProgramIndex,
  currentModule: ModuleKey,
  importer: ForeignTypeImporter,
  typeId: LocalTypeId,
  depth = 0,
): LocalTypeId | undefined {
  if (typeId === NO_TYPE || depth > 16) return undefined;
  const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, typeId));
  if (entry === undefined) return undefined;

  if (entry.tag === TY_OBJECT) {
    if (
      entry.stringIndex !== undefined &&
      entry.numberIndex === undefined &&
      entry.callSignatures.length === 0 &&
      entry.constructSignatures.length === 0 &&
      (entry.flags & OBJ_FLAG_NONNULLISH_TOP) === 0
    ) {
      return entry.stringIndex.valueType;
    }
    return undefined;
  }

  if (entry.tag === TY_IFACE) {
    const ifaceInfo = program.classes.getIface(entry.def);
    if (ifaceInfo !== undefined) {
      if (ifaceInfo.moduleKey === currentModule) {
        return stringIndexValueType(typeTable, program, currentModule, importer, ifaceInfo.bodyLocalTypeId, depth + 1);
      }
      const localBody = importer.importType(ifaceInfo.moduleKey, ifaceInfo.bodyLocalTypeId);
      if (localBody !== NO_TYPE) {
        return stringIndexValueType(typeTable, program, currentModule, importer, localBody, depth + 1);
      }
    }
    return undefined;
  }

  if (entry.tag === TY_TPARAM && entry.constraint !== NO_TYPE) {
    return stringIndexValueType(typeTable, program, currentModule, importer, entry.constraint, depth + 1);
  }

  if (entry.tag === TY_UNION) {
    const valArms: LocalTypeId[] = [];
    for (let i = 0; i < entry.members.length; i++) {
      const arm = entry.members[i]!;
      const armEntry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, arm));
      if (armEntry !== undefined && (armEntry.tag === TY_NULL || armEntry.tag === TY_UNDEFINED || armEntry.tag === TY_VOID)) {
        continue;
      }
      const v = stringIndexValueType(typeTable, program, currentModule, importer, arm, depth + 1);
      if (v === undefined) return undefined;
      valArms.push(v);
    }
    if (valArms.length === 0) return undefined;
    return valArms.length === 1 ? valArms[0]! : typeTable.internUnion(valArms);
  }

  return undefined;
}

/** A named data property takes precedence over a string index signature. No runtime key enumeration here. */
export function hasDeclaredDataProperty(
  table: TypeTable, program: ProgramIndex, currentModule: ModuleKey, importer: ForeignTypeImporter,
  typeId: LocalTypeId, name: string,
): boolean {
  const pending = [typeId];
  const seen = new Set<LocalTypeId>(); // detour-ok: query-local cycle guard for recursive type graphs, replaces the depth limit
  while (pending.length > 0) {
    const id = TypeTable.unwrapLocalType(table, pending.pop()!);
    if (id === NO_TYPE || seen.has(id)) continue;
    seen.add(id);
    const t = table.getType(id);
    if (t?.tag === TY_OBJECT) {
      if (t.members.some((m) => m.sym === 0 && m.name === name && (m.flags & MEM_METHOD) === 0)) return true;
    } else if (t?.tag === TY_CLASS) {
      if (program.classes.getClass(t.def)?.fields.some((f) => f.visibility !== "hash-private" && f.name === name)) return true;
    } else if (t?.tag === TY_IFACE) {
      const iface = program.classes.getIface(t.def);
      if (iface !== undefined) pending.push(iface.moduleKey === currentModule ? iface.bodyLocalTypeId
        : importer.importType(iface.moduleKey, iface.bodyLocalTypeId));
    } else if (t?.tag === TY_TPARAM) {
      if (t.constraint !== NO_TYPE) pending.push(t.constraint);
    } else if (t?.tag === TY_UNION || t?.tag === TY_INTERSECTION) {
      for (const arm of t.members) pending.push(arm);
    }
  }
  return false;
}

/**
 * Expansion plan of a callee signature (parameter types, rest parameter, return type). sigTypeId is the **resolved signature** the checker wrote at the call site (overload chosen
 * and instantiated), so no overload selection or type parameter substitution here; undefined unless there is exactly one signature.
 */
/** Parameters of a signature with a tuple rest expanded into fixed parameters (optional elements are optional parameters) and a trailing rest element into an array rest */
export function expandRestParams(table: TypeTable, sig: FuncSig<LocalTypeId>): { name: string; type: LocalTypeId; optional: boolean; rest: boolean }[] {
  const out: { name: string; type: LocalTypeId; optional: boolean; rest: boolean }[] = [];
  for (const p of sig.params) {
    const t = p.rest ? table.getType(TypeTable.unwrapLocalType(table, p.type)) : undefined;
    if (t?.tag !== TY_TUPLE) { out.push({ name: p.name, type: p.type, optional: p.optional, rest: p.rest }); continue; }
    t.elements.forEach((el, k) => {
      const name = el.label !== "" ? el.label : `${p.name}_${k}`;
      if (el.kind === TUP_REST) out.push({ name, type: table.internArray(el.type, false), optional: false, rest: true });
      else out.push({ name, type: el.type, optional: el.kind === TUP_OPT, rest: false });
    });
  }
  return out;
}

export function extractExpandedSigPlan(typeTable: TypeTable, sigTypeId: LocalTypeId): ExpandedSigPlan | undefined {
  if (sigTypeId === NO_TYPE) return undefined;
  const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, sigTypeId));
  const sigList: readonly FuncSig<LocalTypeId>[] | undefined =
    entry?.tag === TY_FUNC
      ? entry.signatures
      : entry?.tag === TY_OBJECT && entry.callSignatures.length > 0
        ? entry.callSignatures
        : entry?.tag === TY_OBJECT && entry.constructSignatures.length > 0
          ? entry.constructSignatures // expand `new k(...xs)` arguments by the construct signature
          : undefined;
  if (sigList === undefined || sigList.length !== 1) return undefined;
  const sig = sigList[0]!;

  const fixedParamTypes: LocalTypeId[] = [];
  let hasRest = false;
  let restArrayType: LocalTypeId = NO_TYPE;
  let optionalCount = 0;
  for (const p of expandRestParams(typeTable, sig)) {
    if (p.rest) { hasRest = true; restArrayType = p.type; continue; }
    // an optional parameter (also one with a default, whose declared type lacks it) takes undefined
    if (p.optional) optionalCount++;
    fixedParamTypes.push(p.optional && p.type !== NO_TYPE ? typeTable.internUnion([p.type, typeTable.internUndefined()]) : p.type);
  }

  if (hasRest && restArrayType === NO_TYPE) {
    restArrayType = typeTable.internArray(typeTable.internUnknown(), false);
  }
  return { fixedParamTypes, optionalCount, hasRest, restArrayType, returnType: sig.returnType };
}

export function extractNamespaceObjectTypeFromPromise(
  typeTable: TypeTable,
  promiseTypeId: LocalTypeId,
): LocalTypeId {
  if (promiseTypeId === NO_TYPE) return NO_TYPE;
  const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, promiseTypeId));
  if (entry === undefined) return NO_TYPE;
  if ((entry.tag === TY_CLASS || entry.tag === TY_IFACE) && entry.typeArgs.length === 1) {
    const inner = TypeTable.unwrapLocalType(typeTable, entry.typeArgs[0]!);
    if (typeTable.getType(inner)?.tag === TY_OBJECT) return inner;
  }
  return entry.tag === TY_OBJECT ? promiseTypeId : NO_TYPE;
}

export function isCallableTypeInProgram(
  typeTable: TypeTable,
  program: ProgramIndex,
  currentModule: ModuleKey,
  importer: ForeignTypeImporter,
  typeId: LocalTypeId,
  depth = 0,
): boolean {
  if (typeId === NO_TYPE || depth > 16) return false;
  const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, typeId));
  if (entry === undefined) return false;
  if (entry.tag === TY_FUNC) return entry.signatures.length > 0;
  if (entry.tag === TY_OBJECT) return entry.callSignatures.length > 0;
  if (entry.tag === TY_IFACE) {
    const { moduleKey, declPath } = splitDefKey(program.decls.canonicalDefKey(entry.def));
    if (moduleKey.startsWith("std:") && (declPath === "Function" || declPath === "CallableFunction" || declPath === "NewableFunction")) {
      return true;
    }
    const iface = program.classes.getIface(entry.def);
    if (iface !== undefined) {
      const localBody =
        iface.moduleKey === currentModule
          ? iface.bodyLocalTypeId
          : importer.importType(iface.moduleKey, iface.bodyLocalTypeId);
      return isCallableTypeInProgram(typeTable, program, currentModule, importer, localBody, depth + 1);
    }
    return false;
  }
  if (entry.tag === TY_TPARAM && entry.constraint !== NO_TYPE) {
    return isCallableTypeInProgram(typeTable, program, currentModule, importer, entry.constraint, depth + 1);
  }
  if (entry.tag === TY_UNION) {
    return entry.members.length > 0 && entry.members.every((m) => isCallableTypeInProgram(typeTable, program, currentModule, importer, m, depth + 1));
  }
  if (entry.tag === TY_INTERSECTION) {
    return entry.members.some((m) => isCallableTypeInProgram(typeTable, program, currentModule, importer, m, depth + 1));
  }
  return false;
}

export function isStaticPropOnCallableReceiver(
  typeTable: TypeTable,
  program: ProgramIndex,
  currentModule: ModuleKey,
  importer: ForeignTypeImporter,
  recvTypeId: LocalTypeId,
  propName: string,
): boolean {
  if (!isCallableTypeInProgram(typeTable, program, currentModule, importer, recvTypeId)) return false;
  const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, recvTypeId));
  const arms = entry?.tag === TY_INTERSECTION ? entry.members.map((m) => typeTable.getType(TypeTable.unwrapLocalType(typeTable, m))) : [entry];
  for (const arm of arms) {
    const member = arm?.tag === TY_OBJECT ? arm.members.find((m) => m.sym === 0 && m.name === propName) : undefined;
    if (member !== undefined) return (member.flags & MEM_METHOD) === 0;
  }
  return true;
}

/** Values of number: literals, their unions, type parameters constrained by them; machine scalars (i32 / i64 / f32 storage) are number too. */
export function isNumberType(typeTable: TypeTable, typeId: LocalTypeId): boolean {
  return matchLocalType(typeTable, typeId, e => e.tag === TY_NUMBER || e.tag === TY_MACHINE || (e.tag === TY_LIT && e.lit.kind === LIT_NUMBER));
}

export function isBigIntType(typeTable: TypeTable, typeId: LocalTypeId): boolean {
  return matchLocalType(typeTable, typeId, e => e.tag === TY_BIGINT || (e.tag === TY_LIT && e.lit.kind === LIT_BIGINT));
}

/** A union without the members that `drops` takes; the type itself when none or all of them go. */
function withoutMembers(typeTable: TypeTable, typeId: LocalTypeId, drops: (tag: number | undefined) => boolean): LocalTypeId {
  if (typeId === NO_TYPE) return NO_TYPE;
  const resolved = TypeTable.unwrapLocalType(typeTable, typeId);
  const entry = typeTable.getType(resolved);
  if (entry === undefined || entry.tag !== TY_UNION) return typeId;
  const kept: LocalTypeId[] = [];
  let changed = false;
  for (let i = 0; i < entry.members.length; i++) {
    const m = entry.members[i]!;
    if (drops(typeTable.getType(TypeTable.unwrapLocalType(typeTable, m))?.tag)) changed = true;
    else kept.push(m);
  }
  if (!changed || kept.length === 0) return typeId;
  return kept.length === 1 ? kept[0]! : typeTable.internUnion(kept);
}

export const stripUndefinedType = (typeTable: TypeTable, typeId: LocalTypeId): LocalTypeId =>
  withoutMembers(typeTable, typeId, (tag) => tag === TY_UNDEFINED);

export const stripNullishType = (typeTable: TypeTable, typeId: LocalTypeId): LocalTypeId =>
  withoutMembers(typeTable, typeId, (tag) => tag === TY_NULL || tag === TY_UNDEFINED || tag === TY_VOID);

export function isStaticArrayOrTupleType(typeTable: TypeTable, typeId: LocalTypeId): boolean {
  return matchLocalType(typeTable, typeId, e => e.tag === TY_ARRAY || e.tag === TY_TUPLE, "concrete");
}

export function arrayOrTupleElemType(
  typeTable: TypeTable,
  typeId: LocalTypeId,
  elemIndex?: number,
): LocalTypeId {
  if (typeId === NO_TYPE) return NO_TYPE;
  const resolved = TypeTable.unwrapLocalType(typeTable, typeId);
  const entry = typeTable.getType(resolved);
  if (entry === undefined) return NO_TYPE;
  if (entry.tag === TY_ARRAY) return entry.elem;
  if (entry.tag === TY_TUPLE) {
    if (elemIndex !== undefined && elemIndex >= 0 && elemIndex < entry.elements.length) {
      const el = entry.elements[elemIndex]!;
      return el.variadic ? arrayOrTupleElemType(typeTable, el.type) : el.type;
    }
    if (entry.elements.length === 0) return NO_TYPE;
    const arms: LocalTypeId[] = [];
    for (let i = 0; i < entry.elements.length; i++) {
      const el = entry.elements[i]!;
      const t = el.variadic ? arrayOrTupleElemType(typeTable, el.type) : el.type;
      if (t !== NO_TYPE) arms.push(t);
    }
    return arms.length === 0 ? NO_TYPE : typeTable.internUnion(arms);
  }
  if (entry.tag === TY_UNION) {
    const arms: LocalTypeId[] = [];
    for (let i = 0; i < entry.members.length; i++) {
      const t = arrayOrTupleElemType(typeTable, entry.members[i]!, elemIndex);
      if (t === NO_TYPE) return NO_TYPE;
      arms.push(t);
    }
    return arms.length === 0 ? NO_TYPE : typeTable.internUnion(arms);
  }
  return NO_TYPE;
}
