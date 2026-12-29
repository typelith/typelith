// verifyHirSeg: checks a segment that leaves the front end (STAGE_HIR, 55 node kinds).

import {
  NO_BIND, NO_NODE, NO_STR, NO_TYPE, asLocalTypeId, asNodeId, type LocalTypeId, type NodeId,
} from "../ids.ts";
import {
  readCallArgAt, readCallArgCount, readCallTypeArgAt, readCallTypeArgCount, readHeadSliceAt, readHeadSliceLen,
  readSliceAt, readSliceLen, readStructSlot,
} from "../tree/ops.ts";
import {
  ALLOW_HIR, CAT_CLAUSE, CAT_EXPR, CAT_OBJ_ENTRY, CAT_STMT, CONV_COERCE_DEFAULT, CONV_WIDEN, FLAG_JOIN_EVAL_PAIR,
  HK_ARRAY_LIT, HK_AWAIT, HK_BLOCK, HK_BLOCK_EXPR, HK_BOX_GET, HK_BOX_NEW, HK_BOX_SET,
  HK_BREAK, HK_CALL_CLOSURE, HK_CALL_DIRECT, HK_CALL_METHOD, HK_CALL_SUPER, HK_CAPTURE_GET, HK_CASE, HK_CATCH,
  HK_CLOSURE, HK_COND, HK_CONTINUE, HK_CONVERT, HK_ELEM, HK_ELEM_SET, HK_GLOBAL_GET, HK_GLOBAL_SET,
  HK_INSTANCEOF, HK_INTRINSIC, HK_LET, HK_LIT_UNDEF, HK_LOCAL_GET, HK_LOCAL_SET, HK_LOOP,
  HK_NEW_DIRECT, HK_OBJECT_LIT, HK_OBJ_PROP, HK_PROP, HK_PROP_SET, HK_RETURN, HK_SEQ, HK_STR_JOIN,
  HK_SUPER_CTOR, HK_SWITCH, HK_TUPLE_LIT,
  isValidNodeKind, schemaOf, unpackKind, type NodeCategory, type NodeKind,
} from "../schema.ts";
import {
  TreeSeg, type ReadableSeg, type WorkSeg,
} from "../tree/segment.ts";
import {
  TypeTable,
} from "../types/types.ts";
import {
  TSS0013, TSS0015, TSS0016, isValidStr, isValidBind, isValidDef, isClassDef, isImportedFunc, isValidLocalDef,
  verifySharedNode, checkShapeExtraBounds, verifyCommonSideTables, type HirVerifyDiag, type VerifyHirOptions, type VerifyHirResult,
  type JumpTarget,
} from "./verify-common.ts";

// ---- verifyHirSeg ----

