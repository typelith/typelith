// Structural pre-scan of m1-lower-hir (reads only the HIR segment of this module, not the whole program):
//   - the parameters of each function (the front end's SEC_PARAMS / TreeSeg.declParamsOf);
//   - which function declarations are module top level (DECL_FLAG_TOPLEVEL in SEC_DECLS; without captures they emit a .rodata static closure);
//   - the globals of the module accessed with the TDZ flag;
//   - findEhSharedLocals: locals written inside a try and possibly live at the handler entry.
// Everything is decided by HIR structure (node kinds, declaration flags, DefRef), never by name.

import { asBindingId, asDefRef, asNodeId, makeDefKey, type NodeId } from "../../hir/ids.ts";
import { forEachChild, readCallArgAt, readCallArgCount, readLitStr, readLetBinding, readLetInit, readLocalGetBinding, readLocalSetBinding } from "../../hir/tree/ops.ts";
import {
  FLAG_TDZ_CHECK, HK_CALL_DIRECT, HK_BOX_GET, HK_LIT_STR, HK_AWAIT, HK_CAPTURE_GET, HK_CATCH, HK_GLOBAL_GET, HK_GLOBAL_SET, HK_LET, HK_LOCAL_GET, HK_LOCAL_SET, HK_LOOP,
  HK_SUPER_CTOR, HK_THIS, HK_TRY, HK_RETURN,
} from "../../hir/schema.ts";
import { DECL_CTOR, DECL_FUNC, type ReadableSeg, DECL_FLAG_TOPLEVEL } from "../../hir/tree/segment.ts";
import type { TypeTable } from "../../hir/types/types.ts";
import { MTY_UNKNOWN } from "../ir/ops.ts";
import { MirIce } from "../verification/ice.ts";
import { funcSigOf } from "../ir/type-class.ts";

// A successful super() can replace the receiver. Binding IDs are positive
// and switch temporaries start at -2, leaving -1 for the constructor's this.
export const CTOR_RECEIVER = -1;

/** Parameters: BindingIds by position. */
export type ParamList = readonly number[];

export interface ModuleScan {
  readonly arrayCtor?: string | undefined;
  readonly calls?: ReadonlyMap<number, string> | undefined;
  readonly noValueReturn: ReadonlySet<string>;
  readonly asyncInit: boolean;
  /** Declaration index -> parameter bindings. */
  readonly params: ReadonlyMap<number, ParamList>;
  /** Declaration indices of module-level function declarations (DECL_FUNC with DECL_FLAG_TOPLEVEL in SEC_DECLS). */
  readonly topLevelFuncs: ReadonlySet<number>;
  /** Globals this module accesses with FLAG_TDZ_CHECK (DefKey, not canonicalized). */
  readonly tdzGlobals: ReadonlySet<string>;
}

export function walk(seg: ReadableSeg, root: NodeId, fn: (n: NodeId) => void): void {
  if (root === 0) return;
  const stack: NodeId[] = [root];
  while (stack.length > 0) {
    const n = stack.pop()!;
    fn(n);
    forEachChild(seg, n, (c) => stack.push(c));
  }
}

/** Closure conversion records both the actual environment slot and the binding. */
export function captureSlots(seg: ReadableSeg, roots: readonly NodeId[], tdzGet: string | undefined,
  describeBox: (bind: number, name: string) => void): Map<number, number> {
  const slots = new Map<number, number>();
  for (const root of roots) walk(seg, root, n => {
    if (seg.kindOf(n) === HK_CAPTURE_GET && seg.slotB(n) > 0) slots.set(seg.slotB(n), seg.slotA(n));
    // t6 passes the original source name to the checked read. The box's
    // storage name is synthetic and is not a reversible encoding.
    if (!tdzGet || seg.kindOf(n) !== HK_CALL_DIRECT || readCallArgCount(seg, n) !== 2 ||
        seg.resolveDefKey(asDefRef(seg.slotA(n))) !== tdzGet) return;
    const get = readCallArgAt(seg, n, 0), name = readCallArgAt(seg, n, 1);
    if (seg.kindOf(get) !== HK_BOX_GET || seg.kindOf(name) !== HK_LIT_STR) return;
    const box = asNodeId(seg.slotA(get));
    const id = seg.kindOf(box) === HK_CAPTURE_GET ? seg.slotB(box) :
      seg.kindOf(box) === HK_LOCAL_GET ? readLocalGetBinding(seg, seg.at(box, HK_LOCAL_GET)) : 0;
    if (id > 0) describeBox(id, readLitStr(seg, seg.at(name, HK_LIT_STR)));
  });
  return slots;
}

