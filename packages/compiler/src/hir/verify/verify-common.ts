// Diagnostic codes, the diagnostic contract and helpers for side tables and shapes, shared by the TIR verifier (verify.ts) and the HIR verifier (verify-hir.ts).

import {
  NO_NODE, NO_TYPE, asBindingId, asDefRef, asLocalTypeId, asNodeId, type ExpansionId, type LocalTypeId, type ModuleKey,
  type NodeId,
} from "../ids.ts";
import {
  readSliceAt, readSliceLen, readStructSlot,
} from "../tree/ops.ts";
import {
  BOP_ADD, BOP_INSTANCEOF, CAT_CLAUSE, CAT_EXPR, CAT_STMT, HK_IF, HK_TRY, HK_CATCH, FLAG_BIGINT_STR, HK_BINARY, HK_EXPR_STMT, HK_LOGICAL, HK_THROW, HK_UNARY, HK_YIELD,
  LOP_AND, LOP_NULLISH, UOP_IS_NULLISH, UOP_POS, type NodeSchema,
  HK_LIT_NULL, HK_LIT_BOOL, HK_LIT_BIGINT, HK_LIT_NUM, HK_LIT_STR, FLAG_PAT_REST, HK_ELEM, HK_PROP, NK_NONE, SH_BINARY, SH_BITS64, SH_CALL, SH_CALL_RECV, SH_HEAD_SLICE,
  SH_NODE_STR, SH_NONE, SH_SCALAR1, SH_SLICE, SH_STRUCT, SH_UNARY, TK_CLASS_DECL, TK_DO_WHILE, TK_FOR,
  TK_FOR_IN, TK_FOR_OF, TK_FUNC_DECL, TK_IDENT, TK_LABELED, TK_PAT_ARRAY, TK_PAT_ASSIGN, TK_PAT_ELEM, TK_PAT_OBJECT, TK_PAT_PROP,
  TK_PRIVATE_NAME, TK_SUPER_PROP, TK_VAR_STMT, TK_WHILE, schemaOf, type NodeKind,
} from "../schema.ts";
import {
  BIND_CLASS, BIND_CONST, BIND_FUNC, BIND_IMPORT, BIND_LET, BIND_PARAM, BIND_STRIDE, BIND_TEMP, DECL_IFACE, DECL_STRIDE, EXPORT_STRIDE, NO_OWNER_DECL,
  DECL_CLASS, DECL_FIELD, DECL_GLOBAL, EXP_STAR, IMPORT_STRIDE, IMP_CLASS, IMP_FUNC, defRefIndex, isImportDefRef, isLocalDefRef, type ReadableSeg,
} from "../tree/segment.ts";
import type { TypeContext } from "../types/template-match.ts";
import {
  TypeTable,
} from "../types/types.ts";

// ---- 1. Codes of macro and verifier diagnostics (exported here: hir must not import ../fe/*) ----

/** A typed macro called ctx.reportError */
export const TSS0011 = "TSS0011" as const;
/** Verifier: invalid tree structure, shape slot, stage, category of parent and child, lvalue, or target of break / continue */
export const TSS0013 = "TSS0013" as const;
/** Verifier: a macro tried to make a class (TK_CLASS_DECL / TK_CLASS_EXPR) or to change what the module exports (exportDeclHash) */
export const TSS0014 = "TSS0014" as const;
/** Verifier: DefRef out of range or not imported, BindingId dangling or out of scope, StrId out of range */
export const TSS0015 = "TSS0015" as const;
/** Verifier: a type outside the type model, or box(T), which TIR may not have */
export const TSS0016 = "TSS0016" as const;
/** Verifier: a node made by a macro (ExpansionId > 0) fails the subtype check (subtype.gen.ts) or the check of a call's signature */
export const TSS0017 = "TSS0017" as const;

/** Warning of a macro (ctx.reportWarning): severity "warning", does not stop the build; the CLI prints `warning TSS0018`. Syntax macros use the same code */
export const TSS0018 = "TSS0018" as const;
/** Warning: a structural branch of Lapis written as a subexpression (`cond && <X/>`, `c ? <A/> : <B/>`, `xs.map(x => <X/>)`; macro/dx-checks.ts of the Lapis compiler) */
export const TSS0019 = "TSS0019" as const;
/** Warning: a Lapis event handler reads `currentTarget` in a nested function or after `await` (macro/dx-checks.ts of the Lapis compiler) */
export const TSS0020 = "TSS0020" as const;
/** Codes ctx.reportWarning may use (TSS0018 by default) */
export type MacroWarningCode = typeof TSS0018 | typeof TSS0019 | typeof TSS0020;

