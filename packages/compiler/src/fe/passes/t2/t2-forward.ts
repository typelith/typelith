// Functions that stand for a macro of a macro file, because the caller has what the macro needs:
//
//   export function dlopen(path: string, defs?: unknown): unknown { return macro(path, defs); }      only a macro
//   if (atCaller) return macro<T>(text); …                                                           one with an implementation (lith:macro)
//   constructor(definition: D, fn: F, slot = callbackSlot(definition, fn)) { … }                     a default value that is one
//   evaluate<T>(code: string): T { return macro<T>(this, code); }                                    a method that is only a macro
//
// The first two are other names of the macro: they hand on every parameter, in order and without default values, so the macro is given the
// call as it is written, a tagged template, a JSX element or a decorator too. For the third the call gets the missing argument. In the
// function itself the macro cannot be expanded: without an implementation it throws there.
import { asBindingId, asDefRef, asExprId, asNodeId, makeDefKey, makeModuleKey, NO_NODE, splitDefKey, type DefKey, type ExprId, type LocalTypeId, type ModuleKey, type NodeId } from "../../../hir/ids.ts";
import type { TirEditor } from "../../../hir/macro/macro-api.ts";
import { ASSERT_AS, HK_BLOCK, HK_IF, HK_RETURN, TK_CALL, TK_FN_EXPR, TK_FUNC_DECL, TK_IDENT, TK_NEW, TK_PAT_ASSIGN, TK_SPREAD, TK_TYPE_ASSERT } from "../../../hir/schema.ts";
import { forEachChild, readCallArgAt, readCallArgCount, readCallTypeArgAt, readCallTypeArgCount, readHeadSliceAt, readHeadSliceLen, readSliceAt, readSliceLen, readStructSlot } from "../../../hir/tree/ops.ts";
import { DECL_CTOR, DECL_FLAG_MACRO_NAME, DECL_FUNC, DECL_METHOD, defRefIndex, isImportDefRef, type ReadableSeg, type WorkSeg } from "../../../hir/tree/segment.ts";
import { TY_TPARAM } from "../../../hir/types/type-tags.ts";
import type { ProgramIndex } from "../../assemble/program.ts";

const AT_CALLER = makeDefKey(makeModuleKey("lith", "macro"), "atCaller");
interface MacroCall { readonly macro: DefKey; readonly args: readonly number[]; readonly typeArgs: readonly number[]; readonly node: NodeId }
export interface Forward {
  readonly module: ModuleKey;
  /** The macro that the function is another name of. */
  readonly name?: DefKey;
  /** The class of a method. Its calls are written as calls of the macro, with the receiver as the first argument. */
  readonly owner?: DefKey;
  /** `return macro(…)` of a function without an implementation. */
  readonly only?: NodeId;
  /** `if (atCaller) …` */
  readonly guard?: NodeId;
  /** The default value of a parameter is this call. */
  readonly defaults: ReadonlyMap<number, MacroCall>;
}

/** The forwarding functions of a program, and for a class its constructor, by the key of the declaration. */
export function forwardsOf(program: ProgramIndex, macroModules: ReadonlySet<ModuleKey>): ReadonlyMap<DefKey, Forward> {
  const found = new Map<DefKey, Forward>();
  // A package can choose its macros in a module between, by a condition: what counts is where the name leads
  const isMacro = (key: DefKey): boolean => macroModules.has(splitDefKey(key).moduleKey);
  for (const [module, seg] of program.segments) {
    let imports = false;
    for (let i = 0; i < seg.importCount && !imports; i++) imports = isMacro(program.importTarget(seg, i));
    if (!imports) continue;
    for (let i = 0; i < seg.declCount; i++) {
      const d = seg.getDecl(i);
      const isName = (d.flags & DECL_FLAG_MACRO_NAME) !== 0;
      if (d.bodyNode === NO_NODE || d.kind !== DECL_CTOR && (d.kind !== DECL_FUNC || d.ownerDecl >= 0) && !(d.kind === DECL_METHOD && isName)) continue;
      const forward = forwardOf(program, seg, module, d.bodyNode, isName, isMacro);
      if (forward === undefined) continue;
      const owner = d.ownerDecl < 0 ? undefined : makeDefKey(module, seg.getDecl(d.ownerDecl).declPath);
      if (d.kind === DECL_METHOD) found.set(makeDefKey(module, d.declPath), { ...forward, owner: owner! });
      else found.set(owner ?? makeDefKey(module, d.declPath), forward);
    }
  }
  return found;
}

