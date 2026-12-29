// Literal parameter facts of a sigHash sub-entry for the DefKey closure.
//
// A sub-entry `mod#fn@<sigHash>` runs the merged implementation body under the signature the checker resolved at the call site. m3-instantiate
// (`specialize`) gives every required parameter whose resolved type is a string, number or boolean literal that constant, folds
// `p === lit` / `p !== lit` (OP_STRICT_EQ), the truthiness tests built from them and the branches they decide (simplifyCfg). The
// reachability walk of a sub-entry decides exactly those conditions the same way, so code in a branch the sub-entry cannot take adds
// no DefKey edge: `hash("sha256", …)` reaches the SHA-256 leaf only, while the merged entry (dynamic or widened arguments, a function
// value) still reaches all of them.
//
// The walk may only decide less than MIR folds, never more: a decided branch's references disappear from the closure, so MIR must have
// removed them too. Hence the deliberately narrow forms below: the operands are a direct `HK_LOCAL_GET` of an unwritten parameter (no
// HK_CONVERT, which m1 lowers to a checked value that is not folded) whose flow-narrowed read type still holds the literal, and literal
// nodes; `!` and loose comparisons are not decided.
//
// An object parameter is a fact by its literal members (`{ name: "HMAC"; hash: "SHA-256" }`): t5 (directCall) selects such a sub-entry
// only for an object literal written at the call site with those very values, so an alias, a spread or an assertion runs the merged
// entry. Its reads are decided while the body only reads its members, compares it or takes its typeof (recordOnlyRead); m3-instantiate
// has the same rule on MIR (readOnlyRecords), and refuses an instance that still refers to a definition this walk dropped.
// The facts come only from the resolved signature (types), never from a callee or algorithm name.
// Zero node:* dependencies, zero TS enums, zero module-level mutable state.

import { asBindingId, asLocalTypeId, asNodeId, asStrId, type BindingId, type NodeId } from "../../hir/ids.ts";
import {
  forEachChild, readCallArgAt, readHeadSliceAt, readHeadSliceLen, readBinaryLeft, readBinaryOp, readBinaryRight, readCondElse, readCondTest, readCondThen, readIfCond, readIfElse, readIfThen,
  readLitBool, readLitNum, readLitStr, readLogicalOp, readUnaryOp,
} from "../../hir/tree/ops.ts";
import {
  BOP_EQ, BOP_NE, CONV_CHECK, HK_BINARY, HK_BLOCK_EXPR, HK_CALL_DIRECT, HK_COND, HK_CONVERT, HK_IF, HK_LIT_BOOL, HK_LIT_NUM, HK_LIT_STR, HK_LET, HK_LOCAL_GET, HK_LOGICAL,
  HK_UNARY, LOP_AND, LOP_OR, UOP_TYPEOF,
} from "../../hir/schema.ts";
import type { TreeSeg } from "../../hir/tree/segment.ts";
import {
  LIT_BOOLEAN, LIT_NUMBER, LIT_STRING, TY_BOOLEAN, TY_FUNC, TY_LIT, TY_NUMBER, TY_STRING, TY_UNION, TY_UNKNOWN,
  literalMembers, type Literal, type LiteralMembers,
} from "../../hir/types/types.ts";
import { forEachDeclExecRoot, type DeclExecRoots } from "../shared/decl-roots.ts";

/** Whether a direct call is `@lang shadowRead`, the member read that an own data property may shadow (t5-containers.ts readMember). */
export type ShadowRead = (seg: TreeSeg, call: NodeId) => boolean;
export interface LiteralFacts {
  /** By parameter: its literal, or the literal members of the object literal it holds. */
  readonly params: ReadonlyMap<BindingId, Literal | LiteralMembers>;
  readonly isShadowRead: ShadowRead;
}

/**
 * The literal facts of the sub-entry whose resolved signature is `signature` (a type of `caller`) and whose body is declaration
 * `declIndex` of `body`: the required parameters (in signature order, as m3-instantiate binds them) whose type is a string, number or
 * boolean literal, or an object with such members that the body only reads. Undefined when nothing can be decided (no literal
 * parameter, or bindings that do not line up with the signature).
 */
export function literalFacts(caller: TreeSeg, signature: number, body: TreeSeg, declIndex: number,
  written: ReadonlySet<number>, roots: DeclExecRoots, isShadowRead: ShadowRead): LiteralFacts | undefined {
  const fn = caller.types.getType(asLocalTypeId(signature));
  if (fn?.tag !== TY_FUNC || fn.signatures.length !== 1) return undefined;
  const params = fn.signatures[0]!.params;
  const bindings = declIndex < 0 ? undefined : body.declParamsOf(declIndex);
  if (bindings === undefined || bindings.length < params.length) return undefined;
  const facts = new Map<BindingId, Literal | LiteralMembers>(); // detour-ok: one signature supplies facts only for the current body walk
  params.forEach((p, i) => {
    if (p.optional || p.rest || written.has(bindings[i]!)) return;
    const t = caller.types.getType(p.type);
    const members = literalMembers(t, id => caller.types.getType(asLocalTypeId(id)));
    if (members !== undefined && recordOnlyRead(body, bindings[i]!, roots, isShadowRead)) facts.set(bindings[i]!, members);
    if (t?.tag !== TY_LIT) return;
    if (t.lit.kind === LIT_STRING || t.lit.kind === LIT_NUMBER || t.lit.kind === LIT_BOOLEAN) facts.set(bindings[i]!, t.lit.value);
  });
  return facts.size > 0 ? { params: facts, isShadowRead } : undefined;
}

