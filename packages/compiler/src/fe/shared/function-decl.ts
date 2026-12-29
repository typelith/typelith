// Function declaration registration shared by parameter desugaring and closure conversion.
import { NO_NODE, NO_TYPE, asBindingId, asDefRef, type DefRef, type NodeId, type LocalTypeId } from "../../hir/ids.ts";
import { readHeadSliceAt, readHeadSliceLen } from "../../hir/tree/ops.ts";
import { TK_ARROW_FN, TK_FN_EXPR, TK_IDENT, FLAG_FN_ASYNC, FLAG_FN_GENERATOR, FLAG_FN_PROTOTYPE } from "../../hir/schema.ts";
import { DECL_FLAG_ANONYMOUS, DECL_FUNC, defRefIndex, isLocalDefRef, type WorkSeg, DECL_FLAG_ASYNC, DECL_FLAG_FN_PROTOTYPE, DECL_FLAG_GENERATOR } from "../../hir/tree/segment.ts";
import { TypeTable, type FuncParamInput } from "../../hir/types/types.ts";

interface DeclPathCursor {
  readonly occupied: Set<string>;
  readonly nextSeqByStem: Map<string, number>;
  scannedCount: number;
}

const declPathCursors = new WeakMap<WorkSeg, DeclPathCursor>(); // detour-ok: per-WorkSeg incremental declPath set and sequence cursor

function cursorOf(work: WorkSeg): DeclPathCursor {
  let state = declPathCursors.get(work);
  if (state === undefined) {
    state = {
      occupied: new Set<string>(), // detour-ok: O(1) occupied declPath set replacing O(F * D) rescan
      nextSeqByStem: new Map<string, number>(), // detour-ok: O(1) monotonic synth declPath sequence cursor per lexical stem
      scannedCount: 0,
    };
    declPathCursors.set(work, state);
  }
  while (state.scannedCount < work.declCount) {
    state.occupied.add(work.getDecl(state.scannedCount++).declPath);
  }
  return state;
}

/** Whether a declaration of the module, the user's or a pass's, has this path. */
export function declPathTaken(work: WorkSeg, path: string): boolean {
  return cursorOf(work).occupied.has(path);
}

/** The first of `<stem>0`, `<stem>1`, … that no declaration of the module has: the path of a declaration a pass adds. */
export function synthDeclPath(work: WorkSeg, stem: string): string {
  const cursor = cursorOf(work);
  let seq = cursor.nextSeqByStem.get(stem) ?? 0;
  while (cursor.occupied.has(`${stem}${seq}`)) seq++;
  cursor.nextSeqByStem.set(stem, seq + 1);
  return `${stem}${seq}`;
}

export function ensureFunctionDecl(work: WorkSeg, typeTable: TypeTable, fnNode: NodeId, outerPrefix: string): DefRef {
  const rawDef = work.slotA(fnNode);
  if (rawDef > 0) {
    const ref = asDefRef(rawDef);
    if (isLocalDefRef(ref) && defRefIndex(ref) < work.declCount) {
      return ref;
    }
  }

  const kind = work.kindOf(fnNode);
  const tag = kind === TK_ARROW_FN ? "arrow" : kind === TK_FN_EXPR ? "fnexpr" : "localfn";
  // Allocate within the lexical owner, independently of unrelated declarations.
  const prefix = outerPrefix === "" ? "" : `${outerPrefix}.`;
  const declPath = synthDeclPath(work, `${prefix}$${tag}`);

  let fnTy = work.typeOf(fnNode);
  if (fnTy === NO_TYPE) {
    const params: FuncParamInput<LocalTypeId>[] = [];
    const sliceLen = readHeadSliceLen(work, fnNode);
    for (let i = 1; i < sliceLen; i++) {
      const pNode = readHeadSliceAt(work, fnNode, i);
      if (work.is(pNode, TK_IDENT)) {
        const pBind = asBindingId(work.slotA(pNode));
        const bRec = work.getBind(pBind);
        params.push({ name: bRec.name, type: bRec.typeId === NO_TYPE ? typeTable.internUnknown() : bRec.typeId });
      }
    }
    fnTy = typeTable.internFunc([{ params, returnType: typeTable.internUnknown() }]);
  }

  const nodeFlags = work.flagsOf(fnNode); // FLAG_FN_ASYNC / FLAG_FN_GENERATOR / FLAG_FN_PROTOTYPE -> the declaration's flags
  // A function value without a declaration from the checker is anonymous (lithEmitTir declares named ones by namedEvaluationName): name "", DECL_FLAG_ANONYMOUS.
  const declFlags = DECL_FLAG_ANONYMOUS |
    ((nodeFlags & FLAG_FN_ASYNC) !== 0 ? DECL_FLAG_ASYNC : 0) | ((nodeFlags & FLAG_FN_GENERATOR) !== 0 ? DECL_FLAG_GENERATOR : 0) |
    ((nodeFlags & FLAG_FN_PROTOTYPE) !== 0 ? DECL_FLAG_FN_PROTOTYPE : 0);
  const cursor = cursorOf(work);
  const defRef = work.addDecl(declPath, "", DECL_FUNC, fnTy, declFlags, NO_NODE);
  cursor.occupied.add(declPath);
  cursor.scannedCount = work.declCount;
  work.setSlotA(fnNode, defRef as number);
  return defRef;
}
