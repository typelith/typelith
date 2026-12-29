import { inferExprType, withNodeOrigin, type HirEditor, type TirNodeBuilder } from "../../hir/tree/ops.ts";
import { FLAG_PURE_CALL, CONV_WIDEN, HK_CONVERT, HK_ELEM, HK_LIT_BIGINT, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR,
  HK_LIT_UNDEF, HK_LOCAL_GET, HK_PROP, TK_IDENT, TK_PAT_ASSIGN, TK_PRIVATE_NAME, TK_SUPER_PROP, VAR_CONST } from "../../hir/schema.ts";
import { asBindingId, asDefRef, asExprId, NO_NODE, type NodeId, type StmtId, type ExprId, type LocalTypeId } from "../../hir/ids.ts";
import type { TirEditor } from "../../hir/macro/macro-api.ts";
import { DECL_FLAG_NO_SIDE_EFFECTS, BIND_CLASS, BIND_CONST, BIND_FUNC, BIND_TEMP, BIND_IMPORT, BIND_FLAG_MUTATED, BIND_FLAG_TDZ, IMP_CLASS, defRefIndex, isImportDefRef, type ReadableSeg, type WorkSeg } from "../../hir/tree/segment.ts";

// TIR has no block expression. Parameters are initialized in order outside
// the exception handler or callback introduced by the specializer.
export function prepareRuntimeArguments(
  work: WorkSeg, ed: TirEditor, result: LocalTypeId, args: readonly ExprId[],
  build: (read: (index: number) => ExprId) => ExprId,
): ExprId {
  const params = args.map((arg, i) => ({ name: "arg" + i, type: work.typeOf(arg) }));
  const type = work.types.internFunc([{ params, returnType: result }]);
  const fn = ed.closure(type, params.map(p => p.name), build);
  return ed.call(result, fn, args);
}

// Only representation widening is transparent. In particular, a checked
// assertion may fail even when the value below it is a constant.
export function skipWiden(seg: ReadableSeg, id: ExprId): ExprId {
  while (id !== NO_NODE && seg.kindOf(id) === HK_CONVERT && seg.slotB(id) === CONV_WIDEN) id = asExprId(seg.slotA(id));
  return id;
}

function bindingFlags(seg: ReadableSeg, id: ExprId): number {
  if (seg.kindOf(id) !== TK_IDENT && seg.kindOf(id) !== HK_LOCAL_GET) return 0;
  const b = seg.slotA(id);
  return b > 0 && b <= seg.bindCount ? seg.getBind(asBindingId(b)).kindAndFlags : 0;
}

function literal(k: number): boolean {
  return k === HK_LIT_NUM || k === HK_LIT_BIGINT || k === HK_LIT_STR ||
    k === HK_LIT_BOOL || k === HK_LIT_NULL || k === HK_LIT_UNDEF;
}

// Source bindings may still get a TDZ check in T6. Lowering temps
// are private and their producer dominates their uses.
export function isEffectFreeToDrop(seg: ReadableSeg, expr: ExprId): boolean {
  const id = skipWiden(seg, expr);
  return literal(seg.kindOf(id)) || (bindingFlags(seg, id) & (0xff | BIND_FLAG_TDZ)) === BIND_TEMP;
}

export function isValueStableAcrossEffects(seg: ReadableSeg, expr: ExprId): boolean {
  const id = skipWiden(seg, expr);
  if (literal(seg.kindOf(id))) return true;
  const flags = bindingFlags(seg, id), kind = flags & 0xff;
  return !(flags & BIND_FLAG_MUTATED) &&
    (kind === BIND_CONST || kind === BIND_CLASS || kind === BIND_FUNC || kind === BIND_TEMP);
}

