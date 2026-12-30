import { isBigIntType, stripNullishType } from "../../shared/typemodel.ts";
import { T4PassBase } from "./t4-base.ts";
// @typelith/compiler/fe t4-desugar second sub-pass: optional chains (TK_OPT_CHAIN + TK_OPT_PROP/ELEM/CALL),
// compound arithmetic/bit assignment (TK_ASSIGN op!=ASSIGN), logical assignment (TK_ASSIGN_LOGICAL), prefix/postfix increment and decrement (TK_UPDATE) and tagged templates
// (TK_TAGGED_TEMPLATE → TK_CALL, t4-template.ts).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { copySavedReference } from "../../shared/eval-order.ts";
import { NO_NODE, NO_TYPE, asBindingId, asExprId, asNodeId, asStrId, type BindingId, type ExprId, type LocalTypeId, type NodeId, type StmtId, type StrId } from "../../../hir/ids.ts";
import {
  withNodeOrigin, inferExprType,
  mapChildrenInPlace,
  readAssignOp,
  copyCallArgs,
  readConvertKind,
  copyCallTypeArgs,
  readBinaryLeft,
  readBinaryOp,
  readBinaryRight,
  readLogicalOp,
  readUnaryOp,
  readUnaryOperand,
  type HirEditor,
  type NodeOf,
  type TirNodeBuilder,
} from "../../../hir/tree/ops.ts";
import {
  AOP_ADD,
  AOP_ASSIGN,
  AOP_BIT_AND,
  AOP_BIT_OR,
  AOP_BIT_XOR,
  AOP_DIV,
  AOP_EXP,
  AOP_MOD,
  AOP_MUL,
  AOP_SHL,
  AOP_SHR,
  AOP_SUB,
  AOP_USHR,
  BOP_ADD,
  BOP_BIT_AND,
  BOP_BIT_OR,
  BOP_BIT_XOR,
  BOP_DIV,
  BOP_EXP,
  BOP_MOD,
  BOP_MUL,
  BOP_SHL,
  BOP_SHR,
  BOP_SUB,
  BOP_USHR,
  FLAG_CALL_THIS, FLAG_UPD_PREFIX,
  FLAG_PROP_SET_PRIVATE,
  FLAG_PROP_SET_STATIC_DATA,
  FLAG_PROP_SET_SUPER,
  HK_BINARY,
  HK_UNARY,
  HK_CONVERT,
  CONV_CHECK,
  HK_ELEM,
  HK_PROP,
  LOP_AND,
  LOP_NULLISH,
  LOP_OR,
  NK_NONE,
  TK_ASSIGN,
  TK_ASSIGN_LOGICAL,
  TK_CALL,
  TK_IDENT,
  TK_OPT_CALL,
  TK_OPT_CHAIN,
  TK_OPT_ELEM,
  TK_OPT_PROP,
  TK_PRIVATE_NAME,
  TK_SUPER_PROP,
  TK_TYPE_ASSERT,
  TK_TAGGED_TEMPLATE,
  TK_UPDATE,
  UOP_BIT_NOT,
  UOP_NEG,
  UOP_NOT,
  UOP_IS_NULLISH,
  UPD_DEC,
  VAR_CONST,
  VAR_LET,
  type AssignOp,
  type BOp,
  type LOp,
  type UpdateOp,
} from "../../../hir/schema.ts";
import { BIND_LET, type WorkSeg } from "../../../hir/tree/segment.ts";
import { TY_FUNC, TY_NULL, TY_OBJECT, TY_UNDEFINED, TY_UNION, TY_VOID, TypeTable } from "../../../hir/types/types.ts";
import { desugarTaggedTemplate } from "./t4-template.ts";
import { IS_RELATIONAL, dispatchNumeric, isNumberBigintUnion, numericKindsOf, widenTo } from "./t4-numeric-union.ts";
import type { LangItemLookup } from "../t5/t5-lang.ts";

// ---- 1. Origin tracking, synthetic local bindings and type query helpers shared by the three t4 passes ----

export interface SynthTempCounter {
  next: number;
}

export interface SynthBindInfo {
  readonly bind: BindingId;
  readonly nameStr: StrId;
  readonly typeId: LocalTypeId;
}

function isNullishType(types: TypeTable, id: LocalTypeId): boolean {
  const e = types.getType(TypeTable.unwrapLocalType(types, id));
  if (e?.tag === TY_UNION) return e.members.every(m => isNullishType(types, m));
  return e?.tag === TY_UNDEFINED || e?.tag === TY_NULL || e?.tag === TY_VOID;
}

