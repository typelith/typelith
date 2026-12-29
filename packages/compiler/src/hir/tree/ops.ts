// Typed readers without allocation, traversal of the 11 physical shapes, and the builders of each stage (TirNodeBuilder / HirEditor).

import {
  NO_BIND,
  NO_EXPANSION,
  NO_NODE,
  NO_STR,
  NO_TYPE,
  asBindingId,
  asDefRef,
  asExprId,
  asLocalTypeId,
  asNodeId,
  asStmtId,
  asStrId,
  type BindingId,
  type DefRef,
  type ExprId,
  type LocalTypeId,
  type NodeId,
  type PatId,
  type StmtId,
  type StrId,
} from "../ids.ts";
import {
  FLAG_BIGINT_STR,
  FLAG_CALL_THIS,
  FLAG_FOR_AWAIT,
  FLAG_PAT_REST,
  FLAG_UPD_PREFIX,
  FLAG_YIELD_DELEGATE,
  HK_ARRAY_LIT,
  HK_AWAIT,
  HK_BINARY,
  HK_BLOCK,
  HK_BLOCK_EXPR,
  HK_BOX_GET,
  HK_BOX_NEW,
  HK_BOX_SET,
  HK_BREAK,
  HK_INSTANCEOF,
  HK_CALL_CLOSURE,
  HK_CALL_DIRECT,
  HK_CALL_METHOD,
  HK_CALL_SUPER,
  HK_CAPTURE_GET,
  HK_CASE,
  HK_CATCH,
  HK_CLOSURE,
  HK_COND,
  HK_CONTINUE,
  HK_CONVERT,
  HK_ELEM,
  HK_ELEM_SET,
  HK_EXPR_STMT,
  HK_GLOBAL_GET,
  HK_GLOBAL_SET,
  HK_IF,
  HK_INTRINSIC,
  HK_LET,
  HK_LIT_BIGINT,
  HK_LIT_BOOL,
  HK_LIT_NULL,
  HK_LIT_NUM,
  HK_LIT_STR,
  HK_LIT_UNDEF,
  HK_LOCAL_GET,
  HK_LOCAL_SET,
  HK_LOGICAL,
  HK_LOOP,
  HK_NEW_DIRECT,
  HK_OBJECT_LIT,
  HK_OBJ_ACCESSOR,
  HK_OBJ_PROP,
  HK_PROP,
  HK_PROP_SET,
  HK_RETURN,
  HK_SEQ,
  HK_STR_JOIN,
  HK_SUPER_CTOR,
  HK_SWITCH,
  HK_THIS,
  HK_THROW,
  HK_TRY,
  HK_TUPLE_LIT,
  HK_UNARY,
  HK_YIELD,
  NK_NONE,
  SH_BINARY,
  SH_CALL, SH_CALL_RECV,
  SH_SLICE,
  SH_STRUCT,
  TK_ARROW_FN,
  TK_ASSIGN,
  TK_ASSIGN_LOGICAL,
  TK_CALL,
  TK_DELETE,
  TK_DO_WHILE,
  TK_DYNAMIC_IMPORT,
  TK_FN_EXPR,
  TK_FOR,
  TK_FOR_IN,
  TK_FOR_OF,
  TK_FUNC_DECL,
  TK_IDENT,
  TK_LABELED,
  TK_NEW,
  TK_NO_SUB_TEMPLATE,
  TK_OBJ_METHOD,
  TK_OBJ_SHORTHAND,
  TK_OBJ_SPREAD,
  TK_OPT_CALL,
  TK_OPT_CHAIN,
  TK_OPT_ELEM,
  TK_OPT_PROP,
  TK_PAT_ARRAY,
  TK_PAT_ASSIGN,
  TK_PAT_ELEM,
  TK_PAT_OBJECT,
  TK_PAT_PROP,
  TK_PRIVATE_NAME,
  TK_REGEX,
  TK_SPREAD,
  TK_SUPER_PROP,
  TK_TAGGED_TEMPLATE,
  TK_TEMPLATE,
  TK_TYPE_ASSERT,
  TK_UPDATE,
  TK_VAR_STMT,
  TK_WHILE,
  VAR_LET,
  schemaOf,
  type AssignOp,
  type BOp,
  type ConvKind,
  type LOp,
  type NodeKind,
  type NodeOf,
  type TypeAssertKind,
  type UOp,
  type UpdateOp,
  type VarDeclKind,
} from "../schema.ts";
import { defRefIndex, isImportDefRef, isLocalDefRef, type ReadableSeg, type WorkSeg } from "./segment.ts";

export function withNodeOrigin<T>(work: WorkSeg, node: NodeId, fn: () => T): T {
  if (node === NO_NODE) return fn();
  const exp = work.expansionOf(node);
  return exp === NO_EXPANSION ? work.withOrigin(node, fn) : work.withOrigin(node, () => work.withExpansion(exp, fn));
}

export function inferExprType(seg: ReadableSeg, id: NodeId): LocalTypeId {
  if (id === NO_NODE) return NO_TYPE;
  const direct = seg.typeOf(id);
  if (direct !== NO_TYPE) return direct;
  const k = seg.kindOf(id);
  if (k === TK_IDENT || k === HK_LOCAL_GET) {
    const bIdx = seg.slotA(id);
    if (bIdx > 0 && bIdx <= seg.bindCount) return seg.getBind(asBindingId(bIdx)).typeId;
  } else if (k === HK_GLOBAL_GET) {
    const ref = asDefRef(seg.slotA(id));
    if (isImportDefRef(ref)) {
      const idx = defRefIndex(ref);
      if (idx >= 0 && idx < seg.importCount) return seg.getImport(idx).localTypeId;
    } else if (isLocalDefRef(ref)) {
      const idx = defRefIndex(ref);
      if (idx >= 0 && idx < seg.declCount) return seg.getDecl(idx).typeId;
    }
  }
  return NO_TYPE;
}

export function freeSubtree(work: WorkSeg, rootId: NodeId): void {
  if (rootId === NO_NODE || work.kindOf(rootId) === NK_NONE) return;
  const children: NodeId[] = [];
  forEachChild(work, rootId, (c) => {
    children.push(c);
  });
  for (let i = 0; i < children.length; i++) {
    freeSubtree(work, children[i]!);
  }
  work.freeNode(rootId);
}


export type { NodeOf } from "../schema.ts";

// ---- 1. Node kind tests, and splitting an f64 / i64 into two i32 exactly ----

export function isNode(seg: ReadableSeg, id: NodeId, kind: NodeKind): boolean {
  return seg.is(id, kind);
}

export function atNode<K extends NodeKind>(seg: ReadableSeg, id: NodeId, kind: K): NodeOf<K> {
  return seg.at(id, kind);
}

// Arithmetic only (no ArrayBuffer or DataView, no mutable module state): multiplying and dividing by powers of 2 is exact in binary64.
// Every NaN is written as the canonical quiet NaN 0x7FF8_0000_0000_0000, so the bytes do not depend on the host's payload.
const TWO_32 = 4294967296;
const TWO_52 = 4503599627370496;

