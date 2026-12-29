// @typelith/compiler/fe module-level TDZ decision of t6-closures: which reads and writes of module globals cannot prove
// "initialized before accessed" and carry FLAG_TDZ_CHECK (backend tdz.check / tdz.mark). Looks only at this module (with a single-module cache,
// changes of other modules do not change this module's code).
//
// Rules (time = preorder number of the first traversal):
//   - T₀: the first point of module top-level code that may run user code (call, new, property read, an operation that may call toString / valueOf, ...; isModuleInert).
//     Before it no function had a chance to run.
//   - The earliest time t(O) a function (including methods and closures) may run:
//       another module may initialize before this one and call in (mayBeEnteredEarly: imports a possibly cyclic module) → −∞;
//       top-level function declaration → max(T₀, the earliest reference to it: a position in top-level code, or the t of the function holding the reference), no reference = never (entry exports
//       are called only after all initialization); closure built in module top-level code → max(T₀, its creation time); nested function → the t of the outer function; others (class members,
//       literal class members, synthesized functions) → T₀.
//   - Accessing module global x is safe ⇔ in top-level code at a position after the declaration of x completes, or in function O with t(O) after it.
//     When there is no initializer and undefined cannot be stored, the declaration only lifts the write protection; read checks stay until the first write.
//   - Imported variables: checked when this module may be entered early (cycle), else the other side has finished initializing.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { asNodeId, splitModuleKey, type DefRef, type LocalTypeId, type NodeId } from "../../../hir/ids.ts";
import { forEachChild, readBinaryOp, readConvertKind, readUnaryOp } from "../../../hir/tree/ops.ts";
import {
  BOP_EQ, BOP_IN, BOP_INSTANCEOF, BOP_NE, CONV_COERCE, CONV_COERCE_DEFAULT, HK_ARRAY_LIT, HK_BINARY, HK_BLOCK, HK_BLOCK_EXPR, HK_BOX_GET, HK_BOX_NEW,
  HK_BOX_SET, HK_BREAK, HK_CAPTURE_GET, HK_CASE, HK_CATCH, HK_CLOSURE, HK_COND, HK_CONTINUE, HK_CONVERT, HK_EXPR_STMT, HK_GLOBAL_GET,
  HK_GLOBAL_SET, HK_IF, HK_LET, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR, HK_LIT_UNDEF, HK_LOCAL_GET, HK_LOCAL_SET, HK_LOGICAL,
  HK_LOOP, HK_NEW_DIRECT, HK_OBJ_PROP, HK_OBJECT_LIT, HK_RETURN, HK_SEQ, HK_STR_JOIN, HK_SWITCH, HK_THROW, HK_TRY, HK_TUPLE_LIT,
  HK_UNARY, TK_ARROW_FN, TK_ASSIGN, TK_FN_EXPR, TK_FUNC_DECL, TK_IDENT, TK_NO_SUB_TEMPLATE, UOP_IS_NULLISH, UOP_NOT, UOP_TYPEOF, UOP_VOID,
} from "../../../hir/schema.ts";
import { DECL_CLASS, DECL_FLAG_LITERAL, DECL_GLOBAL, IMP_TYPE, IMP_VALUE, defRefIndex, isImportDefRef, isLocalDefRef, type WorkSeg } from "../../../hir/tree/segment.ts";
import {
  TY_BIGINT, TY_BOOLEAN, TY_ENUM, TY_LIT, TY_NEVER, TY_NULL, TY_NUMBER, TY_STRING, TY_TEMPLATE, TY_DELAYED, TY_UNKNOWN, TY_UNDEFINED, TY_UNION, TY_VOID, type TypeTable,
} from "../../../hir/types/types.ts";

/** Package name of std (ModuleKey in hir/ids.ts is `<package>:<relative path>`): std imports no other package, so importing it cannot form a cycle. */
const STD_PKG = "std";

export const NEVER_RUNS = Number.POSITIVE_INFINITY;
export const MAY_RUN_FIRST = Number.NEGATIVE_INFINITY;