export function emitTempIdent(
  tb: TirNodeBuilder,
  info: SynthBindInfo,
  overrideTypeId?: LocalTypeId,
): NodeOf<typeof TK_IDENT> {
  return tb.ident(overrideTypeId !== undefined ? overrideTypeId : info.typeId, info.bind, info.nameStr);
}

/** Consume the visited left-hand side, retaining only identifier targets in TK_ASSIGN. */
export function writeTarget(ed: HirEditor, tb: TirNodeBuilder, result: LocalTypeId, lhs: NodeId, rhs: ExprId): ExprId {
  const work = ed.work;
  while (work.kindOf(lhs) === HK_CONVERT || work.kindOf(lhs) === TK_TYPE_ASSERT) {
    const inner = asNodeId(work.slotA(lhs));
    work.freeNode(lhs);
    lhs = inner;
  }
  const kind = work.kindOf(lhs);
  if (kind === TK_IDENT) return tb.assign(result, AOP_ASSIGN, lhs, rhs);
  if (kind !== HK_ELEM && kind !== HK_PROP && kind !== TK_PRIVATE_NAME && kind !== TK_SUPER_PROP) {
    throw new Error(`t4-ops-chain: unsupported assignment target ${kind} at node #${lhs}`);
  }
  const obj = asExprId(work.slotA(lhs));
  const key = work.slotB(lhs);
  const target = work.typeOf(lhs);
  const write = kind === HK_ELEM
    ? ed.elemSet(result, obj, asExprId(key), rhs, target, work.flagsOf(lhs) & (FLAG_PROP_SET_SUPER | FLAG_PROP_SET_STATIC_DATA))
    : ed.propSet(result, obj, asStrId(key), rhs, target,
      kind === TK_PRIVATE_NAME ? FLAG_PROP_SET_PRIVATE : kind === TK_SUPER_PROP ? FLAG_PROP_SET_SUPER : work.flagsOf(lhs) & FLAG_PROP_SET_STATIC_DATA);
  work.freeNode(lhs);
  return write;
}

/**
 * The return type of a callee of a single-signature function type, else `fallback`. The inner call of an optional call
 * `f?.()` has the callee's own return type; only the chain's result (the join with the short-circuit `undefined`) has
 * the chain type, or a `() => void` callback returning a value would fail the `void | undefined` check.
 */
function calleeReturnType(typeTable: TypeTable, fnTy: LocalTypeId, fallback: LocalTypeId): LocalTypeId {
  if (fnTy === NO_TYPE) return fallback;
  const entry = typeTable.getType(TypeTable.unwrapLocalType(typeTable, fnTy));
  // a generic callee keeps the node type: its signature return type is still in terms of its own type parameters
  // a callable object (`interface L { (): void; once?: boolean }`) has one call signature and no construct signature
  const sigs = entry?.tag === TY_FUNC ? entry.signatures
    : entry?.tag === TY_OBJECT && entry.constructSignatures.length === 0 ? entry.callSignatures : undefined;
  if (sigs === undefined || sigs.length !== 1 || sigs[0]!.typeParams.length !== 0) return fallback;
  return sigs[0]!.returnType;
}

/** Nullish test `v == null` (v is already in the temporary local BindingId) */
export function emitNullishTest(
  ed: HirEditor,
  tb: TirNodeBuilder,
  typeTable: TypeTable,
  valInfo: SynthBindInfo,
): ExprId {
  return ed.unary(typeTable.internBoolean(), UOP_IS_NULLISH, emitTempIdent(tb, valInfo));
}

// ---- 2. Operator mapping and single-evaluation abstraction of lvalues ----

function assignOpToBinaryOp(op: AssignOp): BOp {
  switch (op) {
    case AOP_ADD: return BOP_ADD;
    case AOP_SUB: return BOP_SUB;
    case AOP_MUL: return BOP_MUL;
    case AOP_DIV: return BOP_DIV;
    case AOP_MOD: return BOP_MOD;
    case AOP_EXP: return BOP_EXP;
    case AOP_BIT_OR: return BOP_BIT_OR;
    case AOP_BIT_XOR: return BOP_BIT_XOR;
    case AOP_BIT_AND: return BOP_BIT_AND;
    case AOP_SHL: return BOP_SHL;
    case AOP_SHR: return BOP_SHR;
    case AOP_USHR: return BOP_USHR;
    case AOP_ASSIGN:
      throw new Error("assignOpToBinaryOp: AOP_ASSIGN is not a compound assignment operator");
  }
}

interface PreparedLValue {
  readonly setupStmts: readonly StmtId[];
  readonly valueType: LocalTypeId;
  read(): ExprId;
  write(rhsExpr: ExprId, assignResultType: LocalTypeId): ExprId;
}

// ---- 3. Description of optional chain links ----