export type TirVerifyDiagCode = typeof TSS0019 | typeof TSS0020 | typeof TSS0018 | typeof TSS0011 | typeof TSS0013 | typeof TSS0014 | typeof TSS0015 | typeof TSS0016 | typeof TSS0017;

export interface TirVerifyDiag {
  /** A TirVerifyDiagCode, or what a macro reports. */
  readonly code: string; readonly message: string; readonly moduleKey: ModuleKey;
  readonly nodeId: NodeId; readonly pos: number; readonly origin: NodeId;
  readonly expansionId: ExpansionId; readonly isInternalContractError: boolean;
  /** An error by default; "warning" (ctx.reportWarning) does not stop the build */
  readonly severity?: "warning";
}

export type SubtypeDivergenceKind =
  | "assign" | "var-init" | "pat-default" | "cond-branch" | "return" | "call-arg" | "call-arity" | "call-callee" | "call-return" | "operand";

export interface SubtypeDivergence {
  readonly moduleKey: ModuleKey; readonly nodeId: NodeId; readonly nodeKind: NodeKind;
  readonly checkKind: SubtypeDivergenceKind; readonly pos: number;
  readonly subTypeId: LocalTypeId; readonly supTypeId: LocalTypeId; readonly detail: string;
}

export interface VerifyTirOptions {
  readonly typeTable?: TypeTable; readonly typeCtx?: TypeContext<LocalTypeId>;
  readonly verifyFull?: boolean;
  /**
   * Size of the type table before macros ran: types up to this number were checked when the checker mapped them (once, at its entry), so by default
   * only later ones are checked. verifyFull checks them all, and still accepts their inferred literals as refinements.
   */
  readonly preMacroTypeCount?: number;
}

export interface VerifyTirResult {
  readonly ok: boolean; readonly diagnostics: readonly TirVerifyDiag[]; readonly divergences: readonly SubtypeDivergence[];
}

export interface HirVerifyDiag {
  readonly code: typeof TSS0013 | typeof TSS0015 | typeof TSS0016; readonly message: string;
  readonly moduleKey: ModuleKey; readonly nodeId: NodeId; readonly pos: number;
  readonly origin: NodeId; readonly isInternalContractError: true;
}

export interface VerifyHirOptions { readonly typeTable?: TypeTable; }
export interface VerifyHirResult { readonly ok: boolean; readonly diagnostics: readonly HirVerifyDiag[]; }

// ---- 2. Helpers for side tables, shapes, destructuring and lvalues ----

export interface JumpTarget {
  readonly labelStr: number;
  readonly allowsUnlabeledBreak: boolean;
  readonly allowsContinue: boolean;
}

export function isValidStr(seg: ReadableSeg, s: number): boolean {
  return Number.isInteger(s) && s >= 0 && s < seg.strings.count;
}

export function isValidBind(seg: ReadableSeg, b: number): boolean {
  return Number.isInteger(b) && b >= 1 && b <= seg.bindCount;
}

export function isValidDef(seg: ReadableSeg, ref: number): boolean {
  if (!Number.isInteger(ref) || ref <= 0) return false;
  const dRef = asDefRef(ref);
  const idx = defRefIndex(dRef);
  return isImportDefRef(dRef) ? (idx >= 0 && idx < seg.importCount) : (idx >= 0 && idx < seg.declCount);
}

/** ref is a class: a DECL_CLASS of this module or an IMP_CLASS (the target of HK_SUPER_CTOR, the class of HK_INSTANCEOF). */
export function isClassDef(seg: ReadableSeg, ref: number): boolean {
  if (!isValidDef(seg, ref)) return false;
  const dRef = asDefRef(ref);
  const idx = defRefIndex(dRef);
  return isImportDefRef(dRef) ? seg.getImport(idx).kind === IMP_CLASS : seg.getDecl(idx).kind === DECL_CLASS;
}

/** An HK_CLOSURE without captures may refer to an imported function (used as a value). */
export function isImportedFunc(seg: ReadableSeg, ref: number): boolean {
  if (!Number.isInteger(ref) || ref <= 0 || !isImportDefRef(asDefRef(ref))) return false;
  const idx = defRefIndex(asDefRef(ref));
  return idx >= 0 && idx < seg.importCount && seg.getImport(idx).kind === IMP_FUNC;
}