/** The binding `n` reads as it is: no write, and no narrowing, which m1 lowers to a check. */
function plainRead(seg: TreeSeg, n: NodeId): BindingId | undefined {
  if (seg.kindOf(n) !== HK_LOCAL_GET) return undefined;
  const bind = asBindingId(seg.slotA(n)), read = seg.typeOf(n) as number;
  return read === 0 || read === (seg.getBind(bind).typeId as number) ? bind : undefined;
}

/** The binding behind the receiver of a member read, through at most one checked assertion (`(o as T).name`), as readOnlyRecords follows it. */
function receiverOf(seg: TreeSeg, n: NodeId): BindingId | undefined {
  return plainRead(seg, seg.kindOf(n) === HK_CONVERT && seg.slotB(n) === CONV_CHECK ? asNodeId(seg.slotA(n)) : n);
}

/**
 * The binding and the name of the member `n` reads, in the one form t5 gives a named read of a plain object (t5-calls lowerPropRead):
 * `{ const r = o; @lang shadowRead(r, "name", r.name) }`. Any other form is no member read, so the object counts as escaping.
 */
function memberRead(seg: TreeSeg, n: NodeId, isShadowRead: ShadowRead): { readonly owner: BindingId; readonly name: string } | undefined {
  if (seg.kindOf(n) !== HK_BLOCK_EXPR || readHeadSliceLen(seg, n) !== 1) return undefined;
  const init = readHeadSliceAt(seg, n, 0), call = asNodeId(seg.slotA(n));
  if (seg.kindOf(init) !== HK_LET || seg.slotA(init) === 0 || seg.kindOf(call) !== HK_CALL_DIRECT || !isShadowRead(seg, call)) return undefined;
  const owner = receiverOf(seg, asNodeId(seg.slotA(init))), key = readCallArgAt(seg, call, 1);
  if (owner === undefined || plainRead(seg, readCallArgAt(seg, call, 0)) !== seg.slotB(init) || seg.kindOf(key) !== HK_LIT_STR) return undefined;
  return { owner, name: seg.strings.get(asStrId(seg.slotA(key))) };
}

/**
 * Every use of `bind`, an object, reads a member of it, compares it strictly or takes its typeof. Branches only another kind of value
 * takes (`typeof o === "string"`) do not count: m3-instantiate folds those first, before it looks at the uses.
 */
function recordOnlyRead(seg: TreeSeg, bind: BindingId, roots: DeclExecRoots, isShadowRead: ShadowRead): boolean {
  let only = true;
  const object: LiteralFacts = { params: new Map([[bind, new Map<string, Literal>()]]), isShadowRead };
  const stack: NodeId[] = [];
  forEachDeclExecRoot(roots, root => {
    stack.push(root);
    while (stack.length > 0) {
      const n = stack.pop()!;
      const k = seg.kindOf(n);
      if (k === HK_LOCAL_GET && seg.slotA(n) === bind) only = false;
      if (memberRead(seg, n, isShadowRead)?.owner === bind) continue;
      const live = liveChildren(seg, n, object);
      if (live !== undefined) { stack.push(...live); continue; }
      const tests = (k === HK_UNARY && readUnaryOp(seg, seg.at(n, HK_UNARY)) === UOP_TYPEOF) ||
        (k === HK_BINARY && (readBinaryOp(seg, n) === BOP_EQ || readBinaryOp(seg, n) === BOP_NE));
      forEachChild(seg, n, c => { if (!tests || plainRead(seg, c) !== bind) stack.push(c); });
    }
  });
  return only;
}

/**
 * Whether the literal `value` is inside type `t` of `seg` the way m3-instantiate's isSubtypeOf sees it: the literal type itself, its
 * primitive, or a union with such a member. Anything else (an enum, an intersection, a type parameter) is not claimed.
 */
function holdsLiteral(seg: TreeSeg, t: number, value: string | number | boolean): boolean {
  const e = seg.types.getType(asLocalTypeId(t));
  if (e === undefined) return false;
  if (e.tag === TY_LIT) return e.lit.value === value && (e.lit.kind === LIT_STRING || e.lit.kind === LIT_NUMBER || e.lit.kind === LIT_BOOLEAN);
  if (e.tag === TY_STRING) return typeof value === "string";
  if (e.tag === TY_NUMBER) return typeof value === "number";
  if (e.tag === TY_BOOLEAN) return typeof value === "boolean";
  if (e.tag === TY_UNION) return e.members.some(m => holdsLiteral(seg, m, value));
  return false;
}