/** Node kinds that run no user code (the node itself; children are judged separately). */
const INERT_KINDS: ReadonlySet<number> = new Set<number>([
  HK_LIT_NUM, HK_LIT_STR, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_UNDEF, TK_NO_SUB_TEMPLATE, TK_IDENT, TK_ASSIGN, TK_ARROW_FN, TK_FN_EXPR,
  TK_FUNC_DECL, HK_BLOCK, HK_BLOCK_EXPR, HK_EXPR_STMT, HK_IF, HK_LET, HK_LOOP, HK_SWITCH, HK_CASE, HK_TRY, HK_CATCH, HK_BREAK,
  HK_CONTINUE, HK_RETURN, HK_THROW, HK_LOGICAL, HK_COND, HK_SEQ, HK_ARRAY_LIT, HK_TUPLE_LIT, HK_OBJECT_LIT, HK_OBJ_PROP,
  HK_LOCAL_GET, HK_LOCAL_SET, HK_GLOBAL_GET, HK_GLOBAL_SET, HK_CAPTURE_GET, HK_CLOSURE, HK_BOX_NEW, HK_BOX_GET, HK_BOX_SET,
]);

function isPrimitiveType(types: TypeTable, ty: LocalTypeId): boolean {
  const e = types.getType(ty);
  if (e === undefined) return false;
  switch (e.tag) {
    case TY_VOID: case TY_UNDEFINED: case TY_NULL: case TY_BOOLEAN: case TY_NUMBER: case TY_BIGINT: case TY_STRING: case TY_NEVER:
    case TY_LIT: case TY_TEMPLATE: case TY_ENUM:
      return true;
    case TY_UNION:
      return e.members.every((m) => isPrimitiveType(types, m));
    default:
      return false;
  }
}

/** Whether the type includes undefined (answers "no" when unsure: the caller uses it to decide whether a global declared without initializer initializes on first write). */
export function typeHasUndefined(types: TypeTable, ty: LocalTypeId, seen?: Set<LocalTypeId>): boolean {
  const e = types.getType(ty);
  if (e === undefined) return false;
  if (e.tag === TY_UNDEFINED || e.tag === TY_VOID || e.tag === TY_UNKNOWN) return true;
  // A type parameter may be narrower than its bound, even when the bound admits undefined.
  if (e.tag !== TY_DELAYED && e.tag !== TY_UNION) return false;
  const visited = seen ?? new Set<LocalTypeId>(); // detour-ok: query-local cycle guard on delayed and union edges only
  if (visited.has(ty)) return false;
  visited.add(ty);
  if (e.tag === TY_DELAYED) return typeHasUndefined(types, e.resolved, visited);
  return e.members.some((m) => typeHasUndefined(types, m, visited));
}

/** This node of module top-level code (not counting children) runs no user code: operations only on primitives, construction only of literal classes (the synthesized constructor is `this.k = k`). */
export function isModuleInert(work: WorkSeg, types: TypeTable, id: NodeId): boolean {
  const kind = work.kindOf(id);
  if (INERT_KINDS.has(kind)) return true;
  const prim = (c: NodeId): boolean => isPrimitiveType(types, work.typeOf(c));
  switch (kind) {
    case HK_BINARY: {
      const op = readBinaryOp(work, work.at(id, HK_BINARY));
      if (op === BOP_IN || op === BOP_INSTANCEOF || op === BOP_EQ || op === BOP_NE) return true;
      return prim(asNodeId(work.slotA(id))) && prim(asNodeId(work.slotB(id)));
    }
    case HK_UNARY: {
      const op = readUnaryOp(work, work.at(id, HK_UNARY));
      return op === UOP_NOT || op === UOP_TYPEOF || op === UOP_VOID || op === UOP_IS_NULLISH || prim(asNodeId(work.slotA(id)));
    }
    case HK_CONVERT: {
      const conversion = readConvertKind(work, work.at(id, HK_CONVERT));
      return (conversion !== CONV_COERCE && conversion !== CONV_COERCE_DEFAULT) || prim(asNodeId(work.slotA(id)));
    }
    case HK_STR_JOIN: {
      let all = true;
      forEachChild(work, id, (c) => { if (!prim(c)) all = false; });
      return all;
    }
    case HK_NEW_DIRECT: {
      const ref = work.slotA(id) as DefRef;
      if (!isLocalDefRef(ref)) return false;
      const decl = work.getDecl(defRefIndex(ref));
      return decl.kind === DECL_CLASS && (decl.flags & DECL_FLAG_LITERAL) !== 0;
    }
    default:
      return false;
  }
}

/**
 * Whether another module can call in before this module is initialized: only through a cycle, which requires a module imported (transitively) by this one to import it. Looks only at this module's import table:
 * an ordinary module importing std forms no cycle (std imports no other package); between std modules and between ordinary modules cycles are possible.
 */