type ChainLink = { readonly origNode: NodeId; readonly typeId: LocalTypeId } & (
  | { readonly kind: "check"; readonly isOpt: false }
  | { readonly kind: "prop"; readonly isOpt: boolean; readonly propStr: StrId }
  | { readonly kind: "priv"; readonly isOpt: false; readonly privStr: StrId }
  | { readonly kind: "elem"; readonly isOpt: boolean; readonly rawIndexExpr: ExprId }
  | { readonly kind: "call"; readonly isOpt: boolean; readonly rawArgs: readonly ExprId[]; readonly targs: readonly LocalTypeId[] }
);

// ---- 4. OpsChainDesugarer (instance state only, no mutable module state) ----

class OpsChainDesugarer extends T4PassBase {
  private readonly langItem: LangItemLookup | undefined;

  constructor(work: WorkSeg, typeTable: TypeTable, counter: SynthTempCounter, langItem: LangItemLookup | undefined) {
    super(work, typeTable, counter);
    this.langItem = langItem;
  }

  protected visitRoots(roots: NodeId[]): void {
    this.work.setRoots(roots.map(r => r === NO_NODE ? r : this.visitNode(r)));
  }

  visitNode(id: NodeId): NodeId {
    if (id === NO_NODE) return NO_NODE;
    const kind = this.work.kindOf(id);
    if (kind === NK_NONE) return id;

    switch (kind) {
      case TK_OPT_CHAIN:
        return this.desugarOptChain(id);
      case TK_CALL:
        return this.desugarCall(id);
      case TK_ASSIGN: {
        const op = readAssignOp(this.work, this.work.at(id, TK_ASSIGN));
        if (op !== AOP_ASSIGN) {
          return this.desugarCompoundAssign(id, op);
        }
        const work = this.work;
        mapChildrenInPlace(work, id, this.visitChild);
        const lhs = asNodeId(work.slotA(id));
        if (work.kindOf(lhs) === TK_IDENT) return id;
        const out = withNodeOrigin(work, id, () =>
          writeTarget(this.ed, this.tb, work.typeOf(id), lhs, asExprId(work.slotB(id))));
        work.freeNode(id);
        return out;
      }
      case TK_ASSIGN_LOGICAL:
        return this.desugarLogicalAssign(id);
      case TK_UPDATE:
        return this.desugarUpdate(id);
      case HK_BINARY:
        mapChildrenInPlace(this.work, id, this.visitChild);
        return this.dispatchRelational(id);
      case HK_UNARY:
        mapChildrenInPlace(this.work, id, this.visitChild);
        return this.dispatchUnary(id);
      case TK_TAGGED_TEMPLATE: {
        // Tagged template → ordinary call (t4-template.ts): desugar the callee and arguments first.
        mapChildrenInPlace(this.work, id, this.visitChild);
        const call = withNodeOrigin(this.work, id, () =>
          desugarTaggedTemplate(this.work, this.typeTable, this.ed, this.tb, this.langItem, id));
        this.work.freeNode(id);
        return call;
      }
      default:
        mapChildrenInPlace(this.work, id, this.visitChild);
        return id;
    }
  }

  private visitExpr(id: ExprId): ExprId {
    return asExprId(this.visitNode(id));
  }

  // ---- 4.1 Optional chain desugaring (keeps the short-circuit range of the whole TK_OPT_CHAIN, single evaluation of the receiver of optional method calls, and this) ----

  /**
   * `(a?.b)(…)`: the parentheses end the short circuit, but the value is still a reference to the member and the call passes a as `this`. The last link stores its
   * receiver in a variable; when the chain was left early the callee is undefined and the call throws.
   */
  private desugarCall(id: NodeId): NodeId {
    const work = this.work;
    let callee = asNodeId(work.slotA(id));
    while (work.kindOf(callee) === HK_CONVERT) callee = asNodeId(work.slotA(callee));
    const last = work.kindOf(callee) === TK_OPT_CHAIN ? work.kindOf(asNodeId(work.slotA(callee))) : NK_NONE;
    if ((work.flagsOf(id) & FLAG_CALL_THIS) !== 0 || (last !== TK_OPT_PROP && last !== HK_PROP && last !== TK_OPT_ELEM && last !== HK_ELEM)) {
      mapChildrenInPlace(work, id, this.visitChild);
      return id;
    }
    const type = work.typeOf(id), args = copyCallArgs(work, id), targs = copyCallTypeArgs(work, id);
    const unknownTy = this.typeTable.internUnknown(), undefTy = this.typeTable.internUndefined();
    const receiver = this.newTemp("optRecv", unknownTy, BIND_LET);
    this.memberReceiver = { chain: callee, receiver };
    const fn = this.visitExpr(asExprId(work.slotA(id)));
    const out = withNodeOrigin(work, id, (): ExprId => {
      const call = this.tb.call(type, fn, [emitTempIdent(this.tb, receiver), ...this.desugarExprList(args)], targs);
      work.setFlags(call, FLAG_CALL_THIS);
      return this.ed.blockExpr(type, [this.ed.letStmt(receiver.bind, this.ed.litUndef(undefTy), VAR_LET)], call);
    });
    work.freeNode(id);
    return out;
  }