export function isValidLocalDef(seg: ReadableSeg, ref: number): boolean {
  if (!Number.isInteger(ref) || ref <= 0) return false;
  const dRef = asDefRef(ref);
  if (!isLocalDefRef(dRef)) return false;
  const idx = defRefIndex(dRef);
  return idx >= 0 && idx < seg.declCount;
}

export function isSimpleTirLValueKind(kind: NodeKind): boolean {
  return kind === TK_IDENT || kind === HK_PROP || kind === HK_ELEM || kind === TK_PRIVATE_NAME || kind === TK_SUPER_PROP;
}

export function isTirLoopKind(kind: NodeKind): boolean {
  return kind === TK_WHILE || kind === TK_DO_WHILE || kind === TK_FOR || kind === TK_FOR_OF || kind === TK_FOR_IN;
}

export function unwrapsToTirLoop(seg: ReadableSeg, startId: NodeId): boolean {
  let cur = startId;
  for (let guard = 0; cur !== NO_NODE && guard < 64; guard++) {
    const k = seg.kindOf(cur);
    if (k === NK_NONE) return false;
    if (isTirLoopKind(k)) return true;
    if (k !== TK_LABELED) return false;
    cur = asNodeId(seg.slotA(cur));
  }
  return false;
}

/** Stage-independent checks. Each caller keeps its own scope, blame and diagnostic policy. */
export function verifySharedNode(
  seg: ReadableSeg, id: NodeId, entry: NodeSchema, a: number, b: number, flags: number,
  recur: (child: NodeId, mask: number, desc: string) => void,
  report: (code: typeof TSS0013 | typeof TSS0015, id: NodeId, message: string) => void,
): void {
  switch (entry.kind) {
    case HK_IF: {
      recur(asNodeId(a), CAT_EXPR, "HK_IF.cond");
      recur(asNodeId(readStructSlot(seg, id, 0)), CAT_STMT, "HK_IF.then");
      const elseStmt = asNodeId(readStructSlot(seg, id, 1));
      if (elseStmt !== NO_NODE) recur(elseStmt, CAT_STMT, "HK_IF.else");
      break;
    }
    case HK_TRY: {
      const catchNode = asNodeId(readStructSlot(seg, id, 0));
      const finallyBlk = asNodeId(readStructSlot(seg, id, 1));
      if (catchNode === NO_NODE && finallyBlk === NO_NODE) report(TSS0013, id, "HK_TRY requires catch or finally");
      recur(asNodeId(a), CAT_STMT, "HK_TRY.try");
      if (catchNode !== NO_NODE) {
        if (seg.kindOf(catchNode) !== HK_CATCH) report(TSS0013, id, "HK_TRY catch slot must be HK_CATCH");
        recur(catchNode, CAT_CLAUSE, "HK_TRY.catch");
      }
      if (finallyBlk !== NO_NODE) recur(finallyBlk, CAT_STMT, "HK_TRY.finally");
      break;
    }
    case HK_LIT_BIGINT: case HK_LIT_STR:
      if ((entry.kind === HK_LIT_STR || (flags & FLAG_BIGINT_STR) !== 0) && !isValidStr(seg, a)) report(TSS0015, id, `${entry.name} invalid StrId ${a}`);
      break;
    case HK_LIT_BOOL:
      if (a !== 0 && a !== 1) report(TSS0013, id, `HK_LIT_BOOL slotA must be 0 or 1, got ${a}`);
      break;
    case HK_UNARY:
      if (b < UOP_POS || b > UOP_IS_NULLISH) report(TSS0013, id, `HK_UNARY invalid UOp ${b}`);
      recur(asNodeId(a), CAT_EXPR, "HK_UNARY.operand");
      break;
    case HK_BINARY: case HK_LOGICAL:
      if (entry.kind === HK_BINARY && (flags < BOP_ADD || flags > BOP_INSTANCEOF)) report(TSS0013, id, `HK_BINARY invalid BOp ${flags}`);
      if (entry.kind === HK_LOGICAL && (flags < LOP_AND || flags > LOP_NULLISH)) report(TSS0013, id, `HK_LOGICAL invalid LOp ${flags}`);
      recur(asNodeId(a), CAT_EXPR, `${entry.name}.left`);
      recur(asNodeId(b), CAT_EXPR, `${entry.name}.right`);
      break;
    case HK_EXPR_STMT: case HK_THROW: case HK_YIELD:
      if (a !== 0 || entry.kind !== HK_YIELD) recur(asNodeId(a), CAT_EXPR, `${entry.name}.expr`);
      break;
  }
}

