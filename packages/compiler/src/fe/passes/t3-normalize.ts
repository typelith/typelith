// @typelith/compiler/fe t3-normalize pass (rewrites WorkSeg in place, eliminates 5 TIR surface node kinds, flattens string + chains and templates into HK_STR_JOIN, prunes dead branches of platform constants)
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import { NO_BIND, NO_DEF, NO_NODE, NO_STR, NO_TYPE, asBindingId, asDefRef, asExprId, asLocalTypeId, asNodeId, asStmtId, asStrId, makeDefKey, type DefKey, type ExprId, type LocalTypeId, type NodeId, type StrId } from "../../hir/ids.ts";
import { createHirEditor, mapChildrenInPlace, readBinaryLeft, readBinaryOp, readBinaryRight, readCondElse, readCondTest, readCondThen, readConvertExpr, readConvertKind, readGlobalGetDef, readIfCond, readIfElse, readIfThen, readLitBool, readLitStr, readLogicalOp, readPropNameId, readPropObject, readSliceAt, readSliceLen, readUnaryOp, readUnaryOperand, type HirEditor } from "../../hir/tree/ops.ts";
import {
  ASSERT_NON_NULL,
  ASSERT_SATISFIES,
  BOP_ADD,
  CONV_CHECK,
  FLAG_CONVERT_ASSERTED,
  CONV_COERCE, CONV_COERCE_DEFAULT, type ConvKind, FLAG_JOIN_EVAL_PAIR,
  CONV_WIDEN,
  HK_BINARY,
  HK_BLOCK,
  HK_BREAK,
  HK_CONTINUE,
  HK_COND,
  HK_CONVERT,
  HK_GLOBAL_GET,
  HK_IF,
  HK_LIT_BOOL,
  HK_LIT_STR,
  HK_LOGICAL,
  HK_LOOP,
  HK_OBJ_PROP,
  HK_PROP,
  HK_STR_JOIN,
  HK_SWITCH,
  HK_UNARY,
  LOP_AND,
  LOP_OR,
  NK_NONE,
  TK_DO_WHILE,
  TK_FOR,
  TK_FOR_IN,
  TK_FOR_OF,
  TK_IDENT,
  TK_LABELED,
  TK_NO_SUB_TEMPLATE,
  TK_OBJ_SHORTHAND,
  TK_TEMPLATE,
  TK_TYPE_ASSERT,
  TK_WHILE,
  UOP_NOT,
  type NodeKind,
  type TypeAssertKind,
} from "../../hir/schema.ts";
import {
  BIND_IMPORT, IMP_NAMESPACE, defRefIndex,
  isImportDefRef,
  isLocalDefRef,
  makeLocalDefRef,
  type WorkSeg,
} from "../../hir/tree/segment.ts";
import { classifyConvert, isSubtypeOf } from "../../hir/types/subtype-driver.ts";
import type { TypeContext } from "../../hir/types/template-match.ts";
import {
  LIT_STRING,
  TY_DELAYED,
  TY_ENUM,
  TY_INTERSECTION,
  TY_LIT,
  TY_NEVER,
  TY_STRING,
  TY_TEMPLATE,
  TY_TPARAM,
  TY_UNION,
  TypeTable,
} from "../../hir/types/types.ts";

// ---- 1. Public options and statistics of t3-normalize ----

export interface T3NormalizeOptions {
  /** Optional pre-decoded TypeTable of the segment (default: decoded from work.typeWords; a TY_STRING added on demand is written back to work.typeWords) */
  readonly types?: TypeTable | undefined;
  /** Optional custom subtype context (e.g. the frozen class tree or interface expansion hooks; default: the segment's TypeTable) */
  readonly typeCtx?: TypeContext<LocalTypeId> | undefined;
  /**
   * Table of platform boolean constants known at compile time:
   * matched exactly by the cross-module stable declaration key `DefKey` (e.g. `"std:src/lith/platform.ts#isLinux"` or `"lith:platform#isDarwin"`), no name guessing.
   */
  readonly platformConsts?: ReadonlyMap<DefKey | string, boolean> | undefined;
}

/** The 5 TIR-only node kinds that `t3-normalize` eliminates completely */
export const T3_ELIMINATED_TIR_KINDS: readonly NodeKind[] = [
  TK_NO_SUB_TEMPLATE,
  TK_TEMPLATE,
  TK_OBJ_SHORTHAND,
  TK_LABELED,
  TK_TYPE_ASSERT,
] as const;