/** The low and high 32 bits of an f64 (signed, like the two words of a little-endian Int32Array) */
export function splitF64(value: number): { readonly lo: number; readonly hi: number } {
  if (value !== value) return { lo: 0, hi: 0x7ff80000 };
  const sign = value < 0 || (value === 0 && 1 / value < 0) ? 0x80000000 : 0;
  const a = Math.abs(value);
  if (a === 0) return { lo: 0, hi: sign | 0 };
  if (a === Infinity) return { lo: 0, hi: (sign | 0x7ff00000) | 0 };
  let e = Math.floor(Math.log2(a));
  if (e > 1023) e = 1023;
  if (e < -1074) e = -1074;
  while (e > -1074 && a < 2 ** e) e--;
  while (e < 1023 && a >= 2 ** (e + 1)) e++;
  let biased: number;
  let mant: number;
  if (e < -1022) {
    biased = 0;
    mant = a * 2 ** 1022 * TWO_52; // subnormal: a = mant · 2^-1074 (2^1074 itself overflows, so in two steps)
  } else {
    biased = e + 1023;
    mant = (a / 2 ** e - 1) * TWO_52;
  }
  const mHi = Math.floor(mant / TWO_32);
  return { lo: (mant - mHi * TWO_32) | 0, hi: (sign | (biased << 20) | mHi) | 0 };
}

/** The inverse of splitF64 */
export function joinF64(lo: number, hi: number): number {
  const sign = hi < 0 ? -1 : 1;
  const biased = (hi >>> 20) & 0x7ff;
  const mant = (hi & 0xfffff) * TWO_32 + (lo >>> 0);
  if (biased === 0x7ff) return mant === 0 ? sign * Infinity : NaN;
  if (biased === 0) return sign * mant * 2 ** -1074;
  return sign * (TWO_52 + mant) * 2 ** (biased - 1075);
}

const MIN_I64 = -(1n << 63n);
const MAX_I64 = (1n << 63n) - 1n;

export function splitI64BigInt(value: bigint): { readonly fits: boolean; readonly lo: number; readonly hi: number } {
  if (value < MIN_I64 || value > MAX_I64) {
    return { fits: false, lo: 0, hi: 0 };
  }
  const u64 = BigInt.asUintN(64, value);
  const lo = Number(u64 & 0xffffffffn) | 0;
  const hi = Number((u64 >> 32n) & 0xffffffffn) | 0;
  return { fits: true, lo, hi };
}

export function joinI64BigInt(lo: number, hi: number): bigint {
  const uLo = BigInt(lo >>> 0);
  const uHi = BigInt(hi >>> 0);
  return BigInt.asIntN(64, (uHi << 32n) | uLo);
}

// ---- 2. Traversal of children, and replacing them in place, for all 11 shapes; neither allocates ----

export function forEachChild(seg: ReadableSeg, id: NodeId, cb: (child: NodeId) => void): void {
  visitChildren(seg, id, cb, undefined);
}

export function mapChildrenInPlace(work: WorkSeg, id: NodeId, fn: (child: NodeId) => NodeId): void {
  visitChildren(work, id, undefined, fn, work);
}

function visitChildren(seg: ReadableSeg, id: NodeId, visit: ((child: NodeId) => void) | undefined, map: ((child: NodeId) => NodeId) | undefined, work?: WorkSeg): void {
  const kind = seg.kindOf(id);
  if (kind === NK_NONE) return;
  const entry = schemaOf(kind);
  const a = seg.slotA(id);
  const b = seg.slotB(id);
  if (entry.aIsNode && a !== 0) {
    if (map && work) work.setSlotA(id, map(asNodeId(a)));
    else visit!(asNodeId(a));
  }
  if (entry.shape === SH_BINARY && b !== 0) {
    if (map && work) work.setSlotB(id, map(asNodeId(b)));
    else visit!(asNodeId(b));
  }
  const header = entry.headerWords;
  const start = entry.shape === SH_SLICE ? a : b + header;
  const length = entry.shape === SH_SLICE ? b : header === 0 ? entry.structLen : seg.extraAt(header === 1 ? b : start - 2);
  for (let i = 0; i < length; i++) {
    if (entry.shape === SH_STRUCT && !(entry.structNodeMask & (1 << i))) continue;
    const c = seg.extraAt(start + i);
    if (c === 0) continue;
    if (map && work) work.writeExtraAt(start + i, map(asNodeId(c)));
    else visit!(asNodeId(c));
  }
}

// Duplicate the physical payload before remapping children. Call headers, type
// arguments and non-node struct slots belong to the copy too.
export function cloneHirSubtree(work: WorkSeg, id: NodeId): NodeId {
  const kind = work.kindOf(id);
  if (kind === NK_NONE) return NO_NODE;
  const entry = schemaOf(kind);
  let a = work.slotA(id);
  let b = work.slotB(id);
  const slice = entry.shape === SH_SLICE;
  const header = entry.headerWords;
  const start = slice ? a : b;
  let words = slice ? b : entry.structLen;
  if (header === 1) words = 1 + work.extraAt(b);
  else if (header > 1) words = header + work.extraAt(b + header - 2) + work.extraAt(b + header - 1);
  if (words > 0) {
    const offset = work.allocExtra(words);
    for (let i = 0; i < words; i++) work.writeExtraAt(offset + i, work.extraAt(start + i));
    if (slice) a = offset;
    else b = offset;
  }
  return withNodeOrigin(work, id, () => {
    const copy = work.allocNode(kind, work.flagsOf(id), work.typeOf(id), a, b);
    mapChildrenInPlace(work, copy, child => cloneHirSubtree(work, child));
    return copy;
  });
}

// ---- 3. Typed readers without allocation, by shape and kind ----

export function readLitNum(seg: ReadableSeg, id: NodeOf<typeof HK_LIT_NUM>): number {
  return joinF64(seg.slotA(id), seg.slotB(id));
}

// Raw IEEE 754 halves for consumers that need the HIR wire representation.
export function readLitNumLo(seg: ReadableSeg, id: NodeOf<typeof HK_LIT_NUM>): number {
  return seg.slotA(id);
}

export function readLitNumHi(seg: ReadableSeg, id: NodeOf<typeof HK_LIT_NUM>): number {
  return seg.slotB(id);
}

export function readLitBigInt(seg: ReadableSeg, id: NodeOf<typeof HK_LIT_BIGINT>): bigint {
  if ((seg.flagsOf(id) & FLAG_BIGINT_STR) !== 0) {
    return BigInt(seg.strings.get(asStrId(seg.slotA(id))));
  }
  return joinI64BigInt(seg.slotA(id), seg.slotB(id));
}


export function readLitStr(seg: ReadableSeg, id: NodeOf<typeof HK_LIT_STR>): string {
  return seg.strings.get(asStrId(seg.slotA(id)));
}

export function readLitBool(seg: ReadableSeg, id: NodeOf<typeof HK_LIT_BOOL>): boolean {
  return seg.slotA(id) !== 0;
}

