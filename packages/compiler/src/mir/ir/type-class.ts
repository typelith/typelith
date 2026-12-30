// Type classification of @typelith/compiler/mir, shared by M1 (LocalTypeId, the module's TypeTable) and M4 (ProgramTypeId, ProgramTypePool).
// Classified only by the structural tags of TypeEntry, never by name. MTY_* (negative) are internal types introduced by MIR.

import {
  OBJ_FLAG_CLASS_CTOR,
  TY_ARRAY, TY_BOX, TY_CLASS, TY_FUNC, TY_IFACE, TY_NEVER, TY_OBJECT, TY_UNION,
  type TypeEntry,
} from "../../hir/types/types.ts";

import {
  type GuardCtx, guardAdmitsNullish, guardStorageAtoms, guardClassOf, guardIsArrayLike, guardRefKindOf, guardRepOf,
} from "../analysis/type-guards.gen.ts";
import { entryOf } from "../../hir/types/subtype.gen.ts";
import { splitDefKey, type DefKey } from "../../hir/ids.ts";

/** Looks up a type entry by number (TypeTable and ProgramTypePool both satisfy it). */
export interface TypeLookup {
  getType(id: number): TypeEntry<number> | undefined;
  /**
   * The structure body of interface `def` (the checker DECL_IFACE, a type number in the same space): given by the ProgramView type pool (run-time type
   * guards expand interfaces); undefined when there is no body (interfaces of ambient .d.ts, dictionary interfaces) or it cannot be looked up.
   */
  ifaceBody?(def: string): number | undefined;
  /**
   * Interface `def` is declared in a source module of the program (the checker writes a DECL_IFACE for every interface of such a module): then a missing body is an upstream gap, and the type guard
   * reports an ICE instead of skipping the check. False for library interfaces of ambient `.d.ts`.
   */
  ifaceInProgram?(def: string): boolean;
}

export const CLS_OTHER = 0 as const;
export const CLS_NUMBER = 1 as const;
export const CLS_BOOLEAN = 2 as const;
export const CLS_STRING = 3 as const;
export const CLS_BIGINT = 4 as const;
export const CLS_VOID = 5 as const;
export const CLS_NULLISH = 6 as const;
export const CLS_OBJECT = 7 as const;
export type TypeClass =
  | typeof CLS_OTHER | typeof CLS_NUMBER | typeof CLS_BOOLEAN | typeof CLS_STRING | typeof CLS_BIGINT
  | typeof CLS_VOID | typeof CLS_NULLISH | typeof CLS_OBJECT;

const guardCtxCache = new WeakMap<TypeLookup, GuardCtx<number>>();

/** Adapts a TypeLookup to the GuardCtx the Lean-generated guard core (type-guards.gen.ts) needs (cached per instance). */
export function guardCtxOf(types: TypeLookup): GuardCtx<number> {
  let ctx = guardCtxCache.get(types);
  if (ctx !== undefined) return ctx;
  ctx = {
    getType: (id) => types.getType(id),
    ifaceBody: (def) => types.ifaceBody?.(def),
    ifaceInProgram: (def) => types.ifaceInProgram?.(def) === true,
    rtBinding: (def) => {
      const { moduleKey, declPath } = splitDefKey(def);
      if (moduleKey !== RT_BINDINGS_MODULE) return "plain";
      return declPath === "Bytes" || declPath === "TableCursor" ? "bytes" : declPath === "Table" ? "table" : "token";
    },
  };
  guardCtxCache.set(types, ctx);
  return ctx;
}

/** The single class of a type; for a union, that class if all members share it, else CLS_OTHER (delegates to the Lean-proven guardClassOf). */
export function classOf(types: TypeLookup, t: number): TypeClass {
  return guardClassOf(guardCtxOf(types), t);
}

/** HIR module key of `lith:internal:runtime` (the front end declares `lith:internal:runtime` as this module). */
export const RT_BINDINGS_MODULE = "lith:internal:runtime";

/** Only these two binding interfaces always carry a managed pointer. */
export function managedBinding(e: TypeEntry<number>): "Bytes" | "Table" | undefined {
  if (e.tag !== TY_IFACE) return undefined;
  const { moduleKey, declPath } = splitDefKey(e.def);
  if (moduleKey !== RT_BINDINGS_MODULE) return undefined;
  if (declPath === "TableCursor") return "Bytes";
  return declPath === "Bytes" || declPath === "Table" ? declPath : undefined;
}

function isRtToken(e: TypeEntry<number>): boolean {
  return e.tag === TY_IFACE && splitDefKey(e.def).moduleKey === RT_BINDINGS_MODULE && managedBinding(e) === undefined;
}