// T6 writes a const as HK_LOCAL_GET only when no read of it can precede its initialization (else it is boxed and flagged), and
// a read at the declared type needs no checked conversion in M1.
function isInitializedConst(seg: ReadableSeg, id: ExprId): boolean {
  return seg.kindOf(id) === HK_LOCAL_GET && (bindingFlags(seg, id) & (0xff | BIND_FLAG_TDZ)) === BIND_CONST &&
    seg.getBind(asBindingId(seg.slotA(id))).typeId === seg.typeOf(id);
}

// Moving the first read also requires absence of exceptions.
export function canDelayRead(seg: ReadableSeg, expr: ExprId): boolean {
  return (isEffectFreeToDrop(seg, expr) || isInitializedConst(seg, skipWiden(seg, expr))) && isValueStableAcrossEffects(seg, expr);
}

export function snapshotValue(seg: ReadableSeg, expr: ExprId, store: (value: ExprId) => ExprId): ExprId {
  return canDelayRead(seg, expr) ? expr : store(expr);
}

// Class-qualified static accesses must remain visible to T6.
export function isClassQualifier(work: WorkSeg, value: ExprId): boolean {
  if (work.kindOf(value) !== TK_IDENT) return false;
  const bindId = asBindingId(work.slotA(value));
  if ((bindId as number) <= 0 || (bindId as number) > work.bindCount) return false;
  const b = work.getBind(bindId);
  const kind = b.kindAndFlags & 0xff;
  if (kind === BIND_CLASS) return true;
  if (kind !== BIND_IMPORT || b.ownerOrDef <= 0) return false;
  const ref = asDefRef(b.ownerOrDef);
  return isImportDefRef(ref) && work.getImport(defRefIndex(ref)).kind === IMP_CLASS;
}

// Save only reference components. Keep the original target as the
// structured reference, including private/super and static-data flags.
export function snapshotLValueRef(
  ed: HirEditor, tb: TirNodeBuilder, target: NodeId, setup: StmtId[],
  visit: (id: NodeId) => NodeId, counter: { next: number },
): void {
  const w = ed.work;
  if (target === NO_NODE) return;
  while (w.kindOf(target) === TK_PAT_ASSIGN) target = asExprId(w.slotA(target));
  const k = w.kindOf(target);
  if (k !== HK_PROP && k !== HK_ELEM && k !== TK_PRIVATE_NAME && k !== TK_SUPER_PROP) return;
  const save = (raw: number, receiver: boolean) => {
    const value = asExprId(visit(asExprId(raw)));
    if (receiver && k !== HK_ELEM && isClassQualifier(w, value)) return value;
    return snapshotValue(w, value, expr => withNodeOrigin(w, expr, () => {
      const temp = w.allocTemp("ref", counter.next++, inferExprType(w, expr));
      setup.push(ed.letStmt(temp.bind, expr, VAR_CONST));
      return tb.ident(temp.typeId, temp.bind, temp.nameStr);
    }));
  };
  if (w.slotA(target)) w.setSlotA(target, save(w.slotA(target), true));
  if (k === HK_ELEM) w.setSlotB(target, save(w.slotB(target), false));
}

// The supported targets and their saved components have no extra storage.
export function copySavedReference(w: WorkSeg, id: NodeId): NodeId {
  const k = w.kindOf(id);
  if (!k) throw new Error("missing reference component");
  const a = w.slotA(id), b = w.slotB(id);
  const child = k === HK_ELEM || k === HK_PROP || k === TK_PRIVATE_NAME || k === TK_SUPER_PROP || k === HK_CONVERT;
  return withNodeOrigin(w, id, () => w.allocNode(k, w.flagsOf(id), w.typeOf(id),
    child && a ? copySavedReference(w, asExprId(a)) : a, k === HK_ELEM ? copySavedReference(w, asExprId(b)) : b));
}

// The annotation permits dropping the invocation (including any throw from
// its body). Evaluating the receiver, callee and arguments is a separate proof.
export function trustedInvocation(flags: number, declFlags = 0): boolean {
  return !!((flags & FLAG_PURE_CALL) || (declFlags & DECL_FLAG_NO_SIDE_EFFECTS));
}