/** A literal operand, the fact of an object (equal to no literal), or undefined (not decided). */
function operand(seg: TreeSeg, n: NodeId, facts: LiteralFacts): Literal | LiteralMembers | undefined {
  switch (seg.kindOf(n)) {
    case HK_BLOCK_EXPR: {
      const member = memberRead(seg, n, facts.isShadowRead);
      const fact = member === undefined ? undefined : facts.params.get(member.owner);
      if (member === undefined || typeof fact !== "object") return undefined;
      const value = fact.get(member.name);
      // m3 folds string and boolean members, and a read narrowed below its primitive is a check it keeps
      const read = seg.types.getType(seg.typeOf(n))?.tag;
      if (typeof value === "string" && (read === TY_STRING || read === TY_UNKNOWN)) return value;
      return typeof value === "boolean" && (read === TY_BOOLEAN || read === TY_UNKNOWN) ? value : undefined;
    }
    case HK_UNARY: {
      if (readUnaryOp(seg, seg.at(n, HK_UNARY)) !== UOP_TYPEOF) return undefined;
      const bind = plainRead(seg, asNodeId(seg.slotA(n)));
      const fact = bind === undefined ? undefined : facts.params.get(bind);
      return fact === undefined ? undefined : typeof fact;
    }
    case HK_LOCAL_GET: {
      const bind = asBindingId(seg.slotA(n));
      const fact = facts.params.get(bind);
      if (fact === undefined) return undefined;
      if (typeof fact === "object") return plainRead(seg, n) === undefined ? undefined : fact;
      // the checker's flow-narrowed type of this read (an earlier type predicate, typeof / instanceof guard or comparison). m1 lowers a read
      // typed other than the binding to OP_CONVERT_CHECK, which m3 folds only when the literal is a subtype of the narrowed type; a
      // narrowing disjoint from the literal stays a checked read MIR keeps, so the walk must not decide it either.
      const read = seg.typeOf(n) as number;
      if (read === 0 || read === (seg.getBind(bind).typeId as number) || holdsLiteral(seg, read, fact)) return fact;
      return undefined;
    }
    case HK_LIT_STR: return readLitStr(seg, n);
    case HK_LIT_NUM: return readLitNum(seg, n);
    case HK_LIT_BOOL: return readLitBool(seg, n);
    default: return undefined;
  }
}

/** The value of condition `n` under `facts`, or undefined when m3-instantiate would not decide it. */
export function decide(seg: TreeSeg, n: NodeId, facts: LiteralFacts): boolean | undefined {
  const k = seg.kindOf(n);
  if (k === HK_LIT_BOOL) return readLitBool(seg, n);
  if (k === HK_BINARY) {
    const op = readBinaryOp(seg, n);
    if (op !== BOP_EQ && op !== BOP_NE) return undefined;
    const a = operand(seg, readBinaryLeft(seg, n), facts);
    const b = operand(seg, readBinaryRight(seg, n), facts);
    if (a === undefined || b === undefined || (typeof a === "object" && typeof b === "object")) return undefined;
    return (a === b) === (op === BOP_EQ);
  }
  if (k === HK_LOGICAL) {
    const op = readLogicalOp(seg, n);
    if (op !== LOP_AND && op !== LOP_OR) return undefined;
    const a = decide(seg, readBinaryLeft(seg, n), facts);
    if (a === undefined) return undefined;
    if (op === LOP_AND ? !a : a) return a;
    return decide(seg, readBinaryRight(seg, n), facts);
  }
  return undefined;
}

/**
 * The children of `n` the sub-entry can evaluate, when `n` is a branch whose condition (or short-circuit left side) is decided;
 * undefined otherwise (every child is live).
 */
export function liveChildren(seg: TreeSeg, n: NodeId, facts: LiteralFacts): readonly NodeId[] | undefined {
  const k = seg.kindOf(n);
  if (k === HK_IF) {
    const c = decide(seg, readIfCond(seg, n), facts);
    if (c === undefined) return undefined;
    return [readIfCond(seg, n), c ? readIfThen(seg, n) : readIfElse(seg, n)];
  }
  if (k === HK_COND) {
    const c = decide(seg, readCondTest(seg, n), facts);
    if (c === undefined) return undefined;
    return [readCondTest(seg, n), c ? readCondThen(seg, n) : readCondElse(seg, n)];
  }
  if (k === HK_LOGICAL) {
    const op = readLogicalOp(seg, n);
    if (op !== LOP_AND && op !== LOP_OR) return undefined;
    const a = decide(seg, readBinaryLeft(seg, n), facts);
    if (a === undefined || (op === LOP_AND ? a : !a)) return undefined;
    return [readBinaryLeft(seg, n)];
  }
  return undefined;
}