  /** The chain whose last link, a member access, stores its receiver (desugarCall). */
  private memberReceiver: { readonly chain: NodeId; readonly receiver: SynthBindInfo } | undefined;

  private desugarOptChain(chainId: NodeId): ExprId {
    const receiver = this.memberReceiver?.chain === chainId ? this.memberReceiver.receiver : undefined;
    if (receiver !== undefined) this.memberReceiver = undefined;
    const work = this.work;
    const chainType = work.typeOf(chainId);
    const innerRoot = asExprId(work.slotA(chainId));

    const linksRev: ChainLink[] = [];
    const innerChains: NodeId[] = [];
    let cur: ExprId = innerRoot;
    for (;;) {
      const k = work.kindOf(cur);
      // T3 turns a polymorphic-this assertion into a check. Keep it on the taken edge.
      if (k === HK_CONVERT && readConvertKind(work, work.at(cur, HK_CONVERT)) === CONV_CHECK) {
        linksRev.push({ kind: "check", isOpt: false, origNode: cur, typeId: work.typeOf(cur) });
        cur = asExprId(work.slotA(cur));
        continue;
      }
      if (k === TK_OPT_PROP || k === HK_PROP) {
        linksRev.push({
          kind: "prop",
          isOpt: k === TK_OPT_PROP,
          origNode: cur,
          typeId: work.typeOf(cur),
          propStr: asStrId(work.slotB(cur)),
        });
        cur = asExprId(work.slotA(cur));
        continue;
      }
      if (k === TK_PRIVATE_NAME && work.slotA(cur) !== 0) {
        linksRev.push({
          kind: "priv",
          isOpt: false,
          origNode: cur,
          typeId: work.typeOf(cur),
          privStr: asStrId(work.slotB(cur)),
        });
        cur = asExprId(work.slotA(cur));
        continue;
      }
      if (k === TK_OPT_ELEM || k === HK_ELEM) {
        linksRev.push({
          kind: "elem",
          isOpt: k === TK_OPT_ELEM,
          origNode: cur,
          typeId: work.typeOf(cur),
          rawIndexExpr: asExprId(work.slotB(cur)),
        });
        cur = asExprId(work.slotA(cur));
        continue;
      }
      if (k === TK_OPT_CALL || k === TK_CALL) {
        linksRev.push({
          kind: "call",
          isOpt: k === TK_OPT_CALL,
          origNode: cur,
          typeId: work.typeOf(cur),
          rawArgs: copyCallArgs(work, cur),
          targs: copyCallTypeArgs(work, cur),
        });
        cur = asExprId(work.slotA(cur));
        continue;
      }
      // `a?.m?.()`: the checker encodes `a?.m` as an inner TK_OPT_CHAIN that is the callee of the outer optional call. Merge it into one chain only if the consuming link is itself optional
      // (`(a?.m)?.()` and `a?.m?.()` short-circuit the same and keep the receiver `this`); not before a non-optional link (`(a?.b).c` throws when a is nullish).
      // Without merging, the outer call would call the inner result as a plain function value and lose the receiver (method value entry checks this_val and throws TypeError).
      if (k === TK_OPT_CHAIN && linksRev.length > 0 && linksRev[linksRev.length - 1]!.isOpt) {
        innerChains.push(cur);
        cur = asExprId(work.slotA(cur));
        continue;
      }
      break;
    }

    const links: ChainLink[] = [];
    for (let i = linksRev.length - 1; i >= 0; i--) {
      links.push(linksRev[i]!);
    }

    const loweredBase = this.visitExpr(cur);
    const result = withNodeOrigin(work, chainId, () => this.buildChainStep(links, 0, loweredBase, chainType, receiver));

    // Release the dismantled links and the TK_OPT_CHAIN shell so that no TK_OPT_* remains.
    for (let i = 0; i < links.length; i++) {
      work.freeNode(links[i]!.origNode);
    }
    for (const inner of innerChains) work.freeNode(inner);
    work.freeNode(chainId);
    return result;
  }