export function mayBeEnteredEarly(work: WorkSeg): boolean {
  const own = splitModuleKey(work.moduleKey).pkg;
  for (let i = 0; i < work.importCount; i++) {
    const imp = work.getImport(i);
    if (imp.kind === IMP_TYPE) continue;
    if (own === STD_PKG || splitModuleKey(imp.moduleKey).pkg !== STD_PKG) return true;
  }
  return false;
}

/** Whether the imported binding is a variable (functions, classes and namespaces have no TDZ flag slot). */
export function isImportedVariable(work: WorkSeg, ref: DefRef): boolean {
  return isImportDefRef(ref) && work.getImport(defRefIndex(ref)).kind === IMP_VALUE;
}

/** Module-level let / const of this module (DECL_GLOBAL; static fields excluded). */
export function isModuleGlobal(work: WorkSeg, ref: DefRef): boolean {
  return isLocalDefRef(ref) && work.getDecl(defRefIndex(ref)).kind === DECL_GLOBAL;
}

/** One function (read-only projection of OwnerInfo). */
export interface TdzOwner {
  readonly id: number;
  /** Outer function (literal class members: the function holding the literal); -1 = declaration body (SEC_DECLS top level) */
  readonly outerId: number;
  /** Creation time of an in-tree function value (arrow, function expression, block function declaration); -1 for a declaration body */
  readonly creationSeq: number;
  /** Top-level function declaration (with a module-level function binding): t is computed from references to it */
  readonly isTopFunc: boolean;
}

/** One reference to a top-level function declaration: in ownerId at time seq. */
export interface TdzFuncRef {
  readonly ownerId: number;
  readonly seq: number;
}

/**
 * Earliest run time t(O) of each function (index is owner id; the module itself (id 0) is unused).
 * funcRefs: owner id of a top-level function declaration → references to it.
 */
export function ownerRunTimes(
  owners: readonly TdzOwner[], moduleOwnerId: number, firstEffect: number, enteredEarly: boolean,
  funcRefs: ReadonlyMap<number, readonly TdzFuncRef[]>,
): Float64Array {
  const t = new Float64Array(owners.length).fill(NEVER_RUNS);
  if (enteredEarly) return t.fill(MAY_RUN_FIRST);
  const top = new Float64Array(owners.length).fill(NEVER_RUNS);
  const memo = new Float64Array(owners.length);
  const timeOf = (id: number, gen: Uint32Array, g: number): number => {
    if (gen[id] === g) return memo[id]!;
    const o = owners[id]!;
    let r: number;
    if (o.isTopFunc) r = top[id]!;
    else if (o.creationSeq >= 0 && o.outerId === moduleOwnerId) r = Math.max(firstEffect, o.creationSeq);
    else if (o.creationSeq >= 0 && o.outerId >= 0) r = timeOf(o.outerId, gen, g);
    else r = firstEffect;
    gen[id] = g;
    memo[id] = r;
    return r;
  };
  // Top-level functions referring to each other: iterate down from "never" to a fixed point (monotonic; each round lowers at least one, else stop).
  const gen = new Uint32Array(owners.length);
  for (let g = 1; ; g++) {
    let changed = false;
    for (const [fid, refs] of funcRefs) {
      let m = NEVER_RUNS;
      for (let i = 0; i < refs.length; i++) {
        const r = refs[i]!;
        const at = r.ownerId === moduleOwnerId ? r.seq : timeOf(r.ownerId, gen, g);
        if (at < m) m = at;
      }
      const next = Math.max(firstEffect, m);
      if (next < top[fid]!) {
        top[fid] = next;
        changed = true;
      }
    }
    if (!changed) {
      for (let i = 0; i < owners.length; i++) if (i !== moduleOwnerId) t[i] = timeOf(i, gen, g + 1);
      return t;
    }
  }
}

/** Whether an access of a module global is after initialization (no TDZ check needed). */
export interface GlobalAccess {
  readonly ownerId: number;
  readonly seq: number;
}

/** initSeq: time the declaration completes (no declaration seen = NEVER_RUNS, check everything). */
export function globalAccessNeedsCheck(acc: GlobalAccess, moduleOwnerId: number, initSeq: number, runTimes: Float64Array): boolean {
  const at = acc.ownerId === moduleOwnerId ? acc.seq : runTimes[acc.ownerId]!;
  return !(at > initSeq);
}