/**
 * Whether a function body uses `this` / `super`: does the body (including capture lists handed to arrow functions) contain HK_THIS? The
 * receiver of `super.m()` / `super(…)` is HK_THIS too.
 */
export function bodyUsesThis(seg: ReadableSeg, root: NodeId): boolean {
  let found = false;
  walk(seg, root, (n) => {
    if (seg.kindOf(n) === HK_THIS) found = true;
  });
  return found;
}

/** The structured parameter table of a HIR segment (SEC_PARAMS; TreeSeg has it, hand-written test segments may not). */
export interface ParamsSeg extends ReadableSeg {
  declParamsOf?(declIndex: number): readonly number[] | undefined;
}

export function scanModule(seg: ParamsSeg, types: TypeTable): ModuleScan {
  const tdzGlobals = new Set<string>();
  let asyncInit = false;
  const visitAll = (root: NodeId, moduleBody = false): void => walk(seg, root, (n) => {
    const k = seg.kindOf(n);
    if (moduleBody && k === HK_AWAIT) asyncInit = true;
    if ((k === HK_GLOBAL_GET || k === HK_GLOBAL_SET) && (seg.flagsOf(n) & FLAG_TDZ_CHECK) !== 0) {
      const ref = k === HK_GLOBAL_GET ? seg.slotA(n) : seg.slotB(n);
      tdzGlobals.add(seg.resolveDefKey(asDefRef(ref)));
    }
  });
  for (let i = 0; i < seg.declCount; i++) {
    visitAll(seg.getDecl(i).parameterInit);
    visitAll(seg.getDecl(i).bodyNode);
  }
  for (let i = 0; i < seg.roots.length; i++) visitAll(asNodeId(seg.roots[i]!), true);

  // Parameters: the front end's structured parameter table (closure / arrow functions, temporary names of destructured, defaulted and rest parameters), in position order
  const params = new Map<number, ParamList>();
  for (let i = 0; i < seg.declCount; i++) {
    const decl = seg.getDecl(i);
    if (decl.bodyNode === 0) continue;
    const list = seg.declParamsOf?.(i);
    if (list === undefined) throw new MirIce(seg.moduleKey, seg.posOf(decl.bodyNode), `HIR segment has no parameter list (SEC_PARAMS) for ${makeDefKey(seg.moduleKey, decl.declPath)}`);
    const n = funcSigOf(types, decl.typeId as number)?.params.length ?? list.length;
    if (n !== list.length) throw new MirIce(seg.moduleKey, seg.posOf(decl.bodyNode), `${makeDefKey(seg.moduleKey, decl.declPath)}: ${list.length} parameters in SEC_PARAMS, ${n} in its signature`);
    params.set(i, list.map((b) => b as number));
  }

  const noValueReturn = new Set<string>();
  const topLevelFuncs = new Set<number>();
  for (let i = 0; i < seg.declCount; i++) {
    const decl = seg.getDecl(i);
    // Keep local allocation identity visible to type flow and escape analysis.
    // The caller must check this fact for every constructor in the base chain.
    if (decl.kind === DECL_CTOR && decl.bodyNode !== 0) {
      let replaces = false;
      const check = (n: NodeId): void => {
        if (seg.kindOf(n) === HK_RETURN && seg.slotA(n) !== 0) replaces = true;
        // Each of several super(...) works on an object of its own (t6-classes)
        if (seg.kindOf(n) === HK_SUPER_CTOR && seg.kindOf(asNodeId(seg.slotA(n))) !== HK_THIS) replaces = true;
      };
      walk(seg, decl.bodyNode, check);
      walk(seg, decl.parameterInit, check);
      if (!replaces) noValueReturn.add(makeDefKey(seg.moduleKey, decl.declPath));
    }
    if (decl.kind === DECL_FUNC && (decl.flags & DECL_FLAG_TOPLEVEL) !== 0) topLevelFuncs.add(i);
  }
  return { noValueReturn, asyncInit, params, topLevelFuncs, tdzGlobals };
}