  private buildChainStep(
    links: readonly ChainLink[],
    index: number,
    curExpr: ExprId,
    chainResultType: LocalTypeId,
    receiver?: SynthBindInfo,
  ): ExprId {
    if (index >= links.length) return curExpr;
    const link = links[index]!;
    // the checker types a link inside an optional chain with the chain's `| undefined` (`a?.b` in `a?.b.c()` is `B | undefined`).
    // A link followed by a non-optional one is a receiver the checker has proven not nullish (otherwise `.c` is a TS error),
    // and here it is only reached past the null test: its own type is without the nullish part, or a method call on it
    // (`a?.fields.find(…)`) would be a call on a union with undefined instead of on the array (no std binding, a send).
    const next = links[index + 1];
    const linkTy = next !== undefined && next.kind !== "check" && !next.isOpt ? stripNullishType(this.typeTable, link.typeId) : link.typeId;
    const work = this.work;
    const ed = this.ed;
    const tb = this.tb;
    const stored = (base: ExprId): ExprId => {
      if (receiver === undefined || index !== links.length - 1) return base;
      const type = inferExprType(work, base);
      return ed.seq(type, tb.assign(type, AOP_ASSIGN, emitTempIdent(tb, receiver), base), emitTempIdent(tb, receiver, type));
    };

    if (!link.isOpt) {
      const nextExpr = withNodeOrigin(work, link.origNode, (): ExprId => {
        if (link.kind === "check") {
          const check = ed.convert(linkTy, CONV_CHECK, curExpr);
          work.setFlags(check, work.flagsOf(link.origNode));
          return check;
        }
        if (link.kind === "prop") {
          return ed.prop(linkTy, stored(curExpr), link.propStr);
        }
        if (link.kind === "priv") {
          return tb.privateName(linkTy, curExpr, link.privStr);
        }
        if (link.kind === "elem") {
          return ed.elem(linkTy, stored(curExpr), this.visitExpr(link.rawIndexExpr));
        }
        const args = this.desugarExprList(link.rawArgs);
        const calleeTy = stripNullishType(this.typeTable, work.typeOf(curExpr));
        return tb.call(this.innerCallType(index === links.length - 1, calleeTy, linkTy), curExpr, args, link.targs);
      });
      return this.buildChainStep(links, index + 1, nextExpr, chainResultType, receiver);
    }

    const undefTy = this.typeTable.internUndefined();

    // Optional property / index: let v = curExpr; (v === null || v === undefined) ? undefined : <rest>
    if (link.kind === "prop" || link.kind === "elem") {
      return withNodeOrigin(work, link.origNode, (): ExprId => {
        const stmts: StmtId[] = [];
        const receiverTy = inferExprType(work, curExpr);
        // Snapshot the declared value before consuming a flow narrowing.
        // A handler-shared local may hold undefined despite its read type.
        if (work.kindOf(curExpr) === TK_IDENT && work.slotA(curExpr) > 0) {
          const declared = work.getBind(asBindingId(work.slotA(curExpr))).typeId;
          if (declared !== NO_TYPE) work.setType(curExpr, declared);
        }
        // A receiver that is never anything but undefined or null leaves the chain here: there is no access to write.
        const storedTy = inferExprType(work, curExpr);
        if (isNullishType(this.typeTable, storedTy)) return ed.seq(chainResultType, curExpr, ed.litUndef(undefTy));
        const baseTemp = this.ensureStoredInTemp(curExpr, "opt", stmts);
        const nonNullTy = stripNullishType(this.typeTable, isNullishType(this.typeTable, receiverTy) ? storedTy : receiverTy);
        const nonNullBase = stored(emitTempIdent(tb, baseTemp, nonNullTy));
        const stepExpr: ExprId =
          link.kind === "prop"
            ? ed.prop(linkTy, nonNullBase, link.propStr)
            : ed.elem(linkTy, nonNullBase, this.visitExpr(link.rawIndexExpr));
        const restExpr = this.buildChainStep(links, index + 1, stepExpr, chainResultType, receiver);
        const cond = ed.cond(
          chainResultType,
          emitNullishTest(ed, tb, this.typeTable, baseTemp),
          ed.litUndef(undefTy),
          restExpr,
        );
        return stmts.length === 0 ? cond : ed.blockExpr(chainResultType, stmts, cond);
      });
    }

    // Optional call link.kind === "call": if the callee is a member access base.m / base[k] / base.#m, first store base (and index k)
    // in a temporary recv (single evaluation); after the nullish test call the function already read and keep this (the member is not read again).
    return withNodeOrigin(work, link.origNode, (): ExprId => {
      const stmts: StmtId[] = [];
      const curKind = work.kindOf(curExpr);

      if (curKind === HK_PROP || curKind === TK_SUPER_PROP || curKind === TK_PRIVATE_NAME || curKind === HK_ELEM) {
        const memberTy = work.typeOf(curExpr);
        const rawRecv = asExprId(work.slotA(curExpr));
        const recvTemp = this.ensureStoredInTemp(rawRecv, "recv", stmts);
        const nonNullRecvTy = stripNullishType(this.typeTable, recvTemp.typeId);
        // The existing member node consumes its key once, after the receiver.
        work.setSlotA(curExpr, emitTempIdent(tb, recvTemp, nonNullRecvTy));
        const fnTemp = this.ensureStoredInTemp(curExpr, "fn", stmts);
        const nonNullFnTy = stripNullishType(this.typeTable, memberTy);
        const args = this.desugarExprList(link.rawArgs);
        const fn = emitTempIdent(tb, fnTemp, nonNullFnTy);
        const callExpr = tb.call(this.innerCallType(index === links.length - 1, nonNullFnTy, linkTy), fn,
          [emitTempIdent(tb, recvTemp, nonNullRecvTy), ...args], link.targs);
        work.setFlags(callExpr, FLAG_CALL_THIS);
        const restExpr = this.buildChainStep(links, index + 1, callExpr, chainResultType, receiver);
        const cond = ed.cond(
          chainResultType,
          emitNullishTest(ed, tb, this.typeTable, fnTemp),
          ed.litUndef(undefTy),
          restExpr,
        );
        return ed.blockExpr(chainResultType, stmts, cond);
      }

      // Optional call of a plain function value fn?.(args)
      const fnTemp = this.ensureStoredInTemp(curExpr, "fn", stmts);
      const nonNullFnTy = stripNullishType(this.typeTable, fnTemp.typeId);
      const args = this.desugarExprList(link.rawArgs);
      const callExpr = tb.call(this.innerCallType(index === links.length - 1, nonNullFnTy, linkTy), emitTempIdent(tb, fnTemp, nonNullFnTy), args, link.targs);
      const restExpr = this.buildChainStep(links, index + 1, callExpr, chainResultType, receiver);
      const cond = ed.cond(
        chainResultType,
        emitNullishTest(ed, tb, this.typeTable, fnTemp),
        ed.litUndef(undefTy),
        restExpr,
      );
      return stmts.length === 0 ? cond : ed.blockExpr(chainResultType, stmts, cond);
    });
  }