/**
 * Type `t` is an interface type of `lith:internal:runtime` (a runtime object or token; which is a 64-bit token is decided by the Rust type of the entry, m5-rt-bindings.ts).
 * Deferred types are resolved first; a union whose members after removing null / undefined are all such interfaces counts too (a nullable token, passed as a nullable 8-byte scalar box). A union
 * of a token and another non-nullish type has no clear way to be passed: throws (the caller reports an ICE) instead of silently degrading to a number.
 */
export function isRtTokenType(types: TypeLookup, t: number): boolean {
  // Deferred types resolve through the generated `entryOf` (subtype.gen.ts, with its own unfolding fuel); only the union
  // walk over a finite member list is local. A union cannot contain itself without a deferred link, which `entryOf` resolves.
  const e = t > 0 ? entryOf(types, t) : undefined;
  if (e === undefined) return false;
  if (e.tag !== TY_UNION) return isRtToken(e);
  let tokens = 0;
  let others = 0;
  for (const m of e.members) {
    const c = classOf(types, m);
    if (c === CLS_NULLISH || c === CLS_VOID) continue;
    if (isRtTokenType(types, m)) tokens++;
    else others++;
  }
  if (tokens > 0 && others > 0) throw new Error(`type #${t} mixes lith:internal:runtime interface types with other non-nullish types`);
  return tokens > 0;
}

/** A tuple or intersection guard can observe elements written through an alias. */
export function guardReadsElements(types: TypeLookup, t: number): boolean {
  const atoms = guardStorageAtoms(guardCtxOf(types), [], t);
  return atoms.tuples.length > 0 || atoms.intersections.length > 0;
}

const tupleGuardCache = new WeakMap<TypeLookup, Map<number, boolean>>(); // detour-ok: pure memoization of immutable types
/**
 * The guard of `t` would test the length and the elements of a tuple. TypeScript lets a tuple grow and shrink, so only a value that the source asserts to be
 * one (`as`, a type predicate) or that comes from outside is tested that way, by convert.check. Where the source asserts nothing, the value goes through
 * convert.widen: M4 makes a checked rep.unbox of it, which asks for an array, and each element is checked where it is used.
 */
export function guardsTuple(types: TypeLookup, t: number): boolean {
  if (t <= 0) return false;
  let cache = tupleGuardCache.get(types);
  if (cache === undefined) tupleGuardCache.set(types, cache = new Map());
  let known = cache.get(t);
  if (known === undefined) {
    const looks = (path: readonly number[], u: number, depth: number): boolean => {
      const atoms = guardStorageAtoms(guardCtxOf(types), [...path], u);
      return atoms.tuples.length > 0 || (depth < 8 && atoms.intersections.some((i) => i.members.some((m) => looks(i.path, m, depth + 1))));
    };
    cache.set(t, known = looks([], t, 0));
  }
  return known;
}

/** The static type `have` already says of a value which tuple it is, so narrowing it to `want` asserts nothing about that tuple. */
export function claimsTuplesOf(types: TypeLookup, have: number, want: number): boolean {
  const members = (t: number): readonly number[] => {
    const e = types.getType(t);
    return e?.tag === TY_UNION ? e.members : [t];
  };
  const known = new Set(members(have));
  return members(want).every((m) => known.has(m) || !guardsTuple(types, m));
}

/**
 * The runtime guard of `t` tests callability and nothing else (its atoms are only `fn`: no class, tuple, literal, type id or
 * intersection requirement). Only then does a value known to be a closure pass the guard (refKindOf alone is no proof:
 * an intersection with a function member is REFK_FUNCTION yet still requires its structural / class members).
 */
export function isPureCallableGuard(types: TypeLookup, t: number): boolean {
  if (t <= 0) return false;
  const a = guardStorageAtoms(guardCtxOf(types), [], t);
  return a.errors.length === 0 && a.flags.length > 0 && a.flags.every((f) => f === "fn") && a.literals.length === 0 &&
    a.classes.length === 0 && a.typeIds.length === 0 && a.tuples.length === 0 && a.intersections.length === 0;
}

/** Physical representation of a type (delegates to the Lean-proven guardRepOf). */
export function repOfType(types: TypeLookup, t: number): number {
  return guardRepOf(guardCtxOf(types), t);
}

/** The DefKey if the type is a concrete class (without generic arguments). */
export function classDefOf(types: TypeLookup, t: number): string | undefined {
  if (t <= 0) return undefined;
  const e = types.getType(t);
  return e !== undefined && e.tag === TY_CLASS && !isIntrinsicClass(e.def) ? e.def : undefined;
}