/**
 * findEhSharedLocals: for each HK_TRY in the body, the locals written in the try block (also the catch block if there is a finally) and
 * read outside the try subtree; if the try is in a loop of the function, every written local counts (the next round reads before the try). Conservative.
 */
export function findEhSharedLocals(seg: ReadableSeg, roots: readonly NodeId[], receiverType?: number): Map<number, number> {
  interface TryInfo { readonly tryBlock: NodeId; readonly catchBlock: NodeId; readonly hasFinally: boolean; readonly inLoop: boolean }
  const tries: TryInfo[] = [];
  const uninitialized = new Set<number>();
  const reads = new Map<number, NodeId[]>();
  const visit = (n: NodeId, loopDepth: number): void => {
    const k = seg.kindOf(n);
    if (k === HK_LOCAL_GET) {
      const b = readLocalGetBinding(seg, seg.at(n, HK_LOCAL_GET)) as number;
      const list = reads.get(b) ?? [];
      list.push(n);
      reads.set(b, list);
    } else if (k === HK_LET) {
      const decl = seg.at(n, HK_LET);
      if (readLetInit(seg, decl) === 0) uninitialized.add(readLetBinding(seg, decl));
    } else if (k === HK_TRY) {
      const cat = seg.extra[seg.slotB(n)]!;
      const fin = seg.extra[seg.slotB(n) + 1]!;
      const catchBlock = cat !== 0 && seg.kindOf(asNodeId(cat)) === HK_CATCH ? asNodeId(seg.extra[seg.slotB(asNodeId(cat)) + 1]!) : asNodeId(0);
      tries.push({ tryBlock: asNodeId(seg.slotA(n)), catchBlock, hasFinally: fin !== 0, inLoop: loopDepth > 0 });
    }
    const inner = k === HK_LOOP ? loopDepth + 1 : loopDepth;
    forEachChild(seg, n, (c) => visit(c, inner));
  };
  for (const r of roots) if (r !== 0) visit(r, 0);
  const out = new Map<number, number>();
  if (tries.length === 0) return out;
  // An exception handler is a separate SSA entry. It may observe this
  // even if the constructor only returns it implicitly after the catch.
  if (receiverType !== undefined) out.set(CTOR_RECEIVER, receiverType);
  for (const t of tries) {
    const inTry = new Set<NodeId>();
    walk(seg, t.tryBlock, (x) => inTry.add(x));
    const written = new Set<number>();
    const collect = (root: NodeId): void => walk(seg, root, (x) => {
      const k = seg.kindOf(x);
      if (k === HK_LOCAL_SET) written.add(readLocalSetBinding(seg, seg.at(x, HK_LOCAL_SET)) as number);
      else if (k === HK_LET) written.add(readLetBinding(seg, seg.at(x, HK_LET)) as number);
    });
    collect(t.tryBlock);
    if (t.hasFinally && t.catchBlock !== 0) collect(t.catchBlock);
    for (const b of written) {
      if (t.inLoop || (reads.get(b) ?? []).some((r) => !inTry.has(r))) {
        out.set(b, uninitialized.has(b) ? MTY_UNKNOWN : seg.getBind(asBindingId(b)).typeId);
      }
    }
  }
  return out;
}