// ---- 2. Internal helpers and context management ----

type JoinSegment =
  | {
      readonly kind: "lit";
      readonly text: string;
      readonly originNode: NodeId;
      readonly reuseNode: NodeId;
    }
  | {
      readonly kind: "expr";
      readonly exprId: ExprId;
    };

function withNodeContext<T>(work: WorkSeg, sourceNode: NodeId, fn: () => T): T {
  const exp = work.expansionOf(sourceNode);
  return work.withOrigin(sourceNode, () => work.withExpansion(exp, fn));
}

function findExistingStringTypeId(typeCtx: TypeContext<LocalTypeId>, maxScan: number): LocalTypeId {
  for (let i = 1; i <= maxScan; i++) {
    const id = asLocalTypeId(i);
    const entry = typeCtx.getType(id);
    if (entry?.tag === TY_STRING) {
      return id;
    }
  }
  return NO_TYPE;
}

function isLoopKindWithSlotALabel(kind: ReturnType<WorkSeg["kindOf"]>): boolean {
  return (
    kind === TK_WHILE ||
    kind === TK_DO_WHILE ||
    kind === TK_FOR ||
    kind === TK_FOR_OF ||
    kind === TK_FOR_IN ||
    kind === HK_LOOP
  );
}

// ---- 3. Main entry of t3-normalize ----