/**
 * Classes declared in `std:machine-types.d.ts` (the buffers BufU16 / BufF64 / BufU8 / BufI32 etc.) are opaque types of runtime-internal
 * objects and are not in the program's class table: not treated as program classes (no type row, no preorder interval check), handled as ordinary heap references.
 */
export function isIntrinsicClass(def: string): boolean {
  return splitDefKey(def as DefKey).moduleKey === "std:machine-types.d.ts";
}

/** Array element type; undefined if not an array. */
export function arrayElemOf(types: TypeLookup, t: number): number | undefined {
  if (t <= 0) return undefined;
  const e = types.getType(t);
  return e !== undefined && e.tag === TY_ARRAY ? e.elem : undefined;
}

/**
 * Array or tuple (both stored as a runtime ArrayObject; tuples are always TYPE_VALUE_ARRAY; delegates to the Lean-proven guardIsArrayLike).
 */
export function isArrayLike(types: TypeLookup, t: number): boolean {
  return guardIsArrayLike(guardCtxOf(types), t);
}

/** Content type of a capture box; undefined if not TY_BOX. */
export function boxInnerOf(types: TypeLookup, t: number): number | undefined {
  if (t <= 0) return undefined;
  const e = types.getType(t);
  return e !== undefined && e.tag === TY_BOX ? e.inner : undefined;
}

function definitelyNonNullish(types: TypeLookup, t: number, fuel: number): boolean {
  if (fuel <= 0 || t <= 0) return false;
  const e = entryOf(types, t);
  if (e === undefined) return false;
  if (e.tag === TY_ARRAY || e.tag === TY_FUNC || e.tag === TY_NEVER) return true;
  if (e.tag === TY_UNION) return e.members.every((m) => !admitsNullishAt(types, m, fuel - 1));
  return false;
}

function admitsNullishAt(types: TypeLookup, t: number, fuel: number): boolean {
  if (!guardAdmitsNullish(guardCtxOf(types), t)) return false;
  return !definitelyNonNullish(types, t, fuel);
}

/**
 * Whether the value range of a type includes null / undefined (delegates to the Lean-proven guardAdmitsNullish, refining the conservative truth of arrays, functions and never).
 */
export function admitsNullish(types: TypeLookup, t: number): boolean {
  return admitsNullishAt(types, t, 32);
}

export interface ParameterInfo {
  readonly type: number;
  readonly optional: boolean;
  readonly rest: boolean;
}

/** Preserve parameter metadata together. Rest slots also accept omission. */
export function funcSigOf(types: TypeLookup, t: number): { readonly params: readonly ParameterInfo[]; readonly ret: number } | undefined {
  if (t <= 0) return undefined;
  const e = types.getType(t);
  if (e === undefined || e.tag !== TY_FUNC) return undefined;
  const sig = e.signatures[0];
  if (sig === undefined) return undefined;
  const params = sig.params.map(p => p.rest && !p.optional ? { ...p, optional: true } : p);
  return { params, ret: sig.returnType };
}

/**
 * The class C of `typeof C` (a TY_OBJECT with OBJ_FLAG_CLASS_CTOR whose construct signature returns `class(C)`); undefined otherwise.
 */
export function classCtorOf(types: TypeLookup, t: number): string | undefined {
  if (t <= 0) return undefined;
  const e = types.getType(t);
  if (e === undefined || e.tag !== TY_OBJECT || (e.flags & OBJ_FLAG_CLASS_CTOR) === 0) return undefined;
  const sig = e.constructSignatures[0];
  return sig === undefined ? undefined : classDefOf(types, sig.returnType);
}

/** The `this` type of a function type (FuncSig.thisType of the first signature); 0 (NO_TYPE) without `this` or if not a function signature. */
export function funcThisTypeOf(types: TypeLookup, t: number): number {
  if (t <= 0) return 0;
  const e = types.getType(t);
  if (e?.tag === TY_FUNC) return e.signatures[0]?.thisType ?? 0;
  if (e?.tag === TY_OBJECT) return e.callSignatures[0]?.thisType ?? 0;
  return 0;
}

/** The kind of tag check of a REP_REF unbox / convert.check (rule R1). A concrete class is additionally checked by preorder interval (classDefOf). */
export const REFK_HEAP = 0 as const;
export const REFK_STRING = 1 as const;
export const REFK_ARRAY = 2 as const;
export const REFK_FUNCTION = 3 as const;
export type RefKind = typeof REFK_HEAP | typeof REFK_STRING | typeof REFK_ARRAY | typeof REFK_FUNCTION;

/**
 * Which tag check the target type needs (delegates to the Lean-proven guardRefKindOf).
 */
export function refKindOf(types: TypeLookup, t: number): RefKind {
  return guardRefKindOf(guardCtxOf(types), t);
}