/** The import that a name reads, or -1. */
function importOf(seg: ReadableSeg, name: NodeId): number {
  if (!seg.is(name, TK_IDENT)) return -1;
  const bind = seg.slotA(name);
  if (bind < 1 || bind > seg.bindCount) return -1;
  const ref = asDefRef(seg.getBind(asBindingId(bind)).ownerOrDef);
  return isImportDefRef(ref) ? defRefIndex(ref) : -1;
}

/** `as` around a call gives it the type of the caller. */
function asserted(seg: ReadableSeg, node: NodeId): NodeId {
  while (seg.is(node, TK_TYPE_ASSERT)) node = asNodeId(seg.slotA(node));
  return node;
}

function forwardOf(program: ProgramIndex, seg: ReadableSeg, module: ModuleKey, fn: NodeId, isName: boolean, isMacro: (key: DefKey) => boolean): Forward | undefined {
  if (!seg.is(fn, TK_FN_EXPR) && !seg.is(fn, TK_FUNC_DECL)) return undefined;
  const params = new Map<number, number>(), inits: [number, NodeId][] = [], count = readHeadSliceLen(seg, fn) - 1;
  for (let i = 0; i < count; i++) {
    let p = readHeadSliceAt(seg, fn, i + 1);
    if (seg.is(p, TK_PAT_ASSIGN)) {
      inits.push([i, asNodeId(seg.slotB(p))]);
      p = asNodeId(seg.slotA(p));
    }
    if (seg.is(p, TK_IDENT)) params.set(seg.slotA(p), i);
  }
  const macroOf = (node: NodeId): DefKey | undefined => {
    const index = seg.is(node, TK_CALL) ? importOf(seg, asNodeId(seg.slotA(node))) : -1, key = index < 0 ? undefined : program.importTarget(seg, index);
    return key !== undefined && isMacro(key) ? key : undefined;
  };
  /** `node` as a call of a macro with nothing but the first parameters, in order. */
  const call = (node: NodeId): MacroCall | undefined => {
    const macro = macroOf(node);
    if (macro === undefined) return undefined;
    const args: number[] = [], typeArgs: number[] = [];
    for (let i = 0; i < readCallArgCount(seg, node); i++) {
      const a = readCallArgAt(seg, node, i);
      if (!seg.is(a, TK_IDENT) || params.get(seg.slotA(a)) !== i) return undefined;
      args.push(i);
    }
    for (let i = 0; i < readCallTypeArgCount(seg, node); i++) {
      const t = seg.types.getType(readCallTypeArgAt(seg, node, i));
      if (t?.tag !== TY_TPARAM) return undefined;
      typeArgs.push(t.index);
    }
    return { macro, args, typeArgs, node };
  };
  const defaults = new Map<number, MacroCall>();
  for (const [i, init] of inits) {
    const c = call(asserted(seg, init));
    if (c !== undefined && c.args.length <= i) defaults.set(i, c);
  }
  const body = readHeadSliceAt(seg, fn, 0), length = seg.is(body, HK_BLOCK) ? readSliceLen(seg, body) : 0;
  let returned = length === 0 ? NO_NODE : readSliceAt(seg, body, 0), guard: NodeId | undefined;
  if (seg.is(returned, HK_IF)) {
    const index = importOf(seg, asNodeId(seg.slotA(returned)));
    if (index >= 0 && program.importTarget(seg, index) === AT_CALLER) {
      guard = returned;
      returned = asNodeId(readStructSlot(seg, returned, 0));
      if (seg.is(returned, HK_BLOCK) && readSliceLen(seg, returned) === 1) returned = readSliceAt(seg, returned, 0);
    }
  }
  const only = isName ? asserted(seg, asNodeId(seg.slotA(returned))) : NO_NODE;
  const name = isName ? macroOf(only) : undefined;
  if (name === undefined && guard === undefined && defaults.size === 0) return undefined;
  return { module, defaults, ...name !== undefined && { name }, ...guard !== undefined ? { guard } : name !== undefined && { only } };
}