export function checkShapeExtraBounds(seg: ReadableSeg, id: NodeId, kind: NodeKind): boolean {
  const entry = schemaOf(kind);
  const a = seg.slotA(id);
  const b = seg.slotB(id);
  const extraLen = seg.extra.length;
  switch (entry.shape) {
    case SH_NONE: return a === 0 && b === 0;
    case SH_BITS64: case SH_SCALAR1: case SH_UNARY: case SH_BINARY: case SH_NODE_STR: return true;
    case SH_SLICE:
      return b < 0 ? false : b === 0 ? a >= 0 : (a >= 0 && a + b <= extraLen);
    case SH_HEAD_SLICE: {
      if (b < 0 || b >= extraLen) return false;
      const len = seg.extra[b]!;
      return len >= 0 && b + 1 + len <= extraLen;
    }
    case SH_CALL: case SH_CALL_RECV: {
      const start = b + entry.headerWords;
      if (b < 0 || start > extraLen) return false;
      const argc = seg.extra[start - 2]!;
      const targc = seg.extra[start - 1]!;
      return argc >= 0 && targc >= 0 && start + argc + targc <= extraLen;
    }
    case SH_STRUCT:
      return b >= 0 && b + entry.structLen <= extraLen;
  }
}

export function collectPatternBindings(seg: ReadableSeg, patId: NodeId, out: { add(binding: number): void }, depth = 0): void {
  if (patId === NO_NODE || depth > 128) return;
  const idx = patId as number;
  if (idx <= 0 || idx >= seg.nodeCount) return;
  const k = seg.kindOf(patId);
  if (k === NK_NONE) return;
  if (k === TK_IDENT) {
    const b = seg.slotA(patId);
    if (isValidBind(seg, b)) out.add(b);
    return;
  }
  if (!checkShapeExtraBounds(seg, patId, k)) return;
  if (k === TK_PAT_ASSIGN || k === TK_PAT_ELEM) {
    collectPatternBindings(seg, asNodeId(seg.slotA(patId)), out, depth + 1);
  } else if (k === TK_PAT_PROP) {
    collectPatternBindings(seg, asNodeId(readStructSlot(seg, patId, 0)), out, depth + 1);
  } else if (k === TK_PAT_OBJECT || k === TK_PAT_ARRAY) {
    const len = readSliceLen(seg, patId);
    for (let i = 0; i < len; i++) collectPatternBindings(seg, readSliceAt(seg, patId, i), out, depth + 1);
  }
}

export function collectDirectScopeBindings(
  seg: ReadableSeg,
  stmtIds: ArrayLike<number>,
  defToBinds: ReadonlyMap<number, readonly number[]>,
  out: Set<number>,
): void {
  for (let i = 0; i < stmtIds.length; i++) {
    const raw = stmtIds[i]!;
    if (raw <= 0 || raw >= seg.nodeCount) continue;
    const sid = asNodeId(raw);
    const k = seg.kindOf(sid);
    if (k === TK_VAR_STMT) {
      collectPatternBindings(seg, asNodeId(seg.slotA(sid)), out);
    } else if (k === TK_FUNC_DECL || k === TK_CLASS_DECL) {
      const linked = defToBinds.get(seg.slotA(sid));
      // a function's parameters belong to its own scope, not to the one that declares it
      if (linked !== undefined) for (const b of linked) if ((seg.getBind(asBindingId(b)).kindAndFlags & 0xff) !== BIND_PARAM) out.add(b);
    }
  }
}

