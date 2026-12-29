// An existing module may contribute only direct literal writes. Compare the
// remaining program after lowering, so local folded reads in init count too.
import { asLocalTypeId, asNodeId, type NodeId } from "../../hir/ids.ts";
import { readGlobalSetDef, readGlobalSetValue, readLitBool, readLitNum, readLitStr } from "../../hir/tree/ops.ts";
import { HK_EXPR_STMT, HK_GLOBAL_SET, HK_LIT_BOOL, HK_LIT_NUM, HK_LIT_STR } from "../../hir/schema.ts";
import { DECL_FLAG_HIDDEN, DECL_GLOBAL, TreeSeg, defRefIndex, isLocalDefRef, type ReadableSeg } from "../../hir/tree/segment.ts";
import { initDefKey } from "../../emit/runtime/m5-program-units.ts";
import { FK_INIT, type MirModule } from "../../mir/ir/body.ts";
import { mirFuncDigest, type MirCanonicalKeys } from "../../mir/analysis/body-hash.ts";
import { instantiateModuleDev, lowerModuleMir1 } from "../../mir/pipeline/dev-pipeline.ts";
import type { ProgramView } from "../../mir/ir/program-view.ts";

export function canonicalKeys(seg: ReadableSeg, mir: MirModule): MirCanonicalKeys {
  return {
    type: id => seg.types.canonKeyOf(asLocalTypeId(id)),
    str: id => mir.string(id),
    def: idx => mir.def(idx),
  };
}

function literals(seg: TreeSeg) {
  const writes = new Map<string, { root: NodeId; value: number | boolean | string; mark: boolean }>();
  for (const raw of seg.roots) {
    const root = asNodeId(raw);
    if (seg.kindOf(root) !== HK_EXPR_STMT) continue;
    const expr = asNodeId(seg.slotA(root));
    if (seg.kindOf(expr) !== HK_GLOBAL_SET) continue;
    const set = seg.at(expr, HK_GLOBAL_SET);
    const ref = readGlobalSetDef(seg, set);
    if (!isLocalDefRef(ref)) continue;
    const decl = seg.getDecl(defRefIndex(ref));
    const n = readGlobalSetValue(seg, set);
    // t6 records literalInit only for an unmutated const. A literal RHS
    // alone would also match mutable application state and static fields.
    // A hidden slot is the front end's own: that a class is declared (t6-classes.ts).
    const mark = (decl.flags & DECL_FLAG_HIDDEN) !== 0;
    if (decl.kind !== DECL_GLOBAL || (decl.literalInit !== n && !mark)) continue;
    const key = seg.resolveDefKey(ref);
    switch (seg.kindOf(n)) {
      case HK_LIT_NUM: writes.set(key, { root, value: readLitNum(seg, seg.at(n, HK_LIT_NUM)), mark }); break;
      case HK_LIT_STR: writes.set(key, { root, value: readLitStr(seg, seg.at(n, HK_LIT_STR)), mark }); break;
      case HK_LIT_BOOL: writes.set(key, { root, value: readLitBool(seg, seg.at(n, HK_LIT_BOOL)), mark }); break;
    }
  }
  return writes;
}

export function constantPatch(view: ProgramView, old: ReadableSeg, next: ReadableSeg) {
  if (!(old instanceof TreeSeg && next instanceof TreeSeg)) return;
  const before = literals(old), after = literals(next);
  const globals: string[] = [];
  const prior = new Set<NodeId>(), changed = new Set<NodeId>();
  for (const [key, write] of after) {
    const prev = before.get(key);
    // Nothing that ran has seen the slot of an added class: writing it now is all its declaration does.
    if (!prev && write.mark) changed.add(write.root);
    if (!prev || typeof prev.value !== typeof write.value || Object.is(prev.value, write.value)) continue;
    globals.push(key);
    prior.add(prev.root);
    changed.add(write.root);
  }
  for (const [key, write] of before) if (write.mark && !after.has(key)) prior.add(write.root);
  if (!changed.size && !prior.size) return;
  const selection = new Set([initDefKey(next.moduleKey)]);
  const residual = (seg: TreeSeg, omit: Set<NodeId>) => {
    const roots = Array.from(seg.roots, asNodeId).filter(n => !omit.has(n));
    const mod = lowerModuleMir1(seg.withRoots(roots), view, selection);
    const fn = mod.funcs[0];
    if (mod.funcs.length !== 1 || fn?.kind !== FK_INIT) return;
    return mirFuncDigest(fn, canonicalKeys(seg, mod));
  };
  const hash = residual(old, prior);
  if (!hash || hash !== residual(next, changed)) return;
  const mod = lowerModuleMir1(next.withRoots([...changed]), view, selection);
  const [inst] = instantiateModuleDev(view, mod);
  if (inst?.func.kind === FK_INIT && mod.funcs.length === 1) return { inst, globals };
  return undefined;
}