/** Prepares the forwarding functions of `work` itself, and gives the calls of others the arguments that a macro makes: the number of changes. */
export function callForwards(work: WorkSeg, forwards: ReadonlyMap<DefKey, Forward>, editor: TirEditor, targetOf: (expr: ExprId) => DefKey | undefined, methodOf: (callee: NodeId) => DefKey | undefined, expands: boolean, refuse: (at: NodeId, message: string) => void): number {
  const own = new Set<NodeId>();
  /** Where a macro stands in the function itself it cannot be expanded. A default value stands there when a caller passes undefined, too. */
  const fail = (node: NodeId): void => {
    own.add(node);
    const thrown = editor.callDef(makeDefKey(makeModuleKey("std", "src/values/errors.ts"), "__macroOnly"), [], [], work.types.internUnknown());
    editor.replaceNode(node, editor.typeAssert(work.typeOf(node), ASSERT_AS, thrown));
  };
  for (const f of forwards.values()) {
    if (f.module !== work.moduleKey) continue;
    for (const c of f.defaults.values()) fail(c.node);
    if (f.guard !== undefined) {
      if (f.name === undefined) refuse(f.guard, "`if (atCaller)` stands first in a function without default values, and returns the call of a macro with all its parameters, in their order");
      own.add(f.guard);
      editor.replaceNode(f.guard, editor.block([]));
    } else if (f.only !== undefined) {
      fail(f.only);
    }
  }
  // Counted, or a module that has nothing else to expand would stay as it was written
  let count = own.size;
  if (!expands) return count;
  /** The macro reads arguments that the call has too, so they are parameters of a function around it: `((a, b) => new C(a, b, macro(a, b)))(…)`. */
  const withDefaults = (site: NodeId, f: Forward, args: readonly ExprId[], typeArgs: readonly LocalTypeId[]): ExprId => {
    const type = work.typeOf(site), isNew = work.is(site, TK_NEW), callee = editor.moveNode(asNodeId(work.slotA(site))) as ExprId;
    const last = Math.max(...f.defaults.keys());
    return editor.withArguments(type, args, (read) => {
      const all = args.map((_, i) => read(i));
      for (let i = args.length; i <= last; i++) {
        const c = f.defaults.get(i);
        all.push(c === undefined ? editor.litUndef(work.types.internUndefined())
          : editor.callDef(c.macro, c.args.filter((a) => a < args.length).map(read), c.typeArgs.flatMap((t) => typeArgs[t] ?? [])));
      }
      // The declared overloads need not have the parameters with the defaults: this call names the signature it means
      const signature = { params: all.map((a, i) => ({ name: "a" + i, type: work.typeOf(a) })), returnType: type };
      work.setType(callee, isNew ? work.types.internObject({ members: [], constructSignatures: [signature] }) : work.types.internFunc([signature]));
      return isNew ? editor.newExpr(type, callee, all, typeArgs) : editor.call(type, callee, all, typeArgs);
    });
  };
  const seen = new Set<NodeId>();
  const visit = (site: NodeId): void => {
    if (site === NO_NODE || seen.has(site) || own.has(site)) return;
    seen.add(site);
    forEachChild(work, site, visit);
    if (!work.is(site, TK_CALL) && !work.is(site, TK_NEW)) return;
    const callee = asExprId(work.slotA(site)), key = targetOf(callee) ?? methodOf(callee), f = key === undefined ? undefined : forwards.get(key);
    if (f === undefined || f.defaults.size === 0 && f.owner === undefined) return;
    const args = Array.from({ length: readCallArgCount(work, site) }, (_, i) => readCallArgAt(work, site, i));
    const typeArgs = Array.from({ length: readCallTypeArgCount(work, site) }, (_, i) => readCallTypeArgAt(work, site, i));
    if (f.owner !== undefined) {
      const passed = [asExprId(work.slotA(callee)), ...args].map((a) => editor.moveNode(a) as ExprId);
      editor.withOrigin(site, () => editor.replaceNode(site, editor.callDef(f.name!, passed, typeArgs, work.typeOf(site))));
      count++;
      return;
    }
    if (args.some((a) => work.is(a, TK_SPREAD))) return refuse(site, "a macro makes an argument of this call, so its arguments cannot be spread");
    if (![...f.defaults.keys()].some((i) => i >= args.length)) return;
    editor.withOrigin(site, () => editor.replaceNode(site, withDefaults(site, f, args, typeArgs)));
    count++;
  };
  for (let i = 0; i < work.rootCount(); i++) visit(work.rootAt(i));
  for (let i = 0; i < work.declCount; i++) visit(work.getDecl(i).bodyNode);
  return count;
}