export function checkTargetTree(seg: ReadableSeg, id: NodeId, allowGeneralLValue: boolean, depth = 0): boolean {
  if (id === NO_NODE || depth > 128) return false;
  const idx = id as number;
  if (idx <= 0 || idx >= seg.nodeCount) return false;
  const k = seg.kindOf(id);
  if (k === NK_NONE) return false;
  if (allowGeneralLValue ? isSimpleTirLValueKind(k) : k === TK_IDENT) return true;
  if (!checkShapeExtraBounds(seg, id, k)) return false;

  if (k === TK_PAT_ASSIGN) return checkTargetTree(seg, asNodeId(seg.slotA(id)), allowGeneralLValue, depth + 1);
  if (k === TK_PAT_PROP) return checkTargetTree(seg, asNodeId(readStructSlot(seg, id, 0)), allowGeneralLValue, depth + 1);
  if (k === TK_PAT_ELEM) {
    const target = asNodeId(seg.slotA(id));
    if (target === NO_NODE) return (seg.flagsOf(id) & FLAG_PAT_REST) === 0;
    return checkTargetTree(seg, target, allowGeneralLValue, depth + 1);
  }
  if (k === TK_PAT_OBJECT) {
    const len = readSliceLen(seg, id);
    for (let i = 0; i < len; i++) {
      const item = readSliceAt(seg, id, i);
      if (seg.kindOf(item) !== TK_PAT_PROP || !checkTargetTree(seg, item, allowGeneralLValue, depth + 1)) return false;
    }
    return true;
  }
  if (k === TK_PAT_ARRAY) {
    const len = readSliceLen(seg, id);
    for (let i = 0; i < len; i++) {
      if (!checkTargetTree(seg, readSliceAt(seg, id, i), allowGeneralLValue, depth + 1)) return false;
    }
    return true;
  }
  return false;
}