export function verifyHirSeg(
  seg: TreeSeg | WorkSeg | ReadableSeg,
  opts: VerifyHirOptions = {},
): VerifyHirResult {
  const diagnostics: HirVerifyDiag[] = [];
  const emitHirIce = (code: typeof TSS0013 | typeof TSS0015 | typeof TSS0016, nodeId: NodeId, message: string): void => {
    diagnostics.push({
      code, message, moduleKey: seg.moduleKey, nodeId,
      pos: nodeId !== NO_NODE ? seg.posOf(nodeId) : 0,
      origin: nodeId !== NO_NODE ? seg.originOf(nodeId) : NO_NODE,
      isInternalContractError: true,
    });
  };

  if (seg.stage !== "hir") emitHirIce(TSS0013, NO_NODE, `verifyHirSeg requires stage "hir", got "${seg.stage}"`);
  let typeTable = opts.typeTable ?? new TypeTable();
  if (opts.typeTable === undefined) {
    try { if (seg.types.size > 0) typeTable = seg.types; }
    catch (err: unknown) { emitHirIce(TSS0016, NO_NODE, `Corrupt SEC_TYPES in HIR segment: ${err instanceof Error ? err.message : String(err)}`); }
  }

  const reportedBadTypes = new Set<LocalTypeId>();
  const validTypes = new Uint8Array(typeTable.size + 1);
  const checkHirTypeAt = (tid: LocalTypeId, atNode: NodeId, desc: string, index = -1): void => {
    if (validTypes[tid] === 1) return;
    const res = typeTable.checkTypeInModel(tid, { stage: "hir", isExplicitTypeSyntax: false });
    if (res.ok) validTypes[tid] = 1;
    if (!res.ok) { reportedBadTypes.add(tid); emitHirIce(TSS0016, atNode, `Invalid HIR type t${tid} in ${desc}${index < 0 ? "" : `[${index}]`} (${res.code}): ${res.reason}`); }
  };

  verifyCommonSideTables(seg, (tid, desc) => checkHirTypeAt(tid, NO_NODE, desc), (msg) => emitHirIce(TSS0015, NO_NODE, `HIR ${msg}`), (msg) => emitHirIce(TSS0013, NO_NODE, `HIR ${msg}`));
  const visitState = new Uint8Array(seg.nodeCount);
  const ownerSlot = new Int32Array(seg.nodeCount);

  const visitHirNode = (id: NodeId, expectedCatMask: NodeCategory | number, parentOwner: number, slotDesc: string, jumpStack: readonly JumpTarget[], slotIndex = -1): void => {
    const idx = id as number;
    if (idx <= 0 || idx >= seg.nodeCount) { emitHirIce(TSS0013, parentOwner > 0 ? asNodeId(parentOwner) : NO_NODE, `HIR node #${idx} (${slotDesc}${slotIndex < 0 ? "" : `[${slotIndex}]`}) out of bounds`); return; }
    if (visitState[idx] === 1) { emitHirIce(TSS0013, id, `Cycle detected in HIR tree at node #${idx}`); return; }
    if (ownerSlot[idx] !== 0) { emitHirIce(TSS0013, id, `HIR node #${idx} is illegally shared between owners ${ownerSlot[idx]} and ${parentOwner}`); return; }
    const rawKind = unpackKind(seg.nodes[idx << 2]!);
    if (!isValidNodeKind(rawKind)) { emitHirIce(TSS0013, parentOwner > 0 ? asNodeId(parentOwner) : NO_NODE, `Reachable HIR node #${idx} has invalid kind ${rawKind}`); return; }
    const kind: NodeKind = rawKind;
    const entry = schemaOf(kind);
    if ((entry.stageMask & ALLOW_HIR) === 0) { emitHirIce(TSS0013, id, `Unlowered TIR-only node ${entry.name} (#${idx}) survived into STAGE_HIR`); return; }
    if ((entry.category & expectedCatMask) === 0) emitHirIce(TSS0013, id, `HIR node #${idx} (${entry.name}) has illegal category in ${slotDesc}${slotIndex < 0 ? "" : `[${slotIndex}]`}`);
    if (!checkShapeExtraBounds(seg, id, kind)) { emitHirIce(TSS0013, id, `HIR node #${idx} (${entry.name}) has out-of-bounds extra slice/slots`); return; }

    ownerSlot[idx] = parentOwner;
    visitState[idx] = 1;
    const recur = (child: NodeId, mask: number, desc: string, index = -1): void => visitHirNode(child, mask, idx, desc, jumpStack, index);
    const recurCallTail = (desc: string): void => {
      const argc = readCallArgCount(seg, id);
      for (let i = 0; i < argc; i++) recur(readCallArgAt(seg, id, i), CAT_EXPR, desc + ".arg", i);
      const targc = readCallTypeArgCount(seg, id);
      for (let j = 0; j < targc; j++) checkHirTypeAt(readCallTypeArgAt(seg, id, j), id, desc + ".targ", j);
    };

    try {
      const nodeTid = seg.typeOf(id);
      if (entry.category === CAT_EXPR || nodeTid !== NO_TYPE) checkHirTypeAt(nodeTid, id, entry.name);
      const a = seg.slotA(id), b = seg.slotB(id), flags = seg.flagsOf(id);

      switch (kind) {
        case HK_LOCAL_GET: if (!isValidBind(seg, a)) emitHirIce(TSS0015, id, `HK_LOCAL_GET invalid BindingId ${a}`); break;
        case HK_LOCAL_SET: if (!isValidBind(seg, b)) emitHirIce(TSS0015, id, `HK_LOCAL_SET invalid BindingId ${b}`); recur(asNodeId(a), CAT_EXPR, "HK_LOCAL_SET.value"); break;
        case HK_GLOBAL_GET: if (!isValidDef(seg, a)) emitHirIce(TSS0015, id, `HK_GLOBAL_GET invalid DefRef ${a}`); break;
        case HK_INSTANCEOF: if (!isClassDef(seg, b)) emitHirIce(TSS0015, id, `HK_INSTANCEOF class ${b} is not a class DefRef`); recur(asNodeId(a), CAT_EXPR, "HK_INSTANCEOF.expr"); break;
        case HK_GLOBAL_SET: if (!isValidDef(seg, b)) emitHirIce(TSS0015, id, `HK_GLOBAL_SET invalid DefRef ${b}`); recur(asNodeId(a), CAT_EXPR, "HK_GLOBAL_SET.value"); break;
        case HK_CAPTURE_GET:
          if (a < 0) emitHirIce(TSS0013, id, `HK_CAPTURE_GET negative slot ${a}`);
          if (b !== NO_BIND && !isValidBind(seg, b)) emitHirIce(TSS0015, id, `HK_CAPTURE_GET invalid BindingId ${b}`);
          break;
        case HK_LET: if (!isValidBind(seg, b)) emitHirIce(TSS0015, id, `HK_LET invalid BindingId ${b}`); if (a !== 0) recur(asNodeId(a), CAT_EXPR, "HK_LET.init"); break;
        case HK_CONVERT: if (b < CONV_WIDEN || b > CONV_COERCE_DEFAULT) emitHirIce(TSS0013, id, `HK_CONVERT invalid ConvKind ${b}`); recur(asNodeId(a), CAT_EXPR, "HK_CONVERT.expr"); break;
        case HK_AWAIT: case HK_BOX_NEW: case HK_BOX_GET: recur(asNodeId(a), CAT_EXPR, `${entry.name}.expr`); break;
        case HK_RETURN: if (a !== 0) recur(asNodeId(a), CAT_EXPR, `${entry.name}.expr`); break;
        case HK_SEQ: case HK_ELEM: case HK_BOX_SET: recur(asNodeId(a), CAT_EXPR, `${entry.name}.a`); recur(asNodeId(b), CAT_EXPR, `${entry.name}.b`); break;
        case HK_PROP: case HK_OBJ_PROP: if (!isValidStr(seg, b)) emitHirIce(TSS0015, id, `${entry.name} invalid StrId ${b}`); recur(asNodeId(a), CAT_EXPR, `${entry.name}.child`); break;
        case HK_PROP_SET:
          if (!isValidStr(seg, a)) emitHirIce(TSS0015, id, `HK_PROP_SET invalid prop StrId ${a}`);
          recur(asNodeId(readStructSlot(seg, id, 0)), CAT_EXPR, "HK_PROP_SET.obj"); recur(asNodeId(readStructSlot(seg, id, 1)), CAT_EXPR, "HK_PROP_SET.val"); break;
        case HK_ELEM_SET:
          recur(asNodeId(a), CAT_EXPR, "HK_ELEM_SET.obj");
          recur(asNodeId(readStructSlot(seg, id, 0)), CAT_EXPR, "HK_ELEM_SET.index"); recur(asNodeId(readStructSlot(seg, id, 1)), CAT_EXPR, "HK_ELEM_SET.val"); break;
        case HK_COND:
          recur(asNodeId(a), CAT_EXPR, "HK_COND.test");
          recur(asNodeId(readStructSlot(seg, id, 0)), CAT_EXPR, "HK_COND.then"); recur(asNodeId(readStructSlot(seg, id, 1)), CAT_EXPR, "HK_COND.else"); break;
        case HK_STR_JOIN:
          if (flags !== 0 && (flags !== FLAG_JOIN_EVAL_PAIR || readSliceLen(seg, id) !== 2)) {
            emitHirIce(TSS0013, id, "HK_STR_JOIN invalid evaluation pair");
          }
          // fall through
        case HK_ARRAY_LIT: case HK_TUPLE_LIT:
          for (let i = 0, len = readSliceLen(seg, id); i < len; i++) recur(readSliceAt(seg, id, i), CAT_EXPR, entry.name, i);
          break;
        case HK_OBJECT_LIT:
          for (let i = 0, len = readSliceLen(seg, id); i < len; i++) recur(readSliceAt(seg, id, i), CAT_OBJ_ENTRY, "HK_OBJECT_LIT", i);
          break;
        case HK_BLOCK: {
          if (flags !== 0 && !isValidStr(seg, flags)) emitHirIce(TSS0015, id, `HK_BLOCK invalid label StrId ${flags}`);
          const nextJump = flags !== 0 ? [...jumpStack, { labelStr: flags, allowsUnlabeledBreak: false, allowsContinue: false }] : jumpStack;
          for (let i = 0, len = readSliceLen(seg, id); i < len; i++) visitHirNode(readSliceAt(seg, id, i), CAT_STMT, idx, "HK_BLOCK", nextJump, i);
          break;
        }
        case HK_BLOCK_EXPR:
          for (let i = 0, len = readHeadSliceLen(seg, id); i < len; i++) recur(readHeadSliceAt(seg, id, i), CAT_STMT, "HK_BLOCK_EXPR.stmt", i);
          recur(asNodeId(a), CAT_EXPR, "HK_BLOCK_EXPR.result");
          break;
        case HK_CLOSURE:
          if (!isValidLocalDef(seg, a) && !(isImportedFunc(seg, a) && readHeadSliceLen(seg, id) === 0)) emitHirIce(TSS0015, id, `HK_CLOSURE invalid local funcDef ${a}`);
          for (let i = 0, len = readHeadSliceLen(seg, id); i < len; i++) recur(readHeadSliceAt(seg, id, i), CAT_EXPR, "HK_CLOSURE.capture", i);
          // flags = the slot of the capture that is the closure itself, plus 1: that item is an HK_LIT_UNDEF placeholder
          if (flags !== 0 && (flags > readHeadSliceLen(seg, id) || seg.kindOf(readHeadSliceAt(seg, id, flags - 1)) !== HK_LIT_UNDEF)) {
            emitHirIce(TSS0013, id, `HK_CLOSURE self-capture slot ${flags - 1} is not an undefined placeholder`);
          }
          break;
        case HK_LOOP: {
          if (!isValidStr(seg, a)) emitHirIce(TSS0015, id, `HK_LOOP invalid label StrId ${a}`);
          const cond = asNodeId(readStructSlot(seg, id, 0)), update = asNodeId(readStructSlot(seg, id, 1)), body = asNodeId(readStructSlot(seg, id, 2));
          if (cond !== NO_NODE) recur(cond, CAT_EXPR, "HK_LOOP.cond");
          if (update !== NO_NODE) recur(update, CAT_EXPR | CAT_STMT, "HK_LOOP.update");
          visitHirNode(body, CAT_STMT, idx, "HK_LOOP.body", [...jumpStack, { labelStr: a, allowsUnlabeledBreak: true, allowsContinue: true }]);
          break;
        }
        case HK_SWITCH: {
          if (flags !== 0 && !isValidStr(seg, flags)) emitHirIce(TSS0015, id, `HK_SWITCH invalid label StrId ${flags}`);
          recur(asNodeId(a), CAT_EXPR, "HK_SWITCH.disc");
          const nextJump = [...jumpStack, { labelStr: flags, allowsUnlabeledBreak: true, allowsContinue: false }];
          for (let i = 0, len = readHeadSliceLen(seg, id); i < len; i++) {
            const caseNode = readHeadSliceAt(seg, id, i);
            if (seg.kindOf(caseNode) !== HK_CASE) emitHirIce(TSS0013, id, `HK_SWITCH clause [${i}] must be HK_CASE`);
            visitHirNode(caseNode, CAT_CLAUSE, idx, "HK_SWITCH.case", nextJump, i);
          }
          break;
        }
        case HK_CASE:
          if (a !== 0) recur(asNodeId(a), CAT_EXPR, "HK_CASE.test");
          for (let i = 0, len = readHeadSliceLen(seg, id); i < len; i++) recur(readHeadSliceAt(seg, id, i), CAT_STMT, "HK_CASE.stmt", i);
          break;
        case HK_CATCH: {
          if (a !== 0 && !isValidBind(seg, a)) emitHirIce(TSS0015, id, `HK_CATCH invalid paramBind ${a}`);
          const paramPat = asNodeId(readStructSlot(seg, id, 0));
          if (paramPat !== NO_NODE) emitHirIce(TSS0013, paramPat, "HIR HK_CATCH must not retain unlowered pattern slot");
          recur(asNodeId(readStructSlot(seg, id, 1)), CAT_STMT, "HK_CATCH.body");
          break;
        }
        case HK_BREAK:
          if (!isValidStr(seg, a)) emitHirIce(TSS0015, id, `HK_BREAK invalid label StrId ${a}`);
          else if (a === NO_STR && !jumpStack.some((t) => t.allowsUnlabeledBreak)) emitHirIce(TSS0013, id, "HIR unlabeled HK_BREAK not inside HK_LOOP/HK_SWITCH");
          else if (a !== NO_STR && !jumpStack.some((t) => t.labelStr === a)) emitHirIce(TSS0013, id, `HIR labeled HK_BREAK target StrId=${a} not found`);
          break;
        case HK_CONTINUE:
          if (!isValidStr(seg, a)) emitHirIce(TSS0015, id, `HK_CONTINUE invalid label StrId ${a}`);
          else if (a === NO_STR && !jumpStack.some((t) => t.allowsContinue)) emitHirIce(TSS0013, id, "HIR unlabeled HK_CONTINUE not inside HK_LOOP");
          else if (a !== NO_STR && !jumpStack.some((t) => t.labelStr === a && t.allowsContinue)) emitHirIce(TSS0013, id, `HIR labeled HK_CONTINUE target StrId=${a} not an enclosing HK_LOOP`);
          break;
        case HK_CALL_DIRECT: case HK_NEW_DIRECT:
          if (!isValidDef(seg, a)) emitHirIce(TSS0015, id, `${entry.name} invalid DefRef ${a}`);
          recurCallTail(entry.name); break;
        case HK_INTRINSIC:
          if (a < 0) emitHirIce(TSS0013, id, `HK_INTRINSIC negative intrinsicId ${a}`);
          recurCallTail("HK_INTRINSIC"); break;
        case HK_CALL_CLOSURE: recur(asNodeId(a), CAT_EXPR, "HK_CALL_CLOSURE.callee"); recurCallTail("HK_CALL_CLOSURE"); break;
        case HK_CALL_METHOD: case HK_CALL_SUPER: case HK_SUPER_CTOR: {
          const memberOrDef = seg.extra[b]!;
          // The target of HK_SUPER_CTOR has one encoding: the DefRef of the parent class (the back end finds the constructor in the class table)
          if (kind === HK_SUPER_CTOR && memberOrDef !== 0 && !isClassDef(seg, memberOrDef)) emitHirIce(TSS0015, id, `HK_SUPER_CTOR target ${memberOrDef} is not a class DefRef`);
          else if (memberOrDef < 0) emitHirIce(TSS0013, id, `${entry.name} negative memberOrDef ${memberOrDef}`);
          recur(asNodeId(a), CAT_EXPR, `${entry.name}.receiver`); recurCallTail(entry.name); break;
        }
        default: verifySharedNode(seg, id, entry, a, b, flags, recur, emitHirIce);
      }
    } finally {
      visitState[idx] = 2;
    }
  };

  for (let i = 0; i < seg.roots.length; i++) visitHirNode(asNodeId(seg.roots[i]!), CAT_STMT, -1, "roots", [], i);
  for (let dIdx = 0; dIdx < seg.declCount; dIdx++) {
    const init = seg.getDecl(dIdx).parameterInit;
    if (init !== NO_NODE) visitHirNode(init, CAT_STMT, -2 - dIdx, `SEC_DECLS[${dIdx}].parameterInit`, []);
    const body = seg.getDecl(dIdx).bodyNode;
    if (body !== NO_NODE) visitHirNode(body, CAT_STMT | CAT_EXPR, -2 - dIdx, `SEC_DECLS[${dIdx}].bodyNode`, []);
  }

  if (seg instanceof TreeSeg) {
    for (let i = 1; i < seg.nodeCount; i++) {
      const rawK = unpackKind(seg.nodes[i << 2]!);
      if (!isValidNodeKind(rawK)) {
        emitHirIce(TSS0013, asNodeId(i), `Compacted HIR TreeSeg contains hole or invalid kind ${rawK} at #${i}`);
      } else if ((schemaOf(rawK).stageMask & ALLOW_HIR) === 0) {
        emitHirIce(TSS0013, asNodeId(i), `Compacted HIR TreeSeg contains unlowered ${schemaOf(rawK).name} at #${i}`);
      }
    }
  }

  if (typeTable.hasUnfilledSlots()) emitHirIce(TSS0016, NO_NODE, "HIR TypeTable contains unfilled recursive placeholder slots");
  for (let t = 1; t <= typeTable.size; t++) {
    const tid = asLocalTypeId(t);
    if (reportedBadTypes.has(tid) || validTypes[tid] === 1) continue;
    const res = typeTable.checkTypeInModel(tid, { stage: "hir", isExplicitTypeSyntax: false });
    if (res.ok) validTypes[tid] = 1;
    if (!res.ok) {
      reportedBadTypes.add(tid);
      emitHirIce(TSS0016, NO_NODE, `HIR SEC_TYPES row t${tid} violates HIR type model (${res.code}): ${res.reason}`);
    }
  }

  return { ok: diagnostics.length === 0, diagnostics };
}