  /**
   * The node type of a call inside a chain. Only the chain's last link carries the whole chain's `| undefined` (the
   * outer call chain type); there the call takes the callee's own return type. An inner link's type is already
   * stripped of the nullish part (linkTy), and a generic callee keeps the node type (calleeReturnType).
   */
  private innerCallType(isLast: boolean, calleeTy: LocalTypeId, linkTy: LocalTypeId): LocalTypeId {
    return isLast ? calleeReturnType(this.typeTable, calleeTy, linkTy) : linkTy;
  }

  private desugarExprList(rawExprs: readonly ExprId[]): ExprId[] {
    const out: ExprId[] = [];
    for (let i = 0; i < rawExprs.length; i++) {
      out.push(this.visitExpr(rawExprs[i]!));
    }
    return out;
  }

  // ---- 4.2 Single-evaluation lvalue preparation (TK_IDENT / HK_PROP / HK_ELEM / TK_PRIVATE_NAME / TK_SUPER_PROP) ----

  // the checker strips ! from assignment targets so they remain writable. For
  // numeric read-modify-write the checked result type still requires a
  // non-null operand. Check the read once, before evaluating the RHS.
  private numericTarget(id: NodeId, result: LocalTypeId): PreparedLValue {
    const lv = this.prepareLValue(id);
    const type = stripNullishType(this.typeTable, lv.valueType);
    if (type === lv.valueType || !numericKindsOf(this.typeTable, result) || !numericKindsOf(this.typeTable, type)) return lv;
    return {
      setupStmts: lv.setupStmts,
      valueType: type,
      read: () => this.ed.convert(type, CONV_CHECK, lv.read()),
      write: lv.write,
    };
  }

  private prepareLValue(rawLhsId: NodeId): PreparedLValue {
    const work = this.work;
    const ed = this.ed;
    const tb = this.tb;

    let lhsId = rawLhsId;
    while (work.kindOf(lhsId) === HK_CONVERT || work.kindOf(lhsId) === TK_TYPE_ASSERT) {
      const inner = asNodeId(work.slotA(lhsId));
      work.freeNode(lhsId);
      lhsId = inner;
    }

    const setupStmts: StmtId[] = [];
    this.saveReference(lhsId, setupStmts);
    // The read owns the original target. The write consumes a distinct
    // target built solely from the saved receiver/key or binding.
    const write = copySavedReference(work, lhsId);
    return {
      setupStmts, valueType: inferExprType(work, asExprId(lhsId)),
      read: () => asExprId(lhsId),
      write: (rhs, type) => writeTarget(ed, tb, type, write, rhs),
    };
  }

  // ---- 4.3 Compound arithmetic/bit assignment TK_ASSIGN (op !== AOP_ASSIGN) ----