export function verifyCommonSideTables(
  seg: ReadableSeg,
  checkTypeAt: (tid: LocalTypeId, desc: string) => void,
  onRefErr: (msg: string) => void,
  onStructErr: (msg: string) => void,
): { readonly defToBinds: Map<number, number[]>; readonly globalVisibleBinds: Set<number> } {
  for (let i = 0; i < seg.importCount; i++) {
    const base = i * IMPORT_STRIDE;
    const modStr = seg.importWords[base]!;
    const pathStr = seg.importWords[base + 1]!;
    const tid = asLocalTypeId(seg.importWords[base + 3]!);
    if (!isValidStr(seg, modStr) || !isValidStr(seg, pathStr)) onRefErr(`SEC_IMPORTS[${i}] contains out-of-bounds StrId`);
    if (tid !== NO_TYPE) checkTypeAt(tid, `SEC_IMPORTS[${i}]`);
  }

  for (let i = 0; i < seg.exportCount; i++) {
    const base = i * EXPORT_STRIDE;
    const nameStr = seg.exportWords[base]!;
    const targetDef = seg.exportWords[base + 1]!;
    const reModStr = seg.exportWords[base + 2]!;
    const flags = seg.exportWords[base + 3]!;
    if (!isValidStr(seg, nameStr) || !isValidStr(seg, reModStr)) onRefErr(`SEC_EXPORTS[${i}] contains out-of-bounds StrId`);
    if ((targetDef !== 0 || ((flags & EXP_STAR) === 0 && reModStr === 0)) && !isValidDef(seg, targetDef)) {
      onRefErr(`SEC_EXPORTS[${i}] references invalid DefRef ${targetDef}`);
    }
  }

  // declPath is part of the DefKey: unique in each namespace (DECL_IFACE is in the type namespace, all others in the value namespace)
  const seenValuePaths = new Set<number>();
  const seenTypePaths = new Set<number>();
  for (let i = 0; i < seg.declCount; i++) {
    const base = i * DECL_STRIDE;
    const pathStr = seg.declWords[base]!;
    const space = seg.declWords[base + 2] === DECL_IFACE ? seenTypePaths : seenValuePaths;
    if (space.has(pathStr)) onRefErr(`SEC_DECLS[${i}] repeats the declaration path of an earlier declaration in its namespace`);
    space.add(pathStr);
    const nameStr = seg.declWords[base + 1]!;
    const tid = asLocalTypeId(seg.declWords[base + 3]!);
    const body = seg.declWords[base + 5]!;
    const init = seg.declWords[base + 7]!;
    if (init !== 0 && (init < 1 || init >= seg.nodeCount)) onStructErr(`SEC_DECLS[${i}].parameterInit is out of bounds`);
    if (!isValidStr(seg, pathStr) || !isValidStr(seg, nameStr)) onRefErr(`SEC_DECLS[${i}] contains out-of-bounds StrId`);
    if (tid !== NO_TYPE) checkTypeAt(tid, `SEC_DECLS[${i}]`);
    if (body !== 0 && (body < 1 || body >= seg.nodeCount)) onStructErr(`SEC_DECLS[${i}].bodyNode #${body} is out of bounds`);
    if (body !== 0 && seg.declWords[base + 2] === DECL_FIELD) onStructErr(`SEC_DECLS[${i}] is a field with a body: an initializer belongs to the class member node`);
    const lit = seg.declWords[base + 8]!;
    if (lit !== 0) {
      const kind = seg.declWords[base + 2];
      const allowed = kind === DECL_FIELD ? [HK_LIT_NUM, HK_LIT_BOOL, HK_LIT_STR, HK_LIT_NULL]
        : kind === DECL_GLOBAL ? [HK_LIT_NUM, HK_LIT_BOOL, HK_LIT_STR, HK_LIT_BIGINT] : [];
      if (lit < 1 || lit >= seg.nodeCount || !allowed.some(k => k === seg.kindOf(asNodeId(lit)))) {
        onRefErr(`SEC_DECLS[${i}].literalInit is not a valid literal initializer`);
      }
    }
    const varKind = seg.declWords[base + 2];
    const varStart = seg.declWords[base + 9]!;
    if ((varKind === DECL_CLASS || varKind === DECL_IFACE) && varStart !== 0) {
      const count = varStart >= 0 && varStart + 1 < seg.extra.length ? seg.extra[varStart + 1]! : -1;
      if (count < 1 || varStart + 2 + count > seg.extra.length) onStructErr(`SEC_DECLS[${i}] variance words are out of bounds`);
      else for (let k = 0; k < count; k++) {
        const code = seg.extra[varStart + 2 + k]!;
        if (code < 0 || code > 3) onStructErr(`SEC_DECLS[${i}] variance code ${code} is not 0..3`);
      }
    }
    // ownerDecl: the class is a DECL_CLASS of this segment and declared before its members
    const owner = seg.declWords[base + 6]!;
    if (owner !== NO_OWNER_DECL && (owner < 0 || owner >= i || seg.declWords[owner * DECL_STRIDE + 2] !== DECL_CLASS)) {
      onRefErr(`SEC_DECLS[${i}].ownerDecl ${owner} is not an earlier DECL_CLASS`);
    }
  }

  const defToBinds = new Map<number, number[]>();
  const globalVisibleBinds = new Set<number>();
  const bWords = seg.bindWords;
  if (bWords.length < BIND_STRIDE && seg.bindCount > 0) onRefErr("SEC_BINDS missing sentinel row 0");

  for (let bIdx = 1; bIdx <= seg.bindCount; bIdx++) {
    const base = bIdx * BIND_STRIDE;
    const nameStr = bWords[base]!;
    const tid = asLocalTypeId(bWords[base + 1]!);
    const bindKind = bWords[base + 2]! & 0xff;
    const ownerOrDef = bWords[base + 3]!;

    if (!isValidStr(seg, nameStr)) onRefErr(`SEC_BINDS[${bIdx}] has out-of-bounds name StrId ${nameStr}`);
    if (bindKind < BIND_LET || bindKind > BIND_TEMP) onRefErr(`SEC_BINDS[${bIdx}] has invalid bind kind ${bindKind}`);
    if (tid !== NO_TYPE) checkTypeAt(tid, `SEC_BINDS[${bIdx}]`);

    if (ownerOrDef !== 0) {
      if (!isValidDef(seg, ownerOrDef)) {
        onRefErr(`SEC_BINDS[${bIdx}] references out-of-bounds DefRef ${ownerOrDef}`);
      } else if (bindKind === BIND_IMPORT && !isImportDefRef(asDefRef(ownerOrDef))) {
        onRefErr(`SEC_BINDS[${bIdx}] is BIND_IMPORT but ownerOrDef ${ownerOrDef} is not in SEC_IMPORTS`);
      } else {
        let list = defToBinds.get(ownerOrDef);
        if (list === undefined) { list = []; defToBinds.set(ownerOrDef, list); }
        list.push(bIdx);
      }
    }

    if (bindKind === BIND_IMPORT || bindKind === BIND_FUNC || bindKind === BIND_CLASS) {
      globalVisibleBinds.add(bIdx);
    } else if ((bindKind === BIND_LET || bindKind === BIND_CONST) && ownerOrDef !== 0 && isValidLocalDef(seg, ownerOrDef)) {
      globalVisibleBinds.add(bIdx);
    }
  }
  return { defToBinds, globalVisibleBinds };
}