export function readUnaryOperand(seg: ReadableSeg, id: NodeOf<typeof HK_UNARY>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readUnaryOp(seg: ReadableSeg, id: NodeOf<typeof HK_UNARY>): UOp {
  return seg.slotB(id) as UOp;
}

export function readBinaryLeft(seg: ReadableSeg, id: NodeOf<typeof HK_BINARY | typeof HK_LOGICAL | typeof HK_SEQ>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readBinaryRight(seg: ReadableSeg, id: NodeOf<typeof HK_BINARY | typeof HK_LOGICAL | typeof HK_SEQ>): ExprId {
  return asExprId(seg.slotB(id));
}

export function readBinaryOp(seg: ReadableSeg, id: NodeOf<typeof HK_BINARY>): BOp {
  return seg.flagsOf(id) as BOp;
}

export function readLogicalOp(seg: ReadableSeg, id: NodeOf<typeof HK_LOGICAL | typeof TK_ASSIGN_LOGICAL>): LOp {
  return seg.flagsOf(id) as LOp;
}

export function readAssignOp(seg: ReadableSeg, id: NodeOf<typeof TK_ASSIGN>): AssignOp {
  return seg.flagsOf(id) as AssignOp;
}

export function readConvertExpr(seg: ReadableSeg, id: NodeOf<typeof HK_CONVERT>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readConvertKind(seg: ReadableSeg, id: NodeOf<typeof HK_CONVERT>): ConvKind {
  return seg.slotB(id) as ConvKind;
}

export function readPropObject(seg: ReadableSeg, id: NodeOf<typeof HK_PROP | typeof TK_OPT_PROP>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readPropNameId(seg: ReadableSeg, id: NodeOf<typeof HK_PROP | typeof TK_OPT_PROP>): StrId {
  return asStrId(seg.slotB(id));
}

export function readElemObject(seg: ReadableSeg, id: NodeOf<typeof HK_ELEM | typeof TK_OPT_ELEM>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readElemIndex(seg: ReadableSeg, id: NodeOf<typeof HK_ELEM | typeof TK_OPT_ELEM>): ExprId {
  return asExprId(seg.slotB(id));
}

export function readLocalGetBinding(seg: ReadableSeg, id: NodeOf<typeof HK_LOCAL_GET>): BindingId {
  return asBindingId(seg.slotA(id));
}

export function readLocalSetValue(seg: ReadableSeg, id: NodeOf<typeof HK_LOCAL_SET>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readLocalSetBinding(seg: ReadableSeg, id: NodeOf<typeof HK_LOCAL_SET>): BindingId {
  return asBindingId(seg.slotB(id));
}

export function readGlobalGetDef(seg: ReadableSeg, id: NodeOf<typeof HK_GLOBAL_GET>): DefRef {
  return asDefRef(seg.slotA(id));
}

export function readGlobalSetValue(seg: ReadableSeg, id: NodeOf<typeof HK_GLOBAL_SET>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readInstanceofExpr(seg: ReadableSeg, id: NodeOf<typeof HK_INSTANCEOF>): ExprId {
  return asExprId(seg.slotA(id));
}

/** The class of an HK_INSTANCEOF: the DefRef of a statically named class, declared here or imported */
export function readInstanceofClass(seg: ReadableSeg, id: NodeOf<typeof HK_INSTANCEOF>): DefRef {
  return asDefRef(seg.slotB(id));
}

export function readGlobalSetDef(seg: ReadableSeg, id: NodeOf<typeof HK_GLOBAL_SET>): DefRef {
  return asDefRef(seg.slotB(id));
}

export function readCaptureSlot(seg: ReadableSeg, id: NodeOf<typeof HK_CAPTURE_GET>): number {
  return seg.slotA(id);
}

export function readCaptureBinding(seg: ReadableSeg, id: NodeOf<typeof HK_CAPTURE_GET>): BindingId {
  return asBindingId(seg.slotB(id));
}

export function readLetInit(seg: ReadableSeg, id: NodeOf<typeof HK_LET>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readLetBinding(seg: ReadableSeg, id: NodeOf<typeof HK_LET>): BindingId {
  return asBindingId(seg.slotB(id));
}

export function readLetVarKind(seg: ReadableSeg, id: NodeOf<typeof HK_LET>): VarDeclKind {
  const f = seg.flagsOf(id) & 0x7;
  return (f === 0 ? VAR_LET : f) as VarDeclKind;
}

export function readIfCond(seg: ReadableSeg, id: NodeOf<typeof HK_IF>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readIfThen(seg: ReadableSeg, id: NodeOf<typeof HK_IF>): StmtId {
  return asStmtId(seg.extraAt(seg.slotB(id)));
}

export function readIfElse(seg: ReadableSeg, id: NodeOf<typeof HK_IF>): StmtId {
  return asStmtId(seg.extraAt(seg.slotB(id) + 1));
}

export function readCondTest(seg: ReadableSeg, id: NodeOf<typeof HK_COND>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readCondThen(seg: ReadableSeg, id: NodeOf<typeof HK_COND>): ExprId {
  return asExprId(seg.extraAt(seg.slotB(id)));
}

export function readCondElse(seg: ReadableSeg, id: NodeOf<typeof HK_COND>): ExprId {
  return asExprId(seg.extraAt(seg.slotB(id) + 1));
}

export function readSetTargetType(seg: ReadableSeg, id: NodeOf<typeof HK_PROP_SET | typeof HK_ELEM_SET>): LocalTypeId {
  return asLocalTypeId(seg.extraAt(seg.slotB(id) + 2));
}

export function readPropSetNameId(seg: ReadableSeg, id: NodeOf<typeof HK_PROP_SET>): StrId {
  return asStrId(seg.slotA(id));
}

export function readPropSetObject(seg: ReadableSeg, id: NodeOf<typeof HK_PROP_SET>): ExprId {
  return asExprId(seg.extraAt(seg.slotB(id)));
}

export function readPropSetValue(seg: ReadableSeg, id: NodeOf<typeof HK_PROP_SET>): ExprId {
  return asExprId(seg.extraAt(seg.slotB(id) + 1));
}

export function readElemSetObject(seg: ReadableSeg, id: NodeOf<typeof HK_ELEM_SET>): ExprId {
  return asExprId(seg.slotA(id));
}

export function readElemSetIndex(seg: ReadableSeg, id: NodeOf<typeof HK_ELEM_SET>): ExprId {
  return asExprId(seg.extraAt(seg.slotB(id)));
}

export function readElemSetValue(seg: ReadableSeg, id: NodeOf<typeof HK_ELEM_SET>): ExprId {
  return asExprId(seg.extraAt(seg.slotB(id) + 1));
}

export function readStatementLabel(seg: ReadableSeg, id: NodeId): StrId {
  if (seg.kindOf(id) !== HK_BLOCK && seg.kindOf(id) !== HK_SWITCH) throw new Error("expected block or switch");
  return asStrId(seg.flagsOf(id));
}

export function readLoopLabel(seg: ReadableSeg, id: NodeOf<typeof HK_LOOP>): StrId {
  return asStrId(seg.slotA(id));
}

export function readLoopCond(seg: ReadableSeg, id: NodeOf<typeof HK_LOOP>): ExprId {
  return asExprId(seg.extraAt(seg.slotB(id)));
}

export function readLoopUpdate(seg: ReadableSeg, id: NodeOf<typeof HK_LOOP>): NodeId {
  return asNodeId(seg.extraAt(seg.slotB(id) + 1));
}

export function readLoopBody(seg: ReadableSeg, id: NodeOf<typeof HK_LOOP>): StmtId {
  return asStmtId(seg.extraAt(seg.slotB(id) + 2));
}

// Readers of the general shapes (SH_SLICE / SH_HEAD_SLICE / SH_CALL / SH_CALL_RECV / SH_STRUCT)
export function readSliceLen(seg: ReadableSeg, id: NodeId): number {
  return seg.slotB(id);
}

export function readSliceAt(seg: ReadableSeg, id: NodeId, index: number): NodeId {
  return asNodeId(seg.extraAt(seg.slotA(id) + index));
}

export function readHeadSliceLen(seg: ReadableSeg, id: NodeId): number {
  return seg.extraAt(seg.slotB(id));
}

export function readHeadSliceAt(seg: ReadableSeg, id: NodeId, index: number): NodeId {
  return asNodeId(seg.extraAt(seg.slotB(id) + 1 + index));
}

export function readCallArgCount(seg: ReadableSeg, id: NodeId): number {
  const k = seg.kindOf(id);
  if (k === NK_NONE) return 0;
  const off = seg.slotB(id);
  return seg.extraAt(off + schemaOf(k).headerWords - 2);
}

export function readCallArgAt(seg: ReadableSeg, id: NodeId, index: number): ExprId {
  const k = seg.kindOf(id);
  if (k === NK_NONE) return asExprId(NO_NODE);
  const off = seg.slotB(id);
  const base = off + schemaOf(k).headerWords;
  return asExprId(seg.extraAt(base + index));
}

export function readCallTypeArgCount(seg: ReadableSeg, id: NodeId): number {
  const k = seg.kindOf(id);
  if (k === NK_NONE) return 0;
  const off = seg.slotB(id);
  return seg.extraAt(off + schemaOf(k).headerWords - 1);
}

export function readCallTypeArgAt(seg: ReadableSeg, id: NodeId, index: number): LocalTypeId {
  const k = seg.kindOf(id);
  if (k === NK_NONE) return NO_TYPE;
  const off = seg.slotB(id);
  const args = off + schemaOf(k).headerWords;
  const base = args + seg.extraAt(args - 2);
  return asLocalTypeId(seg.extraAt(base + index));
}

export function copyCallArgs(seg: ReadableSeg, callId: NodeId): ExprId[] {
  return Array.from({ length: readCallArgCount(seg, callId) }, (_, i) => readCallArgAt(seg, callId, i));
}

export function copyCallTypeArgs(seg: ReadableSeg, callId: NodeId): LocalTypeId[] {
  return Array.from({ length: readCallTypeArgCount(seg, callId) }, (_, i) => readCallTypeArgAt(seg, callId, i));
}

export function readCallRecvMember(seg: ReadableSeg, id: NodeId): number {
  return seg.extraAt(seg.slotB(id));
}

export function readStructSlot(seg: ReadableSeg, id: NodeId, slotIndex: number): number {
  return seg.extraAt(seg.slotB(id) + slotIndex);
}

// ---- 4. Emitters of the shapes, shared by the builders and the shape tests ----

export function emitNone<K extends NodeKind>(work: WorkSeg, kind: K, typeId: LocalTypeId = NO_TYPE, flags = 0): NodeOf<K> {
  return work.allocNode(kind, flags, typeId, 0, 0) as NodeOf<K>;
}

export function emitBits64<K extends NodeKind>(
  work: WorkSeg,
  kind: K,
  typeId: LocalTypeId,
  lo: number,
  hi: number,
  flags = 0,
): NodeOf<K> {
  return work.allocNode(kind, flags, typeId, lo, hi) as NodeOf<K>;
}

export function emitScalar1<K extends NodeKind>(
  work: WorkSeg,
  kind: K,
  typeId: LocalTypeId,
  a: number,
  b = 0,
  flags = 0,
): NodeOf<K> {
  return work.allocNode(kind, flags, typeId, a, b) as NodeOf<K>;
}

export function emitUnary<K extends NodeKind>(
  work: WorkSeg,
  kind: K,
  typeId: LocalTypeId,
  child: NodeId,
  scalarB = 0,
  flags = 0,
): NodeOf<K> {
  return work.allocNode(kind, flags, typeId, child, scalarB) as NodeOf<K>;
}

export function emitBinary<K extends NodeKind>(
  work: WorkSeg,
  kind: K,
  typeId: LocalTypeId,
  left: NodeId,
  right: NodeId,
  flags = 0,
): NodeOf<K> {
  return work.allocNode(kind, flags, typeId, left, right) as NodeOf<K>;
}

export function emitNodeStr<K extends NodeKind>(
  work: WorkSeg,
  kind: K,
  typeId: LocalTypeId,
  child: NodeId,
  strId: StrId,
  flags = 0,
): NodeOf<K> {
  return work.allocNode(kind, flags, typeId, child, strId) as NodeOf<K>;
}

export function emitSlice<K extends NodeKind>(
  work: WorkSeg,
  kind: K,
  typeId: LocalTypeId,
  items: ArrayLike<NodeId>,
  flags = 0,
): NodeOf<K> {
  const len = items.length;
  if (len === 0) return work.allocNode(kind, flags, typeId, 0, 0) as NodeOf<K>;
  const off = work.allocExtra(len) as number;
  for (let i = 0; i < len; i++) work.writeExtraAt(off + i, items[i]!);
  return work.allocNode(kind, flags, typeId, off, len) as NodeOf<K>;
}

export function emitHeadSlice<K extends NodeKind>(
  work: WorkSeg,
  kind: K,
  typeId: LocalTypeId,
  headA: number,
  items: ArrayLike<NodeId>,
  flags = 0,
): NodeOf<K> {
  const len = items.length;
  const off = work.allocExtra(1 + len) as number;
  work.writeExtraAt(off, len);
  for (let i = 0; i < len; i++) work.writeExtraAt(off + 1 + i, items[i]!);
  return work.allocNode(kind, flags, typeId, headA, off) as NodeOf<K>;
}

function writeCall<K extends NodeKind>(
  work: WorkSeg, kind: K, typeId: LocalTypeId, head: number, member: number | undefined,
  args: ArrayLike<ExprId>, targs: ArrayLike<LocalTypeId>, flags: number,
): NodeOf<K> {
  const entry = schemaOf(kind);
  if (entry.shape !== (member === undefined ? SH_CALL : SH_CALL_RECV)) {
    throw new RangeError(`Invalid call layout for ${entry.name}`);
  }
  const off = work.allocExtra(entry.headerWords + args.length + targs.length) as number;
  let cursor = off;
  if (member !== undefined) work.writeExtraAt(cursor++, member);
  work.writeExtraAt(cursor++, args.length);
  work.writeExtraAt(cursor++, targs.length);
  for (let i = 0; i < args.length; i++) work.writeExtraAt(cursor++, args[i]!);
  for (let i = 0; i < targs.length; i++) work.writeExtraAt(cursor++, targs[i]!);
  return work.allocNode(kind, flags, typeId, head, off) as NodeOf<K>;
}

export function emitCall<K extends NodeKind>(
  work: WorkSeg, kind: K, typeId: LocalTypeId, calleeOrTarget: number,
  args: ArrayLike<ExprId>, targs: ArrayLike<LocalTypeId> = [], flags = 0,
): NodeOf<K> {
  return writeCall(work, kind, typeId, calleeOrTarget, undefined, args, targs, flags);
}

export function emitCallRecv<K extends NodeKind>(
  work: WorkSeg, kind: K, typeId: LocalTypeId, receiver: ExprId, memberOrDef: number,
  args: ArrayLike<ExprId>, targs: ArrayLike<LocalTypeId> = [], flags = 0,
): NodeOf<K> {
  return writeCall(work, kind, typeId, receiver, memberOrDef, args, targs, flags);
}

export function emitStruct<K extends NodeKind>(
  work: WorkSeg,
  kind: K,
  typeId: LocalTypeId,
  headA: number,
  slots: ArrayLike<number>,
  flags = 0,
): NodeOf<K> {
  const entry = schemaOf(kind);
  if (slots.length !== entry.structLen) {
    throw new RangeError(`${entry.name} expects ${entry.structLen} extra slots, got ${slots.length}`);
  }
  const off = work.allocExtra(entry.structLen) as number;
  for (let i = 0; i < entry.structLen; i++) work.writeExtraAt(off + i, slots[i]!);
  return work.allocNode(kind, flags, typeId, headA, off) as NodeOf<K>;
}

// ---- 5. SharedNodeBuilder: construction of the 31 shared kinds, for TirNodeBuilder and HirEditor ----

export interface SharedNodeBuilder {
  readonly work: WorkSeg;
  litNum(typeId: LocalTypeId, value: number): NodeOf<typeof HK_LIT_NUM>;
  litNumBits(typeId: LocalTypeId, lo: number, hi: number): NodeOf<typeof HK_LIT_NUM>;
  litBigInt(typeId: LocalTypeId, value: bigint): NodeOf<typeof HK_LIT_BIGINT>;
  litStr(typeId: LocalTypeId, text: string): NodeOf<typeof HK_LIT_STR>;
  litStrId(typeId: LocalTypeId, strId: StrId): NodeOf<typeof HK_LIT_STR>;
  litBool(typeId: LocalTypeId, value: boolean): NodeOf<typeof HK_LIT_BOOL>;
  litNull(typeId: LocalTypeId): NodeOf<typeof HK_LIT_NULL>;
  litUndef(typeId: LocalTypeId): NodeOf<typeof HK_LIT_UNDEF>;

  thisExpr(typeId: LocalTypeId): NodeOf<typeof HK_THIS>;
  unary(typeId: LocalTypeId, op: UOp, operand: ExprId): NodeOf<typeof HK_UNARY>;
  binary(typeId: LocalTypeId, op: BOp, left: ExprId, right: ExprId): NodeOf<typeof HK_BINARY>;
  logical(typeId: LocalTypeId, op: LOp, left: ExprId, right: ExprId): NodeOf<typeof HK_LOGICAL>;
  cond(typeId: LocalTypeId, test: ExprId, whenTrue: ExprId, whenFalse: ExprId): NodeOf<typeof HK_COND>;
  seq(typeId: LocalTypeId, first: ExprId, second: ExprId): NodeOf<typeof HK_SEQ>;

  prop(typeId: LocalTypeId, obj: ExprId, propStr: StrId, flags?: number): NodeOf<typeof HK_PROP>;
  elem(typeId: LocalTypeId, obj: ExprId, index: ExprId): NodeOf<typeof HK_ELEM>;
  arrayLit(typeId: LocalTypeId, elems: ArrayLike<ExprId>): NodeOf<typeof HK_ARRAY_LIT>;
  objectLit(typeId: LocalTypeId, entries: ArrayLike<NodeId>): NodeOf<typeof HK_OBJECT_LIT>;
  objProp(keyStr: StrId, value: ExprId, typeId?: LocalTypeId): NodeOf<typeof HK_OBJ_PROP>;
  /** `super(...)`. parentClassDef is the DefRef of the parent class, not of its constructor: the back end finds that in the class table. */
  superCtor(
    typeId: LocalTypeId,
    receiver: ExprId,
    parentClassDef: DefRef,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof HK_SUPER_CTOR>;

  awaitExpr(typeId: LocalTypeId, expr: ExprId): NodeOf<typeof HK_AWAIT>;
  yieldExpr(typeId: LocalTypeId, expr: ExprId, isDelegate?: boolean): NodeOf<typeof HK_YIELD>;

  block(stmts: ArrayLike<StmtId>, label?: StrId): NodeOf<typeof HK_BLOCK>;
  exprStmt(expr: ExprId): NodeOf<typeof HK_EXPR_STMT>;
  ifStmt(cond: ExprId, thenStmt: StmtId, elseStmt?: StmtId): NodeOf<typeof HK_IF>;
  switchStmt(disc: ExprId, cases: ArrayLike<NodeOf<typeof HK_CASE>>, label?: StrId): NodeOf<typeof HK_SWITCH>;
  caseClause(testOrNoNode: ExprId, stmts: ArrayLike<StmtId>): NodeOf<typeof HK_CASE>;
  tryStmt(tryBlock: StmtId, catchClause?: NodeId, finallyBlock?: StmtId): NodeOf<typeof HK_TRY>;
  catchClause(paramBind: BindingId, paramPat: NodeId, bodyBlock: StmtId): NodeOf<typeof HK_CATCH>;
  breakStmt(label?: StrId): NodeOf<typeof HK_BREAK>;
  continueStmt(label?: StrId): NodeOf<typeof HK_CONTINUE>;
  returnStmt(expr?: ExprId): NodeOf<typeof HK_RETURN>;
  throwStmt(expr: ExprId): NodeOf<typeof HK_THROW>;
}

function makeSharedBuilder(work: WorkSeg) {
  return {
    work,
    litNum: (typeId, value) => {
      const { lo, hi } = splitF64(value);
      return emitBits64(work, HK_LIT_NUM, typeId, lo, hi);
    },
    litNumBits: (typeId, lo, hi) => emitBits64(work, HK_LIT_NUM, typeId, lo, hi),
    litBigInt: (typeId, value) => {
      const split = splitI64BigInt(value);
      if (split.fits) return emitBits64(work, HK_LIT_BIGINT, typeId, split.lo, split.hi, 0);
      const strId = work.internStr(value.toString(10));
      return emitBits64(work, HK_LIT_BIGINT, typeId, strId, 0, FLAG_BIGINT_STR);
    },
    litStr: (typeId, text) => emitScalar1(work, HK_LIT_STR, typeId, work.internStr(text)),
    litStrId: (typeId, strId) => emitScalar1(work, HK_LIT_STR, typeId, strId),
    litBool: (typeId, value) => emitScalar1(work, HK_LIT_BOOL, typeId, value ? 1 : 0),
    litNull: (typeId) => emitNone(work, HK_LIT_NULL, typeId),
    litUndef: (typeId) => emitNone(work, HK_LIT_UNDEF, typeId),
    thisExpr: (typeId) => emitNone(work, HK_THIS, typeId),
    unary: (typeId, op, operand) => emitUnary(work, HK_UNARY, typeId, operand, op),
    binary: (typeId, op, left, right) => emitBinary(work, HK_BINARY, typeId, left, right, op),
    logical: (typeId, op, left, right) => emitBinary(work, HK_LOGICAL, typeId, left, right, op),
    cond: (typeId, test, whenTrue, whenFalse) => emitStruct(work, HK_COND, typeId, test, [whenTrue, whenFalse]),
    seq: (typeId, first, second) => emitBinary(work, HK_SEQ, typeId, first, second),
    prop: (typeId, obj, propStr, flags = 0) => emitNodeStr(work, HK_PROP, typeId, obj, propStr, flags),
    elem: (typeId, obj, index) => emitBinary(work, HK_ELEM, typeId, obj, index),
    arrayLit: (typeId, elems) => emitSlice(work, HK_ARRAY_LIT, typeId, elems),
    objectLit: (typeId, entries) => emitSlice(work, HK_OBJECT_LIT, typeId, entries),
    objProp: (keyStr, value, typeId = NO_TYPE) => emitNodeStr(work, HK_OBJ_PROP, typeId, value, keyStr),
    superCtor: (typeId, receiver, parentClassDef, args, targs = []) =>
      emitCallRecv(work, HK_SUPER_CTOR, typeId, receiver, parentClassDef, args, targs),
    awaitExpr: (typeId, expr) => emitUnary(work, HK_AWAIT, typeId, expr),
    yieldExpr: (typeId, expr, isDelegate = false) =>
      emitUnary(work, HK_YIELD, typeId, expr, 0, isDelegate ? FLAG_YIELD_DELEGATE : 0),
    block: (stmts, label = NO_STR) => emitSlice(work, HK_BLOCK, NO_TYPE, stmts, label as number),
    exprStmt: (expr) => emitUnary(work, HK_EXPR_STMT, NO_TYPE, expr),
    ifStmt: (cond, thenStmt, elseStmt = asStmtId(NO_NODE)) => emitStruct(work, HK_IF, NO_TYPE, cond, [thenStmt, elseStmt]),
    switchStmt: (disc, cases, label = NO_STR) => emitHeadSlice(work, HK_SWITCH, NO_TYPE, disc, cases, label as number),
    caseClause: (testOrNoNode, stmts) => emitHeadSlice(work, HK_CASE, NO_TYPE, testOrNoNode, stmts),
    tryStmt: (tryBlock, catchClause = NO_NODE, finallyBlock = asStmtId(NO_NODE)) =>
      emitStruct(work, HK_TRY, NO_TYPE, tryBlock, [catchClause, finallyBlock]),
    catchClause: (paramBind, paramPat, bodyBlock) => emitStruct(work, HK_CATCH, NO_TYPE, paramBind, [paramPat, bodyBlock]),
    breakStmt: (label = NO_STR) => emitScalar1(work, HK_BREAK, NO_TYPE, label),
    continueStmt: (label = NO_STR) => emitScalar1(work, HK_CONTINUE, NO_TYPE, label),
    returnStmt: (expr = asExprId(NO_NODE)) => emitUnary(work, HK_RETURN, NO_TYPE, expr),
    throwStmt: (expr) => emitUnary(work, HK_THROW, NO_TYPE, expr),
  } satisfies SharedNodeBuilder;
}

// ---- 6. TirNodeBuilder: what a TIR stage may build (no TK_CLASS_DECL / TK_CLASS_EXPR, none of the 24 HIR-only kinds) ----

export interface TirNodeBuilder extends SharedNodeBuilder {
  objAccessor(keyStr: StrId, getter: ExprId, setter: ExprId, typeId?: LocalTypeId): NodeOf<typeof HK_OBJ_ACCESSOR>;
  noSubTemplate(typeId: LocalTypeId, cookedStr: StrId, rawStr?: StrId): NodeOf<typeof TK_NO_SUB_TEMPLATE>;
  template(typeId: LocalTypeId, parts: ArrayLike<ExprId>): NodeOf<typeof TK_TEMPLATE>;
  taggedTemplate(
    typeId: LocalTypeId,
    tag: ExprId,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof TK_TAGGED_TEMPLATE>;
  regex(typeId: LocalTypeId, patternStr: StrId, flagsStr: StrId): NodeOf<typeof TK_REGEX>;

  ident(typeId: LocalTypeId, binding: BindingId, nameStr?: StrId): NodeOf<typeof TK_IDENT>;
  privateName(typeId: LocalTypeId, receiverOrNoNode: ExprId, privStr: StrId): NodeOf<typeof TK_PRIVATE_NAME>;
  superProp(typeId: LocalTypeId, receiverOrNoNode: ExprId, propStr: StrId): NodeOf<typeof TK_SUPER_PROP>;

  deleteExpr(typeId: LocalTypeId, target: ExprId): NodeOf<typeof TK_DELETE>;
  update(typeId: LocalTypeId, op: UpdateOp, target: ExprId, isPrefix: boolean): NodeOf<typeof TK_UPDATE>;
  assign(typeId: LocalTypeId, op: AssignOp, lhs: NodeId, rhs: ExprId): NodeOf<typeof TK_ASSIGN>;
  assignLogical(typeId: LocalTypeId, op: LOp, lhs: ExprId, rhs: ExprId): NodeOf<typeof TK_ASSIGN_LOGICAL>;
  typeAssert(typeId: LocalTypeId, kind: TypeAssertKind, expr: ExprId): NodeOf<typeof TK_TYPE_ASSERT>;
  optChain(typeId: LocalTypeId, inner: ExprId): NodeOf<typeof TK_OPT_CHAIN>;
  optProp(typeId: LocalTypeId, obj: ExprId, propStr: StrId): NodeOf<typeof TK_OPT_PROP>;
  optElem(typeId: LocalTypeId, obj: ExprId, index: ExprId): NodeOf<typeof TK_OPT_ELEM>;
  optCall(
    typeId: LocalTypeId,
    callee: ExprId,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof TK_OPT_CALL>;

  call(typeId: LocalTypeId, callee: ExprId, args: ArrayLike<ExprId>, targs?: ArrayLike<LocalTypeId>): NodeOf<typeof TK_CALL>;
  newExpr(typeId: LocalTypeId, callee: ExprId, args: ArrayLike<ExprId>, targs?: ArrayLike<LocalTypeId>): NodeOf<typeof TK_NEW>;
  spread(typeId: LocalTypeId, expr: ExprId): NodeOf<typeof TK_SPREAD>;
  dynamicImport(typeId: LocalTypeId, specExpr: ExprId, targetDef?: DefRef): NodeOf<typeof TK_DYNAMIC_IMPORT>;

  objShorthand(keyStr: StrId, identExpr: ExprId, typeId?: LocalTypeId): NodeOf<typeof TK_OBJ_SHORTHAND>;
  objSpread(expr: ExprId, typeId?: LocalTypeId): NodeOf<typeof TK_OBJ_SPREAD>;
  objMethod(keyStr: StrId, fnExpr: ExprId, typeId?: LocalTypeId): NodeOf<typeof TK_OBJ_METHOD>;
  arrowFn(typeId: LocalTypeId, funcDef: DefRef, body: NodeId, params?: ArrayLike<NodeId>, flags?: number): NodeOf<typeof TK_ARROW_FN>;
  fnExpr(typeId: LocalTypeId, funcDef: DefRef, body: NodeId, params?: ArrayLike<NodeId>, flags?: number): NodeOf<typeof TK_FN_EXPR>;

  patObject(props: ArrayLike<PatId>, typeId?: LocalTypeId): NodeOf<typeof TK_PAT_OBJECT>;
  patArray(elems: ArrayLike<NodeId>, typeId?: LocalTypeId): NodeOf<typeof TK_PAT_ARRAY>;
  /** computedKey: a non-constant computed key on a string dictionary (keyStr is ""), evaluated once in source order. */
  patProp(keyStr: StrId, target: NodeId, defaultExpr?: ExprId, isRest?: boolean, computedKey?: ExprId): NodeOf<typeof TK_PAT_PROP>;
  patElem(targetOrNoNode: NodeId, defaultExpr?: ExprId, isRest?: boolean): NodeOf<typeof TK_PAT_ELEM>;
  patAssign(target: NodeId, defaultExpr: ExprId): NodeOf<typeof TK_PAT_ASSIGN>;

  varStmt(varKind: VarDeclKind, target: NodeId, init?: ExprId): NodeOf<typeof TK_VAR_STMT>;
  whileStmt(cond: ExprId, body: StmtId, label?: StrId): NodeOf<typeof TK_WHILE>;
  doWhileStmt(body: StmtId, cond: ExprId, label?: StrId): NodeOf<typeof TK_DO_WHILE>;
  forStmt(initOr0: NodeId, condOr0: ExprId, updateOr0: ExprId, body: StmtId, label?: StrId): NodeOf<typeof TK_FOR>;
  forOfStmt(left: NodeId, iterable: ExprId, body: StmtId, isAwait?: boolean, label?: StrId): NodeOf<typeof TK_FOR_OF>;
  forInStmt(left: NodeId, obj: ExprId, body: StmtId, label?: StrId): NodeOf<typeof TK_FOR_IN>;
  labeledStmt(label: StrId, stmt: StmtId): NodeOf<typeof TK_LABELED>;
  funcDecl(funcDef: DefRef, body: NodeId, params?: ArrayLike<NodeId>, flags?: number): NodeOf<typeof TK_FUNC_DECL>;
}

export function createTirBuilder(work: WorkSeg): TirNodeBuilder {
  const shared = makeSharedBuilder(work);
  return {
    ...shared,
    objAccessor: (keyStr, getter, setter, typeId = NO_TYPE) => emitStruct(work, HK_OBJ_ACCESSOR, typeId, keyStr, [getter, setter]),
    noSubTemplate: (typeId, cookedStr, rawStr = cookedStr) => emitScalar1(work, TK_NO_SUB_TEMPLATE, typeId, cookedStr, rawStr),
    template: (typeId, parts) => emitSlice(work, TK_TEMPLATE, typeId, parts),
    taggedTemplate: (typeId, tag, args, targs = []) => emitCall(work, TK_TAGGED_TEMPLATE, typeId, tag, args, targs),
    regex: (typeId, patternStr, flagsStr) => emitScalar1(work, TK_REGEX, typeId, patternStr, flagsStr),
    ident: (typeId, binding, nameStr = NO_STR) => emitScalar1(work, TK_IDENT, typeId, binding, nameStr),
    privateName: (typeId, receiverOrNoNode, privStr) => emitNodeStr(work, TK_PRIVATE_NAME, typeId, receiverOrNoNode, privStr),
    superProp: (typeId, receiverOrNoNode, propStr) => emitNodeStr(work, TK_SUPER_PROP, typeId, receiverOrNoNode, propStr),
    deleteExpr: (typeId, target) => emitUnary(work, TK_DELETE, typeId, target),
    update: (typeId, op, target, isPrefix) => emitUnary(work, TK_UPDATE, typeId, target, op, isPrefix ? FLAG_UPD_PREFIX : 0),
    assign: (typeId, op, lhs, rhs) => emitBinary(work, TK_ASSIGN, typeId, lhs, rhs, op),
    assignLogical: (typeId, op, lhs, rhs) => emitBinary(work, TK_ASSIGN_LOGICAL, typeId, lhs, rhs, op),
    typeAssert: (typeId, kind, expr) => emitUnary(work, TK_TYPE_ASSERT, typeId, expr, kind),
    optChain: (typeId, inner) => emitUnary(work, TK_OPT_CHAIN, typeId, inner),
    optProp: (typeId, obj, propStr) => emitNodeStr(work, TK_OPT_PROP, typeId, obj, propStr),
    optElem: (typeId, obj, index) => emitBinary(work, TK_OPT_ELEM, typeId, obj, index),
    optCall: (typeId, callee, args, targs = []) => emitCall(work, TK_OPT_CALL, typeId, callee, args, targs),
    call: (typeId, callee, args, targs = []) => emitCall(work, TK_CALL, typeId, callee, args, targs),
    newExpr: (typeId, callee, args, targs = []) => emitCall(work, TK_NEW, typeId, callee, args, targs),
    spread: (typeId, expr) => emitUnary(work, TK_SPREAD, typeId, expr),
    dynamicImport: (typeId, specExpr, targetDef = asDefRef(0)) => emitUnary(work, TK_DYNAMIC_IMPORT, typeId, specExpr, targetDef),
    objShorthand: (keyStr, identExpr, typeId = NO_TYPE) => emitNodeStr(work, TK_OBJ_SHORTHAND, typeId, identExpr, keyStr),
    objSpread: (expr, typeId = NO_TYPE) => emitUnary(work, TK_OBJ_SPREAD, typeId, expr),
    objMethod: (keyStr, fnExpr, typeId = NO_TYPE) => emitNodeStr(work, TK_OBJ_METHOD, typeId, fnExpr, keyStr),
    arrowFn: (typeId, funcDef, body, params = [], flags = 0) =>
      emitHeadSlice(work, TK_ARROW_FN, typeId, funcDef, [body, ...Array.from(params)], flags),
    fnExpr: (typeId, funcDef, body, params = [], flags = 0) =>
      emitHeadSlice(work, TK_FN_EXPR, typeId, funcDef, [body, ...Array.from(params)], flags),
    patObject: (props, typeId = NO_TYPE) => emitSlice(work, TK_PAT_OBJECT, typeId, props),
    patArray: (elems, typeId = NO_TYPE) => emitSlice(work, TK_PAT_ARRAY, typeId, elems),
    patProp: (keyStr, target, defaultExpr = asExprId(NO_NODE), isRest = false, computedKey = asExprId(NO_NODE)) =>
      emitStruct(work, TK_PAT_PROP, NO_TYPE, keyStr, [target, defaultExpr, computedKey], isRest ? FLAG_PAT_REST : 0),
    patElem: (targetOrNoNode, defaultExpr = asExprId(NO_NODE), isRest = false) =>
      emitBinary(work, TK_PAT_ELEM, NO_TYPE, targetOrNoNode, defaultExpr, isRest ? FLAG_PAT_REST : 0),
    patAssign: (target, defaultExpr) => emitBinary(work, TK_PAT_ASSIGN, NO_TYPE, target, defaultExpr),
    varStmt: (varKind, target, init = asExprId(NO_NODE)) => emitBinary(work, TK_VAR_STMT, NO_TYPE, target, init, varKind),
    whileStmt: (cond, body, label = NO_STR) => emitStruct(work, TK_WHILE, NO_TYPE, label, [cond, body]),
    doWhileStmt: (body, cond, label = NO_STR) => emitStruct(work, TK_DO_WHILE, NO_TYPE, label, [body, cond]),
    forStmt: (initOr0, condOr0, updateOr0, body, label = NO_STR) =>
      emitStruct(work, TK_FOR, NO_TYPE, label, [initOr0, condOr0, updateOr0, body]),
    forOfStmt: (left, iterable, body, isAwait = false, label = NO_STR) =>
      emitStruct(work, TK_FOR_OF, NO_TYPE, label, [left, iterable, body], isAwait ? FLAG_FOR_AWAIT : 0),
    forInStmt: (left, obj, body, label = NO_STR) =>
      emitStruct(work, TK_FOR_IN, NO_TYPE, label, [left, obj, body]),
    labeledStmt: (label, stmt) => emitNodeStr(work, TK_LABELED, NO_TYPE, stmt, label),
    funcDecl: (funcDef, body, params = [], flags = 0) =>
      emitHeadSlice(work, TK_FUNC_DECL, NO_TYPE, funcDef, [body, ...Array.from(params)], flags),
  };
}

// ---- 7. HirEditor: exactly the 55 kinds of ALLOW_HIR (31 shared, 24 HIR-only) ----

export interface HirEditor extends SharedNodeBuilder {
  letStmt(binding: BindingId, init?: ExprId, varKind?: VarDeclKind): NodeOf<typeof HK_LET>;
  blockExpr(typeId: LocalTypeId, stmts: ArrayLike<StmtId>, result: ExprId): NodeOf<typeof HK_BLOCK_EXPR>;
  loopStmt(
    condOr0: ExprId,
    updateOr0: NodeId,
    body: StmtId,
    label?: StrId,
    loopOriginFlags?: number,
  ): NodeOf<typeof HK_LOOP>;

  localGet(typeId: LocalTypeId, binding: BindingId): NodeOf<typeof HK_LOCAL_GET>;
  localSet(typeId: LocalTypeId, binding: BindingId, value: ExprId): NodeOf<typeof HK_LOCAL_SET>;
  globalGet(typeId: LocalTypeId, defRef: DefRef, flags?: number): NodeOf<typeof HK_GLOBAL_GET>;
  globalSet(typeId: LocalTypeId, defRef: DefRef, value: ExprId, flags?: number): NodeOf<typeof HK_GLOBAL_SET>;
  captureGet(typeId: LocalTypeId, captureSlot: number, binding?: BindingId): NodeOf<typeof HK_CAPTURE_GET>;
  propSet(typeId: LocalTypeId, obj: ExprId, propStr: StrId, value: ExprId, targetType?: LocalTypeId, flags?: number): NodeOf<typeof HK_PROP_SET>;
  elemSet(typeId: LocalTypeId, obj: ExprId, index: ExprId, value: ExprId, targetType?: LocalTypeId, flags?: number): NodeOf<typeof HK_ELEM_SET>;

  tupleLit(typeId: LocalTypeId, elems: ArrayLike<ExprId>): NodeOf<typeof HK_TUPLE_LIT>;
  strJoin(typeId: LocalTypeId, parts: ArrayLike<ExprId>): NodeOf<typeof HK_STR_JOIN>;
  convert(typeId: LocalTypeId, kind: ConvKind, expr: ExprId): NodeOf<typeof HK_CONVERT>;

  callDirect(
    typeId: LocalTypeId,
    targetDef: DefRef,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof HK_CALL_DIRECT>;
  /** HK_CALL_DIRECT with FLAG_CALL_THIS: the callee's `this` is `receiver` (a static member that uses `this` called through a class). */
  callDirectThis(
    typeId: LocalTypeId,
    targetDef: DefRef,
    receiver: ExprId,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof HK_CALL_DIRECT>;
  callMethod(
    typeId: LocalTypeId,
    receiver: ExprId,
    memberOrDef: number,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof HK_CALL_METHOD>;
  callClosure(
    typeId: LocalTypeId,
    callee: ExprId,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof HK_CALL_CLOSURE>;
  callSuper(
    typeId: LocalTypeId,
    receiver: ExprId,
    superDef: number,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof HK_CALL_SUPER>;
  newDirect(
    typeId: LocalTypeId,
    classDef: DefRef,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof HK_NEW_DIRECT>;
  intrinsic(
    typeId: LocalTypeId,
    intrinsicId: number,
    args: ArrayLike<ExprId>,
    targs?: ArrayLike<LocalTypeId>,
  ): NodeOf<typeof HK_INTRINSIC>;

  closure(typeId: LocalTypeId, funcDef: DefRef, captures: ArrayLike<ExprId>): NodeOf<typeof HK_CLOSURE>;
  boxNew(typeId: LocalTypeId, initExpr: ExprId): NodeOf<typeof HK_BOX_NEW>;
  boxGet(typeId: LocalTypeId, boxExpr: ExprId, flags?: number): NodeOf<typeof HK_BOX_GET>;
  boxSet(typeId: LocalTypeId, boxExpr: ExprId, valExpr: ExprId, flags?: number): NodeOf<typeof HK_BOX_SET>;
  /** `expr instanceof C` for a statically named class C (classDef is the DefRef of the class) */
  instanceofClass(typeId: LocalTypeId, expr: ExprId, classDef: DefRef): NodeOf<typeof HK_INSTANCEOF>;
}

export function createHirEditor(work: WorkSeg): HirEditor {
  const shared = makeSharedBuilder(work);
  return {
    ...shared,
    letStmt: (binding, init = asExprId(NO_NODE), varKind = VAR_LET) => emitUnary(work, HK_LET, NO_TYPE, init, binding, varKind),
    blockExpr: (typeId, stmts, result) => emitHeadSlice(work, HK_BLOCK_EXPR, typeId, result, stmts),
    loopStmt: (condOr0, updateOr0, body, label = NO_STR, loopOriginFlags = 0) =>
      emitStruct(work, HK_LOOP, NO_TYPE, label, [condOr0, updateOr0, body], loopOriginFlags),
    localGet: (typeId, binding) => emitScalar1(work, HK_LOCAL_GET, typeId, binding),
    localSet: (typeId, binding, value) => emitUnary(work, HK_LOCAL_SET, typeId, value, binding),
    globalGet: (typeId, defRef, flags = 0) => emitScalar1(work, HK_GLOBAL_GET, typeId, defRef, 0, flags),
    globalSet: (typeId, defRef, value, flags = 0) => emitUnary(work, HK_GLOBAL_SET, typeId, value, defRef, flags),
    captureGet: (typeId, captureSlot, binding = NO_BIND) => emitScalar1(work, HK_CAPTURE_GET, typeId, captureSlot, binding),
    propSet: (typeId, obj, propStr, value, targetType = NO_TYPE, flags = 0) =>
      emitStruct(work, HK_PROP_SET, typeId, propStr, [obj, value, targetType], flags),
    elemSet: (typeId, obj, index, value, targetType = NO_TYPE, flags = 0) =>
      emitStruct(work, HK_ELEM_SET, typeId, obj, [index, value, targetType], flags),
    tupleLit: (typeId, elems) => emitSlice(work, HK_TUPLE_LIT, typeId, elems),
    strJoin: (typeId, parts) => emitSlice(work, HK_STR_JOIN, typeId, parts),
    convert: (typeId, kind, expr) => emitUnary(work, HK_CONVERT, typeId, expr, kind),
    callDirect: (typeId, targetDef, args, targs = []) => emitCall(work, HK_CALL_DIRECT, typeId, targetDef, args, targs),
    callDirectThis: (typeId, targetDef, receiver, args, targs = []) =>
      emitCall(work, HK_CALL_DIRECT, typeId, targetDef, [receiver, ...Array.from(args)], targs, FLAG_CALL_THIS),
    callMethod: (typeId, receiver, memberOrDef, args, targs = []) =>
      emitCallRecv(work, HK_CALL_METHOD, typeId, receiver, memberOrDef, args, targs),
    callClosure: (typeId, callee, args, targs = []) => emitCall(work, HK_CALL_CLOSURE, typeId, callee, args, targs),
    callSuper: (typeId, receiver, superDef, args, targs = []) =>
      emitCallRecv(work, HK_CALL_SUPER, typeId, receiver, superDef, args, targs),
    newDirect: (typeId, classDef, args, targs = []) => emitCall(work, HK_NEW_DIRECT, typeId, classDef, args, targs),
    intrinsic: (typeId, intrinsicId, args, targs = []) => emitCall(work, HK_INTRINSIC, typeId, intrinsicId, args, targs),
    closure: (typeId, funcDef, captures) => emitHeadSlice(work, HK_CLOSURE, typeId, funcDef, captures),
    boxNew: (typeId, initExpr) => emitUnary(work, HK_BOX_NEW, typeId, initExpr),
    boxGet: (typeId, boxExpr, flags = 0) => emitUnary(work, HK_BOX_GET, typeId, boxExpr, 0, flags),
    boxSet: (typeId, boxExpr, valExpr, flags = 0) => emitBinary(work, HK_BOX_SET, typeId, boxExpr, valExpr, flags),
    instanceofClass: (typeId, expr, classDef) => emitUnary(work, HK_INSTANCEOF, typeId, expr, classDef),
  };
}