  private desugarCompoundAssign(assignId: NodeId, op: AssignOp): ExprId {
    const work = this.work;
    const exprType = work.typeOf(assignId);
    const rawLhs = asNodeId(work.slotA(assignId));
    const rawRhs = asExprId(work.slotB(assignId));
    const bop = assignOpToBinaryOp(op);

    const out = withNodeOrigin(work, assignId, (): ExprId => {
      const lv = this.numericTarget(rawLhs, exprType);
      const rhs = this.visitExpr(rawRhs);
      const resType = exprType !== NO_TYPE ? exprType : lv.valueType;
      const computed = this.ed.binary(resType, bop, lv.read(), rhs);
      const writeExpr = lv.write(computed, resType);
      if (lv.setupStmts.length === 0) {
        return writeExpr;
      }
      return this.ed.blockExpr(resType, lv.setupStmts, writeExpr);
    });

    work.freeNode(assignId);
    return out;
  }

  // ---- 4.4 Logical assignment TK_ASSIGN_LOGICAL (&&= / ||= / ??=) ----

  private desugarLogicalAssign(assignId: NodeId): ExprId {
    const work = this.work;
    const exprType = work.typeOf(assignId);
    const op: LOp = readLogicalOp(work, work.at(assignId, TK_ASSIGN_LOGICAL));
    const rawLhs = asNodeId(work.slotA(assignId));
    const rawRhs = asExprId(work.slotB(assignId));

    const out = withNodeOrigin(work, assignId, (): ExprId => {
      const lv = this.prepareLValue(rawLhs);
      const rhs = this.visitExpr(rawRhs);
      const resType = exprType !== NO_TYPE ? exprType : lv.valueType;
      const curTemp = this.newTemp("cur", lv.valueType);
      const stmts: StmtId[] = [...lv.setupStmts, this.ed.letStmt(curTemp.bind, lv.read(), VAR_CONST)];

      const boolTy = this.typeTable.internBoolean();
      let condExpr: ExprId;
      if (op === LOP_NULLISH) {
        // cur == null ? (lhs = rhs) : cur (no write when not nullish)
        const isNullish = emitNullishTest(this.ed, this.tb, this.typeTable, curTemp);
        condExpr = this.ed.cond(
          resType,
          isNullish,
          lv.write(rhs, resType),
          emitTempIdent(this.tb, curTemp, stripNullishType(this.typeTable, curTemp.typeId)),
        );
      } else if (op === LOP_OR) {
        // !cur ? (lhs = rhs) : cur
        const notCur = this.ed.unary(boolTy, UOP_NOT, emitTempIdent(this.tb, curTemp));
        condExpr = this.ed.cond(resType, notCur, lv.write(rhs, resType), emitTempIdent(this.tb, curTemp));
      } else if (op === LOP_AND) {
        // !cur ? cur : (lhs = rhs)
        const notCur = this.ed.unary(boolTy, UOP_NOT, emitTempIdent(this.tb, curTemp));
        condExpr = this.ed.cond(resType, notCur, emitTempIdent(this.tb, curTemp), lv.write(rhs, resType));
      } else {
        throw new Error(`t4-ops-chain: unknown logical assign op ${op}`);
      }

      return this.ed.blockExpr(resType, stmts, condExpr);
    });

    work.freeNode(assignId);
    return out;
  }

  // ---- 4.5 Prefix/postfix TK_UPDATE (++ / --, number 1 and bigint 1n) ----

  private numericStep(x: SynthBindInfo, valType: LocalTypeId, bop: BOp): ExprId {
    const ed = this.ed, types = this.typeTable;
    return dispatchNumeric({ ed, types }, valType, [{ type: x.typeId, read: (n) => emitTempIdent(this.tb, x, n) }], ([v]) => {
      const armTy = this.work.typeOf(v!);
      const one = armTy === types.internBigInt() ? ed.litBigInt(armTy, 1n) : ed.litNum(armTy, 1);
      return widenTo(ed, valType, armTy, ed.binary(armTy, bop, v!, one));
    });
  }