export function runT3Normalize(work: WorkSeg, opts?: T3NormalizeOptions): void {

  const typeTable = opts?.types ?? work.types; // live table of the segment
  work.types = typeTable;
  const typeCtx: TypeContext<LocalTypeId> = opts?.typeCtx ?? typeTable;
  let cachedStringTypeId = findExistingStringTypeId(typeTable, typeTable.size);
  const editor: HirEditor = createHirEditor(work);
  const memo = new Map<NodeId, NodeId>();

  const getOrInternStringTypeId = (): LocalTypeId => {
    if (cachedStringTypeId !== NO_TYPE) {
      return cachedStringTypeId;
    }
    cachedStringTypeId = typeTable.internString();
    return cachedStringTypeId;
  };

  const isStaticStringType = (typeId: LocalTypeId, seen?: Set<LocalTypeId>): boolean => {
    if (typeId === NO_TYPE) return false;
    if (cachedStringTypeId !== NO_TYPE && typeId === cachedStringTypeId) return true;

    let cur = typeId;
    let hops = 0;
    while (hops++ < 32) {
      const entry = typeCtx.getType(cur);
      if (entry === undefined) return false;
      if (entry.tag === TY_DELAYED && entry.resolved !== NO_TYPE) {
        cur = entry.resolved;
        continue;
      }
      if (entry.tag === TY_NEVER) return false;
      if (entry.tag === TY_STRING || entry.tag === TY_TEMPLATE) return true;
      if (entry.tag === TY_LIT) return entry.lit.kind === LIT_STRING;

      if (cachedStringTypeId !== NO_TYPE) {
        return isSubtypeOf(typeCtx, cur, cachedStringTypeId);
      }

      const active = seen ?? new Set<LocalTypeId>();
      if (active.has(cur)) return false;
      active.add(cur);

      if (entry.tag === TY_UNION) {
        return entry.members.length > 0 && entry.members.every((m) => isStaticStringType(m, active));
      }
      if (entry.tag === TY_INTERSECTION) {
        return entry.members.some((m) => isStaticStringType(m, active));
      }
      if (entry.tag === TY_TPARAM) {
        return entry.constraint !== NO_TYPE && isStaticStringType(entry.constraint, active);
      }
      if (entry.tag === TY_ENUM) {
        return entry.members.length > 0 && entry.members.every((m) => m.kind === LIT_STRING);
      }
      return false;
    }
    return false;
  };

  const isStringBinaryAdd = (id: NodeId): boolean => {
    if (!work.is(id, HK_BINARY)) return false;
    if (readBinaryOp(work, id) !== BOP_ADD) return false;
    return isStaticStringType(work.typeOf(id));
  };

  const evalCompileTimeBool = (exprId: ExprId): boolean | undefined => {
    if (work.is(exprId, HK_LIT_BOOL)) {
      return readLitBool(work, exprId);
    }
    if (work.is(exprId, HK_CONVERT)) {
      if (readConvertKind(work, exprId) === CONV_WIDEN) {
        return evalCompileTimeBool(readConvertExpr(work, exprId));
      }
      return undefined;
    }
    if (work.is(exprId, HK_UNARY)) {
      if (readUnaryOp(work, exprId) === UOP_NOT) {
        const inner = evalCompileTimeBool(readUnaryOperand(work, exprId));
        return inner === undefined ? undefined : !inner;
      }
      return undefined;
    }
    if (work.is(exprId, HK_LOGICAL)) {
      const op = readLogicalOp(work, exprId);
      const leftVal = evalCompileTimeBool(readBinaryLeft(work, exprId));
      if (op === LOP_AND) {
        if (leftVal === false) return false;
        if (leftVal === true) return evalCompileTimeBool(readBinaryRight(work, exprId));
      } else if (op === LOP_OR) {
        if (leftVal === true) return true;
        if (leftVal === false) return evalCompileTimeBool(readBinaryRight(work, exprId));
      }
      return undefined;
    }
    if (work.is(exprId, TK_IDENT)) {
      const bindId = asBindingId(work.slotA(exprId));
      const platMap = opts?.platformConsts;
      if (platMap !== undefined && bindId !== NO_BIND && (bindId as number) <= work.bindCount) {
        const bind = work.getBind(bindId);
        if (bind.ownerOrDef > 0) {
          const ref = asDefRef(bind.ownerOrDef);
          const validRef = isImportDefRef(ref)
            ? defRefIndex(ref) < work.importCount
            : isLocalDefRef(ref) && defRefIndex(ref) < work.declCount;
          if (validRef) {
            const defKey = work.resolveDefKey(ref);
            const hit = platMap.get(defKey);
            if (hit !== undefined) return hit;
          }
        }
      }
      return undefined;
    }
    if (work.is(exprId, HK_GLOBAL_GET)) {
      const platMap = opts?.platformConsts;
      if (platMap !== undefined) {
        const ref = readGlobalGetDef(work, exprId);
        if (ref !== NO_DEF) {
          const validRef = isImportDefRef(ref)
            ? defRefIndex(ref) < work.importCount
            : isLocalDefRef(ref) && defRefIndex(ref) < work.declCount;
          if (validRef) {
            const hit = platMap.get(work.resolveDefKey(ref));
            if (hit !== undefined) return hit;
          }
        }
      }
      return undefined;
    }
    if (work.is(exprId, HK_PROP) && opts?.platformConsts !== undefined) {
      const obj = readPropObject(work, exprId);
      if (!work.is(obj, TK_IDENT)) return undefined;
      const id = asBindingId(work.slotA(obj));
      if (id === NO_BIND || id > work.bindCount) return undefined;
      const bind = work.getBind(id);
      const ref = asDefRef(bind.ownerOrDef);
      if ((bind.kindAndFlags & 0xff) !== BIND_IMPORT || !isImportDefRef(ref) || defRefIndex(ref) >= work.importCount) return undefined;
      const imp = work.getImport(defRefIndex(ref));
      if (imp.kind === IMP_NAMESPACE) return opts.platformConsts.get(makeDefKey(imp.moduleKey, work.strings.get(readPropNameId(work, exprId))));
    }
    return undefined;
  };

  const convertJoinLeaf = (leaf: ExprId, conversion: ConvKind): ExprId => {
    if (isStaticStringType(work.typeOf(leaf))) return leaf;
    return withNodeContext(work, leaf, () => editor.convert(getOrInternStringTypeId(), conversion, leaf));
  };

  const appendNormalizedJoinLeaf = (leaf: ExprId, conversion: ConvKind, out: JoinSegment[]): void => {
    if (work.is(leaf, HK_LIT_STR)) {
      const text = readLitStr(work, leaf);
      if (text.length === 0) {
        return;
      }
      const prev = out[out.length - 1];
      if (prev !== undefined && prev.kind === "lit") {
        out[out.length - 1] = {
          kind: "lit",
          text: prev.text + text,
          originNode: prev.originNode,
          reuseNode: NO_NODE,
        };
        return;
      }
      out.push({
        kind: "lit",
        text,
        originNode: leaf,
        reuseNode: leaf,
      });
      return;
    }

    out.push({ kind: "expr", exprId: convertJoinLeaf(leaf, conversion) });
  };

  const collectJoinParts = (partNode: ExprId, conversion: ConvKind, out: JoinSegment[]): void => {
    const cached = memo.get(partNode);
    const target = cached !== undefined ? asExprId(cached) : partNode;

    if (work.is(target, TK_TEMPLATE)) {
      const len = readSliceLen(work, target);
      const children: ExprId[] = [];
      for (let i = 0; i < len; i++) {
        children.push(asExprId(readSliceAt(work, target, i)));
      }
      for (let i = 0; i < children.length; i++) {
        collectJoinParts(children[i]!, CONV_COERCE, out);
      }
      return;
    }

    if (isStringBinaryAdd(target)) {
      const binaryNode = work.at(target, HK_BINARY);
      const left = readBinaryLeft(work, binaryNode);
      const right = readBinaryRight(work, binaryNode);
      if (!needsJoinPair(left, right)) {
        collectJoinParts(left, CONV_COERCE_DEFAULT, out);
        collectJoinParts(right, CONV_COERCE_DEFAULT, out);
        return;
      }
    }

    const norm = asExprId(normalizeNode(target));
    if (work.is(norm, HK_STR_JOIN) && work.flagsOf(norm) === 0) {
      const len = readSliceLen(work, norm);
      const joinChildren: ExprId[] = [];
      for (let i = 0; i < len; i++) {
        joinChildren.push(asExprId(readSliceAt(work, norm, i)));
      }
      for (let i = 0; i < joinChildren.length; i++) {
        appendNormalizedJoinLeaf(joinChildren[i]!, conversion, out);
      }
      return;
    }

    appendNormalizedJoinLeaf(norm, conversion, out);
  };

  // Binary + evaluates its right operand before any left-operand coercion.
  const needsJoinPair = (left: ExprId, right: ExprId): boolean =>
    !isStaticStringType(work.typeOf(left)) && !work.is(right, HK_LIT_STR) && !work.is(right, TK_NO_SUB_TEMPLATE);

  const flattenStringConcat = (rootId: NodeId): ExprId => {
    if (work.is(rootId, HK_BINARY)) {
      const left = readBinaryLeft(work, rootId), right = readBinaryRight(work, rootId);
      if (needsJoinPair(left, right)) {
        const parts = [left, right].map((part) => convertJoinLeaf(asExprId(normalizeNode(part)), CONV_COERCE_DEFAULT));
        work.rewriteNode(rootId, HK_STR_JOIN, FLAG_JOIN_EVAL_PAIR, work.typeOf(rootId), 0, 0);
        work.replaceSliceNodes(rootId, parts);
        return asExprId(rootId);
      }
    }
    const segments: JoinSegment[] = [];
    collectJoinParts(asExprId(rootId), CONV_COERCE, segments);

    const rootType = work.typeOf(rootId);
    const resultType = rootType !== NO_TYPE ? rootType : getOrInternStringTypeId();

    if (segments.length === 0) {
      work.rewriteNode(rootId, HK_LIT_STR, 0, resultType, NO_STR, 0);
      return asExprId(rootId);
    }

    if (segments.length === 1) {
      const single = segments[0]!;
      if (single.kind === "lit") {
        const strId = work.internStr(single.text);
        work.rewriteNode(rootId, HK_LIT_STR, 0, resultType, strId, 0);
        return asExprId(rootId);
      }
      return single.exprId;
    }

    const strTy = getOrInternStringTypeId();
    const partIds: ExprId[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i]!;
      if (seg.kind === "expr") {
        partIds.push(seg.exprId);
      } else if (seg.reuseNode !== NO_NODE) {
        partIds.push(asExprId(seg.reuseNode));
      } else {
        const mergedLit = withNodeContext(work, seg.originNode, () => editor.litStr(strTy, seg.text));
        partIds.push(mergedLit);
      }
    }

    work.rewriteNode(rootId, HK_STR_JOIN, 0, resultType, 0, 0);
    work.replaceSliceNodes(rootId, partIds);
    return asExprId(rootId);
  };

  /** The labels around the node, each with the one its statement keeps. */
  const jumpLabels = new Map<StrId, StrId>(); // detour-ok: the label scope of this walk
  const normalizeNode = (id: NodeId): NodeId => {
    if (id === NO_NODE) return NO_NODE;
    const hit = memo.get(id);
    if (hit !== undefined) return hit;

    const kind = work.kindOf(id);
    if (kind === NK_NONE) return id;

    let result: NodeId = id;

    switch (kind) {
      // 1. TK_NO_SUB_TEMPLATE -> rewritten in place to HK_LIT_STR(cookedStr)
      case TK_NO_SUB_TEMPLATE: {
        const cookedStr = work.slotA(id);
        work.rewriteNode(id, HK_LIT_STR, 0, work.typeOf(id), cookedStr, 0);
        result = id;
        break;
      }

      // 2a. TK_TEMPLATE -> flattened recursively, non-string substitutions wrapped in CONV_COERCE, adjacent constants merged into HK_STR_JOIN / HK_LIT_STR / a single expression
      case TK_TEMPLATE: {
        result = flattenStringConcat(id);
        break;
      }

      // 2b. String concatenation HK_BINARY(BOP_ADD) of static type string -> flattened like templates
      case HK_BINARY: {
        if (isStringBinaryAdd(id)) {
          result = flattenStringConcat(id);
        } else {
          mapChildrenInPlace(work, id, normalizeNode);
          result = id;
        }
        break;
      }

      // 3. TK_OBJ_SHORTHAND -> rewritten in place to HK_OBJ_PROP(keyStr, TK_IDENT)
      case TK_OBJ_SHORTHAND: {
        const rawIdent = asNodeId(work.slotA(id));
        const keyStr = work.slotB(id);
        const normVal = rawIdent !== NO_NODE ? normalizeNode(rawIdent) : NO_NODE;
        work.rewriteNode(id, HK_OBJ_PROP, 0, work.typeOf(id), normVal, keyStr);
        result = id;
        break;
      }

      // 4. TK_LABELED -> for loops / HK_BLOCK / HK_SWITCH the label goes into their label slot and the wrapper is removed; other single statements are wrapped in a one-element HK_BLOCK with labelStrId
      case TK_LABELED: {
        const rawInner = asStmtId(work.slotA(id));
        const labelStr = asStrId(work.slotB(id));
        // `a: b: while (…)`: a loop has one label slot, so every label of it is the innermost one
        let loop = rawInner, own = labelStr;
        for (; work.kindOf(loop) === TK_LABELED; loop = asStmtId(work.slotA(loop))) own = asStrId(work.slotB(loop));
        const alias = own !== labelStr && isLoopKindWithSlotALabel(work.kindOf(loop));
        const shadowed = jumpLabels.get(labelStr);
        jumpLabels.set(labelStr, alias ? own : labelStr);
        const innerStmt = asStmtId(normalizeNode(rawInner));
        if (shadowed === undefined) jumpLabels.delete(labelStr);
        else jumpLabels.set(labelStr, shadowed);
        const innerKind = work.kindOf(innerStmt);

        if (alias) {
          result = innerStmt;
        } else if (innerKind !== NK_NONE && isLoopKindWithSlotALabel(innerKind) && asStrId(work.slotA(innerStmt)) === NO_STR) {
          work.setSlotA(innerStmt, labelStr);
          result = innerStmt;
        } else if (
          (innerKind === HK_BLOCK || innerKind === HK_SWITCH) &&
          asStrId(work.flagsOf(innerStmt)) === NO_STR
        ) {
          work.setFlags(innerStmt, labelStr as number);
          result = innerStmt;
        } else {
          const off = work.allocExtra(1) as number;
          work.writeExtraAt(off, innerStmt);
          work.rewriteNode(id, HK_BLOCK, labelStr as number, NO_TYPE, off, 1);
          result = id;
        }
        break;
      }

      case HK_BREAK:
      case HK_CONTINUE:
        work.setSlotA(id, jumpLabels.get(asStrId(work.slotA(id))) ?? work.slotA(id));
        break;

      // 5. TK_TYPE_ASSERT -> satisfies is removed; as / <T> / ! are classified by classifyConvert into noop removal / CONV_WIDEN / CONV_CHECK
      case TK_TYPE_ASSERT: {
        const rawExpr = asExprId(work.slotA(id));
        const assertKind = work.slotB(id) as TypeAssertKind;
        const targetType = work.typeOf(id);
        const innerExpr = asExprId(normalizeNode(rawExpr));
        const innerType = work.typeOf(innerExpr);

        if (assertKind === ASSERT_SATISFIES) {
          if (innerType === NO_TYPE && targetType !== NO_TYPE) {
            work.setType(innerExpr, targetType);
          }
          result = innerExpr;
        } else {
          let convClass =
            innerType === NO_TYPE || targetType === NO_TYPE
              ? (innerType === targetType ? "noop" : "check")
              : classifyConvert(typeCtx, innerType, targetType);

          // Flow typing may already say Row for `const p: Row | undefined = rows[i]`.
          // An explicit assertion still guards the declared union, even when the read
          // itself needs no narrowing (an unchecked element can be undefined).
          if (convClass === "noop" && targetType !== NO_TYPE && work.is(innerExpr, TK_IDENT)) {
            const bind = asBindingId(work.slotA(innerExpr));
            if (bind !== NO_BIND) {
              const declared = work.getBind(bind).typeId;
              if (declared !== NO_TYPE && declared !== innerType && classifyConvert(typeCtx, declared, targetType) === "check") {
                convClass = "check";
              }
            }
          }

          if (convClass === "noop") {
            if (targetType !== NO_TYPE && innerType !== targetType) {
              work.setType(innerExpr, targetType);
            }
            result = innerExpr;
          } else if (convClass === "widen") {
            work.rewriteNode(id, HK_CONVERT, 0, targetType, innerExpr, CONV_WIDEN);
            result = id;
          } else {
            work.rewriteNode(id, HK_CONVERT, assertKind === ASSERT_NON_NULL ? 0 : FLAG_CONVERT_ASSERTED, targetType, innerExpr, CONV_CHECK);
            result = id;
          }
        }
        break;
      }

      // 6a. Prune the dead branch of HK_IF with a compile-time boolean constant
      case HK_IF: {
        const ifNode = work.at(id, HK_IF);
        const rawCond = readIfCond(work, ifNode);
        const rawThen = readIfThen(work, ifNode);
        const rawElse = readIfElse(work, ifNode);

        const normCond = asExprId(normalizeNode(rawCond));
        const knownBool = evalCompileTimeBool(normCond);

        if (knownBool === true) {
          result = normalizeNode(rawThen);
        } else if (knownBool === false) {
          if (rawElse !== NO_NODE) {
            result = normalizeNode(rawElse);
          } else {
            // if (false) without else folds into an empty block HK_BLOCK([])
            work.rewriteNode(id, HK_BLOCK, 0, NO_TYPE, 0, 0);
            result = id;
          }
        } else {
          const normThen = asStmtId(normalizeNode(rawThen));
          const normElse = rawElse !== NO_NODE ? asStmtId(normalizeNode(rawElse)) : asStmtId(NO_NODE);
          work.setSlotA(id, normCond);
          const extraOff = work.slotB(id);
          work.writeExtraAt(extraOff, normThen);
          work.writeExtraAt(extraOff + 1, normElse);
          result = id;
        }
        break;
      }

      // 6b. Prune the dead branch of HK_COND with a compile-time boolean constant
      case HK_COND: {
        const condNode = work.at(id, HK_COND);
        const rawTest = readCondTest(work, condNode);
        const rawThen = readCondThen(work, condNode);
        const rawElse = readCondElse(work, condNode);
        const outerType = work.typeOf(id);

        const normTest = asExprId(normalizeNode(rawTest));
        const knownBool = evalCompileTimeBool(normTest);

        if (knownBool !== undefined) {
          const chosen = asExprId(normalizeNode(knownBool ? rawThen : rawElse));
          if (work.typeOf(chosen) === NO_TYPE && outerType !== NO_TYPE) {
            work.setType(chosen, outerType);
          }
          result = chosen;
        } else {
          const normThen = asExprId(normalizeNode(rawThen));
          const normElse = asExprId(normalizeNode(rawElse));
          work.setSlotA(id, normTest);
          const extraOff = work.slotB(id);
          work.writeExtraAt(extraOff, normThen);
          work.writeExtraAt(extraOff + 1, normElse);
          result = id;
        }
        break;
      }

      // All other node kinds: normalize all children recursively in place.
      default: {
        mapChildrenInPlace(work, id, normalizeNode);
        result = id;
        break;
      }
    }

    memo.set(id, result);
    return result;
  };

  // Normalize all top-level statement roots.
  const rCount = work.rootCount();
  if (rCount > 0) {
    const nextRoots: NodeId[] = [];
    for (let i = 0; i < rCount; i++) {
      const r = work.rootAt(i);
      nextRoots.push(r !== NO_NODE ? normalizeNode(r) : NO_NODE);
    }
    work.setRoots(nextRoots);
  }

  // Normalize all declaration body roots (functions, methods, accessors, ...).
  const dCount = work.declCount;
  for (let j = 0; j < dCount; j++) {
    const body = work.getDecl(j).bodyNode;
    if (body !== NO_NODE) {
      const nextBody = normalizeNode(body);
      if (nextBody !== body) {
        work.setDeclBody(makeLocalDefRef(j), nextBody);
      }
    }
  }

}
