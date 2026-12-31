// Functions that stand for a macro of a macro file, because the caller has what the macro needs:
//
//   export function dlopen(path: string, defs?: unknown): unknown { return macro(path, defs); }      only a macro
//   if (atCaller) return macro<T>(text); …                                                           one with an implementation (lith:macro)
//   constructor(definition: D, fn: F, slot = callbackSlot(definition, fn)) { … }                     a default value that is one
//
// The first two are other names of the macro: they hand on every parameter, in order and without default values, so the macro is given the
// call as it is written, a tagged template, a JSX element or a decorator too. For the third the call gets the missing argument. In the
// function itself the macro cannot be expanded: without an implementation it throws there.
import { asBindingId, asDefRef, asExprId, asNodeId, makeDefKey, makeModuleKey, NO_NODE, splitDefKey, type DefKey, type ExprId, type LocalTypeId, type ModuleKey, type NodeId } from "../../../hir/ids.ts";
import type { TirEditor } from "../../../hir/macro/macro-api.ts";
import { ASSERT_AS, HK_BLOCK, HK_IF, HK_RETURN, TK_CALL, TK_FN_EXPR, TK_FUNC_DECL, TK_IDENT, TK_NEW, TK_PAT_ASSIGN, TK_SPREAD, TK_TYPE_ASSERT } from "../../../hir/schema.ts";
import { forEachChild, readCallArgAt, readCallArgCount, readCallTypeArgAt, readCallTypeArgCount, readHeadSliceAt, readHeadSliceLen, readSliceAt, readSliceLen, readStructSlot } from "../../../hir/tree/ops.ts";
import { DECL_CTOR, DECL_FUNC, defRefIndex, isImportDefRef, type ReadableSeg, type WorkSeg } from "../../../hir/tree/segment.ts";
import { TY_FUNC, TY_TPARAM } from "../../../hir/types/type-tags.ts";
import type { ProgramIndex } from "../../assemble/program.ts";

