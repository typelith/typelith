// A `with` converter is moved out of its call site into a generated module-level function, so it may
// only mention bindings that are visible from the module: its own parameters and locals, imports and declarations
// (functions, classes, module globals), and variables declared in module scope. Anything else would dangle.
import { NO_NODE, asBindingId, asNodeId, type NodeId } from "../../../../hir/ids.ts";
import { forEachChild, readHeadSliceAt, readHeadSliceLen, readSliceAt, readSliceLen, readStructSlot } from "../../../../hir/tree/ops.ts";
import {
  HK_CATCH, HK_THIS, TK_ARROW_FN, TK_CLASS_DECL, TK_CLASS_EXPR, TK_FN_EXPR, TK_FUNC_DECL, TK_IDENT, TK_PAT_ARRAY, TK_PAT_ASSIGN, TK_PAT_ELEM,
  TK_PAT_OBJECT, TK_PAT_PROP, TK_SUPER_PROP, TK_VAR_STMT,
} from "../../../../hir/schema.ts";
import { BIND_CLASS, BIND_FUNC, BIND_IMPORT, DECL_GLOBAL, defRefIndex, isLocalDefRef, type WorkSeg } from "../../../../hir/tree/segment.ts";
import { asDefRef } from "../../../../hir/ids.ts";

const isFunction = (w: WorkSeg, n: NodeId) => w.is(n, TK_ARROW_FN) || w.is(n, TK_FN_EXPR) || w.is(n, TK_FUNC_DECL);

// The bindings a declaration target (identifier or destructuring pattern) introduces.
function targets(w: WorkSeg, node: NodeId, out: Set<number>): void {
  if (node === NO_NODE) return;
  if (w.is(node, TK_IDENT)) out.add(w.slotA(node));
  else if (w.is(node, TK_PAT_OBJECT) || w.is(node, TK_PAT_ARRAY)) {
    for (let i = 0; i < readSliceLen(w, node); i++) targets(w, readSliceAt(w, node, i), out);
  } else if (w.is(node, TK_PAT_PROP)) targets(w, asNodeId(readStructSlot(w, node, 0)), out);
  else if (w.is(node, TK_PAT_ELEM) || w.is(node, TK_PAT_ASSIGN)) targets(w, asNodeId(w.slotA(node)), out);
}

// Binding IDs are unique within the module. Nested scopes inside the converter move with it.
function declared(w: WorkSeg, root: NodeId, out: Set<number>, nodes: Set<NodeId>): void {
  const visit = (n: NodeId) => {
    if (n === NO_NODE) return;
    nodes.add(n);
    if (w.is(n, TK_VAR_STMT)) targets(w, asNodeId(w.slotA(n)), out);
    else if (w.is(n, HK_CATCH)) {
      if (w.slotA(n) !== 0) out.add(w.slotA(n));
      targets(w, asNodeId(readStructSlot(w, n, 0)), out);
    } else if (isFunction(w, n)) {
      for (let i = 1; i < readHeadSliceLen(w, n); i++) targets(w, readHeadSliceAt(w, n, i), out);
    }
    forEachChild(w, n, visit);
  };
  visit(root);
}

/** What `fn` takes from the function around it (`local variable 'k'`, `'this'`), or undefined when it takes nothing. */
export function captured(w: WorkSeg, fn: NodeId): string | undefined {
  const inside = new Set<number>(), insideNodes = new Set<NodeId>();
  declared(w, fn, inside, insideNodes);
  let moduleScope: Set<number> | undefined, nested: Set<number> | undefined;
  // A function or class declared inside another function is a local of it, like any variable.
  const localDeclaration = (ref: number): boolean => {
    if (nested === undefined) {
      nested = new Set();
      const roots = new Set(Array.from({ length: w.rootCount() }, (_, i) => w.rootAt(i)));
      for (let i = 1; i < w.nodeCount; i++) {
        const node = asNodeId(i);
        if ((w.is(node, TK_FUNC_DECL) || w.is(node, TK_CLASS_DECL)) && !roots.has(node) && !insideNodes.has(node)) nested.add(w.slotA(node));
      }
    }
    return nested.has(ref);
  };
  const visible = (id: number): boolean => {
    if (inside.has(id)) return true;
    const rec = w.getBind(asBindingId(id));
    const kind = rec.kindAndFlags & 0xff;
    if (kind === BIND_IMPORT) return true;
    if (kind === BIND_FUNC || kind === BIND_CLASS) return !localDeclaration(rec.ownerOrDef);
    if (rec.ownerOrDef > 0) {
      const ref = asDefRef(rec.ownerOrDef);
      if (isLocalDefRef(ref) && w.getDecl(defRefIndex(ref)).kind === DECL_GLOBAL) return true;
    }
    if (moduleScope === undefined) {
      moduleScope = new Set<number>();
      for (let i = 0; i < w.rootCount(); i++) {
        const root = w.rootAt(i);
        if (w.is(root, TK_VAR_STMT)) targets(w, asNodeId(w.slotA(root)), moduleScope);
      }
    }
    return moduleScope.has(id);
  };
  let found: string | undefined;
  // `outer`: `this` here is that of the place `fn` is written. An arrow function has none of its own.
  const scan = (n: NodeId, outer: boolean): void => {
    if (found !== undefined || n === NO_NODE) return;
    if (w.is(n, TK_IDENT) && !visible(w.slotA(n))) {
      found = `local variable '${w.getBind(asBindingId(w.slotA(n))).name}'`;
      return;
    }
    if (outer && (w.is(n, HK_THIS) || w.is(n, TK_SUPER_PROP))) {
      found = w.is(n, HK_THIS) ? "'this'" : "'super'";
      return;
    }
    const inner = outer && !w.is(n, TK_FN_EXPR) && !w.is(n, TK_FUNC_DECL) && !w.is(n, TK_CLASS_DECL) && !w.is(n, TK_CLASS_EXPR);
    forEachChild(w, n, child => scan(child, inner));
  };
  scan(fn, true);
  return found;
}