  /** `a < b` etc.: when either side is `number | bigint`, dispatch on the runtime kind (compares mathematical values). */
  private dispatchRelational(id: NodeId): NodeId {
    const work = this.work, types = this.typeTable, ed = this.ed;
    const node = work.at(id, HK_BINARY);
    const op = readBinaryOp(work, node);
    const left = readBinaryLeft(work, node), right = readBinaryRight(work, node);
    const lt = inferExprType(work, left), rt = inferExprType(work, right);
    if (!IS_RELATIONAL(op) || lt === NO_TYPE || rt === NO_TYPE || !(isNumberBigintUnion(types, lt) || isNumberBigintUnion(types, rt))) return id;
    if (numericKindsOf(types, lt) === undefined || numericKindsOf(types, rt) === undefined) return id;
    const boolTy = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : types.internBoolean();
    const out = withNodeOrigin(work, id, (): ExprId => {
      const a = this.newTemp("cl", lt), b = this.newTemp("cr", rt);
      const stmts: StmtId[] = [ed.letStmt(a.bind, left, VAR_CONST), ed.letStmt(b.bind, right, VAR_CONST)];
      const reads = [a, b].map((t) => ({ type: t.typeId, read: (n?: LocalTypeId) => emitTempIdent(this.tb, t, n) }));
      return ed.blockExpr(boolTy, stmts, dispatchNumeric({ ed, types }, boolTy, reads, ([x, y]) => ed.binary(boolTy, op, x!, y!)));
    });
    work.freeNode(id);
    return out;
  }

  /** `-v` / `~v` (`v: number | bigint`): take the number or bigint branch by runtime kind (ToNumeric). */
  private dispatchUnary(id: NodeId): NodeId {
    const work = this.work, types = this.typeTable, ed = this.ed;
    const node = work.at(id, HK_UNARY);
    const op = readUnaryOp(work, node);
    const operand = readUnaryOperand(work, node);
    const ot = inferExprType(work, operand);
    if ((op !== UOP_NEG && op !== UOP_BIT_NOT) || ot === NO_TYPE || !isNumberBigintUnion(types, ot)) return id;
    // The checker types `-x` as number for `x: T extends number | bigint`; the value may be either.
    const resTy = isNumberBigintUnion(types, work.typeOf(id)) ? work.typeOf(id) : types.internUnion([types.internNumber(), types.internBigInt()]);
    const out = withNodeOrigin(work, id, (): ExprId => {
      const t = this.newTemp("un", ot);
      const let0 = ed.letStmt(t.bind, operand, VAR_CONST);
      const body = dispatchNumeric({ ed, types }, resTy, [{ type: ot, read: (n) => emitTempIdent(this.tb, t, n) }], ([x]) => {
        const armTy = work.typeOf(x!);
        return widenTo(ed, resTy, armTy, ed.unary(armTy, op, x!));
      });
      return ed.blockExpr(resTy, [let0], body);
    });
    work.freeNode(id);
    return out;
  }

  private desugarUpdate(updId: NodeId): ExprId {
    const work = this.work;
    const exprType = work.typeOf(updId);
    const op = work.slotB(updId) as UpdateOp;
    const isPrefix = (work.flagsOf(updId) & FLAG_UPD_PREFIX) !== 0;
    const rawTarget = asNodeId(work.slotA(updId));
    const bop = op === UPD_DEC ? BOP_SUB : BOP_ADD;

    const out = withNodeOrigin(work, updId, (): ExprId => {
      const lv = this.numericTarget(rawTarget, exprType);
      const isBig = isBigIntType(this.typeTable, exprType) || isBigIntType(this.typeTable, lv.valueType);
      const fallbackPrimTy = isBig ? this.typeTable.internBigInt() : this.typeTable.internNumber();
      const valType = exprType !== NO_TYPE ? exprType : lv.valueType !== NO_TYPE ? lv.valueType : fallbackPrimTy;
      // `number | bigint` adds or subtracts 1 / 1n by runtime kind (ToNumeric); the old value is read twice, and postfix yields it after the write.
      const mixed = isNumberBigintUnion(this.typeTable, valType);
      const old = isPrefix && !mixed ? undefined : this.newTemp("old", valType);
      const stmts: StmtId[] = [...lv.setupStmts];
      if (old !== undefined) stmts.push(this.ed.letStmt(old.bind, lv.read(), VAR_LET));
      const next = mixed ? this.numericStep(old!, valType, bop) : this.ed.binary(valType, bop,
        old !== undefined ? emitTempIdent(this.tb, old) : lv.read(),
        isBig ? this.ed.litBigInt(this.typeTable.internBigInt(), 1n) : this.ed.litNum(this.typeTable.internNumber(), 1));
      const write = lv.write(next, valType);
      if (isPrefix) return stmts.length === 0 ? write : this.ed.blockExpr(valType, stmts, write);
      stmts.push(this.ed.exprStmt(write));
      return this.ed.blockExpr(valType, stmts, emitTempIdent(this.tb, old!));
    });

    work.freeNode(updId);
    return out;
  }
}

export function runT4OpsChain(
  work: WorkSeg,
  typeTable: TypeTable,
  counter: SynthTempCounter = { next: 0 },
  langItem?: LangItemLookup,
): void {
  const pass = new OpsChainDesugarer(work, typeTable, counter, langItem);
  pass.run();
}