const AT_CALLER = makeDefKey(makeModuleKey("lith", "macro"), "atCaller");
interface MacroCall { readonly macro: DefKey; readonly args: readonly number[]; readonly typeArgs: readonly number[]; readonly node: NodeId }
export interface Forward {
  readonly module: ModuleKey;
  /** The macro that the function is another name of. */
  readonly name?: DefKey;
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
      if (d.bodyNode === NO_NODE || d.kind !== DECL_CTOR && (d.kind !== DECL_FUNC || d.ownerDecl >= 0)) continue;
      const forward = forwardOf(program, seg, module, d.bodyNode, d.typeId, isMacro);
      if (forward !== undefined) found.set(makeDefKey(module, d.kind === DECL_CTOR ? seg.getDecl(d.ownerDecl).declPath : d.declPath), forward);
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

function forwardOf(program: ProgramIndex, seg: ReadableSeg, module: ModuleKey, fn: NodeId, fnType: LocalTypeId, isMacro: (key: DefKey) => boolean): Forward | undefined {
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
  /** `node` as a call of a macro with nothing but the first parameters, in order; the last may be spread. */
  const call = (node: NodeId): MacroCall & { spread: boolean } | undefined => {
    while (seg.is(node, TK_TYPE_ASSERT)) node = asNodeId(seg.slotA(node)); // the call has the type of the caller
    const index = seg.is(node, TK_CALL) ? importOf(seg, asNodeId(seg.slotA(node))) : -1;
    if (index < 0) return undefined;
    const macro = program.importTarget(seg, index);
    if (!isMacro(macro)) return undefined;
    const args: number[] = [], typeArgs: number[] = [], n = readCallArgCount(seg, node);
    let spread = false;
    for (let i = 0; i < n; i++) {
      let a = readCallArgAt(seg, node, i);
      if (i === n - 1 && seg.is(a, TK_SPREAD)) {
        spread = true;
        a = asExprId(seg.slotA(a));
      }
      if (!seg.is(a, TK_IDENT) || params.get(seg.slotA(a)) !== i) return undefined;
      args.push(i);
    }
    for (let i = 0; i < readCallTypeArgCount(seg, node); i++) {
      const t = seg.types.getType(readCallTypeArgAt(seg, node, i));
      if (t?.tag !== TY_TPARAM) return undefined;
      typeArgs.push(t.index);
    }
    return { macro, args, typeArgs, node, spread };
  };
  const defaults = new Map<number, MacroCall>();
  for (const [i, init] of inits) {
    const c = call(init);
    if (c !== undefined && !c.spread && c.args.length <= i) defaults.set(i, c);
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
  const whole = (guard !== undefined || length === 1) && inits.length === 0 && seg.is(returned, HK_RETURN) ? call(asNodeId(seg.slotA(returned))) : undefined;
  const type = seg.types.getType(fnType), rest = type?.tag === TY_FUNC && type.signatures[0]?.params[count - 1]?.rest === true;
  const name = whole !== undefined && whole.args.length === count && whole.spread === rest && whole.typeArgs.every((t, i) => t === i) ? whole : undefined;
  if (name === undefined && guard === undefined && defaults.size === 0) return undefined;
  return { module, defaults, ...name && { name: name.macro }, ...guard !== undefined ? { guard } : name && { only: name.node } };
}

/** Prepares the forwarding functions of `work` itself, and gives the calls of others the arguments that a macro makes. */
export function callForwards(work: WorkSeg, forwards: ReadonlyMap<DefKey, Forward>, editor: TirEditor, targetOf: (expr: ExprId) => DefKey | undefined, expands: boolean, refuse: (at: NodeId, message: string) => void): number {
  const own = new Set<NodeId>();
  for (const f of forwards.values()) {
    if (f.module !== work.moduleKey) continue;
    for (const c of f.defaults.values()) {
      own.add(c.node);
      editor.replaceNode(c.node, editor.litUndef(work.types.internUndefined()));
    }
    if (f.guard !== undefined) {
      if (f.name === undefined) refuse(f.guard, "`if (atCaller)` stands first in a function without default values, and returns the call of a macro with all its parameters, in their order");
      own.add(f.guard);
      editor.replaceNode(f.guard, editor.block([]));
    } else if (f.only !== undefined) {
      own.add(f.only);
      const fail = editor.callDef(makeDefKey(makeModuleKey("std", "src/values/errors.ts"), "__macroOnly"), [], [], work.types.internUnknown());
      editor.replaceNode(f.only, editor.typeAssert(work.typeOf(f.only), ASSERT_AS, fail));
    }
  }
  if (!expands) return 0;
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
  let count = 0;
  const seen = new Set<NodeId>();
  const visit = (site: NodeId): void => {
    if (site === NO_NODE || seen.has(site) || own.has(site)) return;
    seen.add(site);
    forEachChild(work, site, visit);
    if (!work.is(site, TK_CALL) && !work.is(site, TK_NEW)) return;
    const key = targetOf(asExprId(work.slotA(site))), f = key === undefined ? undefined : forwards.get(key);
    if (f === undefined || f.defaults.size === 0) return;
    const args = Array.from({ length: readCallArgCount(work, site) }, (_, i) => readCallArgAt(work, site, i));
    if (args.some((a) => work.is(a, TK_SPREAD))) return refuse(site, "a macro makes an argument of this call, so its arguments cannot be spread");
    if (![...f.defaults.keys()].some((i) => i >= args.length)) return;
    const typeArgs = Array.from({ length: readCallTypeArgCount(work, site) }, (_, i) => readCallTypeArgAt(work, site, i));
    editor.withOrigin(site, () => editor.replaceNode(site, withDefaults(site, f, args, typeArgs)));
    count++;
  };
  for (let i = 0; i < work.rootCount(); i++) visit(work.rootAt(i));
  for (let i = 0; i < work.declCount; i++) visit(work.getDecl(i).bodyNode);
  return count;
}
