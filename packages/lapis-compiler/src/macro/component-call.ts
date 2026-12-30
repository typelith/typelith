// A native component JSX site is a direct call of the component, dev and release
// alike. `<Switch checked={on.value} label="Wi-Fi" onCheckedChange={f}/>` becomes
//
//   component(DEV_ID, () => Switch({ get checked(): boolean { return on.value; }, label: "Wi-Fi", onCheckedChange: f }))
//
// The props literal has only the keys the site wrote: in release a static value (a literal, a function literal, a constant) is a
// plain data property, anything that may read reactive state a getter with the value's own type (dev: every value except a
// function literal is a getter, so a key added at the site is a hot patch, not a restart), so the front end lowers the literal to a
// compact literal class whose captures keep their concrete classes, and M2 sees the caller → component edge. DEV_ID is the
// site's dev identity (hot refresh, controls restore), "" in release. A dynamic child is `expression(() => e)` inside a component
// boundary of its own (the scope the old `jsx(Fragment, …)` wrapper gave it). The Web host keeps its own transform (transform.ts).
import {
  makeDefKey, makeModuleKey, NO_NODE, NO_TYPE, TY_FUNC, TY_OBJECT, TY_INTERSECTION, TY_STRING, TY_NUMBER, TY_UNKNOWN, MEM_NONE, MEM_OPTIONAL, ASSERT_AS,
  HK_LIT_STR, HK_LIT_NUM, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_UNDEF, HK_LIT_BIGINT, HK_UNARY, HK_BINARY, HK_LOGICAL,
  HK_COND, HK_ARRAY_LIT, HK_OBJECT_LIT, HK_OBJ_PROP, HK_BLOCK, HK_RETURN, UOP_VOID,
  TK_IDENT, TK_OBJ_SHORTHAND, TK_TYPE_ASSERT, TK_TEMPLATE, TK_NO_SUB_TEMPLATE, TK_ARROW_FN,
  TK_FN_EXPR, TK_FUNC_DECL, TK_CLASS_DECL, TK_CLASS_EXPR,
  TY_VOID, TY_UNDEFINED, TY_UNION, TY_IFACE, TY_CLASS, TY_TPARAM,
  BIND_CONST, BIND_IMPORT, BIND_FUNC, BIND_CLASS, BIND_PARAM,
} from "@typelith/compiler/macro-sdk";
import type { TirMacroContext, ExprId, LocalTypeId, NodeId, MacroObjectMember, ObjectMemberInput, TypeEntry } from "@typelith/compiler/macro-sdk";

const COMMANDS = makeModuleKey("@lapisui/core", "src/dom/commands.ts");
export const DEF_COMPONENT = makeDefKey(COMMANDS, "component");
export const DEF_COMPONENT_KEYED = makeDefKey(COMMANDS, "componentKeyed");
const DEF_EXPRESSION = makeDefKey(makeModuleKey("@lapisui/core", "src/runtime/runtime.ts"), "expression");
const CONTROL = makeModuleKey("@lapisui/core", "src/runtime/control.ts");
export const DEF_SHOW = makeDefKey(CONTROL, "Show"), DEF_SWITCH = makeDefKey(CONTROL, "Switch");
export const DEF_MATCH = makeDefKey(CONTROL, "Match"), DEF_ELSE = makeDefKey(CONTROL, "Else");

/** One written prop: its value and whether the value is a function literal. */
export interface PropSlot {
  readonly expr: ExprId;
  readonly fn: boolean;
  /** `'k' in src` when only a spread supplies the key of a built-in element (element-commands.ts). */
  readonly guard?: ExprId | undefined;
}

/**
 * A member's type: the value's own (concrete) type, or the declared prop type where the own type does not fit it by the subtype
 * check (the checker's JSX check is the looser one, e.g. a literal against a union it widens to). A dev getter must keep its callable
 * signature across edits (a getter returning only "p-4" cannot be replaced in place by one returning only "p-6"), so a dev literal
 * is typed by its base type (string / number) when that fits.
 */
export function memberType(ctx: TirMacroContext, expr: ExprId, declared: LocalTypeId | undefined): LocalTypeId {
  const { reader, editor } = ctx;
  let own = reader.typeOf(expr);
  if (ctx.project.dev) {
    const wide = reader.is(expr, HK_LIT_STR) ? editor.internPrimitiveType(TY_STRING)
      : reader.is(expr, HK_LIT_NUM) ? editor.internPrimitiveType(TY_NUMBER) : undefined;
    if (wide !== undefined) own = wide;
  }
  if (declared === undefined || own === NO_TYPE || ctx.types.isSubtypeOf(own, declared)) return own;
  return declared;
}

const STATIC_COMPOSITES = new Set<number>([HK_UNARY, HK_BINARY, HK_LOGICAL, HK_COND, HK_ARRAY_LIT, HK_OBJECT_LIT, HK_OBJ_PROP, TK_TEMPLATE, TK_TYPE_ASSERT]);
const STATIC_LEAVES = new Set<number>([HK_LIT_STR, HK_LIT_NUM, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_UNDEF, HK_LIT_BIGINT, TK_NO_SUB_TEMPLATE, TK_ARROW_FN, TK_FN_EXPR]);
const STATIC_BINDS = new Set<number>([BIND_CONST, BIND_IMPORT, BIND_FUNC, BIND_CLASS, BIND_PARAM]);

/**
 * Whether a value is the same whenever it is read: literals, function literals, bindings that are not reassigned (const, import,
 * function, class, parameter) and operators over them. Such a prop is a data property; anything else (a call, a member read, a
 * `let`, a JSX view) stays a getter, read when the component reads it.
 */
export function isStaticValue(ctx: TirMacroContext, root: ExprId): boolean {
  const { reader } = ctx;
  let ok = true;
  const walk = (n: NodeId): void => {
    if (!ok || n === NO_NODE) return;
    const k = reader.kindOf(n);
    if (STATIC_LEAVES.has(k)) return;
    if (k === TK_IDENT) {
      const binding = reader.readIdent(n).binding;
      if (!STATIC_BINDS.has(reader.getBind(binding).kindAndFlags & 0xff)) ok = false;
      return;
    }
    if (!STATIC_COMPOSITES.has(k)) { ok = false; return; }
    reader.forEachChild(n, walk);
  };
  walk(root);
  return ok;
}

function callSignatures(entry: TypeEntry<LocalTypeId>) {
  return entry.tag === TY_FUNC ? entry.signatures : entry.tag === TY_OBJECT ? entry.callSignatures : [];
}

/** A component may call any callable arm of its child. Keep the original expression, including its assertions. */
export function hasRenderFunction(ctx: TirMacroContext, child: ExprId): boolean {
  const seen = new Set<LocalTypeId>();
  const visit = (ty: LocalTypeId): boolean => {
    if (ty === NO_TYPE || seen.has(ty)) return false;
    seen.add(ty);
    const entry = ctx.types.getType(ty);
    if (!entry) return false;
    if (entry.tag === TY_UNION || entry.tag === TY_INTERSECTION) return entry.members.some(visit);
    if (entry.tag === TY_TPARAM) return visit(entry.constraint);
    if (entry.tag === TY_IFACE) return visit(ctx.types.lookupDecl(entry.def)?.localTypeId ?? NO_TYPE);
    if ("resolved" in entry) return visit(entry.resolved);
    return callSignatures(entry).length > 0;
  };
  for (;;) {
    if (visit(ctx.reader.typeOf(child))) return true;
    if (!ctx.reader.is(child, TK_TYPE_ASSERT)) return false;
    child = ctx.reader.readTypeAssert(child);
  }
}

/** A dynamic child: `component("", () => expression(() => e))`, a reactive region in a component boundary (no dev identity). */
export function dynamicChild(ctx: TirMacroContext, child: ExprId, childTy: LocalTypeId): ExprId {
  const { editor } = ctx;
  const read = editor.internFuncType([{ params: [], returnType: childTy }]);
  const view = editor.callDef(DEF_EXPRESSION, [editor.closure(read, [], () => child)], [], childTy);
  return componentOf(ctx, editor.litStr(editor.internPrimitiveType(TY_STRING), ""), () => view, childTy);
}

function componentOf(ctx: TirMacroContext, declaration: ExprId, call: () => ExprId, result: LocalTypeId): ExprId {
  const { editor } = ctx;
  const buildTy = editor.internFuncType([{ params: [], returnType: result }]);
  return editor.callDef(DEF_COMPONENT, [declaration, editor.closure(buildTy, [], call)], [], result);
}

export interface ComponentSite {
  /** The component expression (the JSX tag). */
  readonly tag: ExprId;
  readonly typeArgs: readonly LocalTypeId[];
  /** The written props in source order (a later spread or attribute already merged in), children last. */
  readonly props: ReadonlyMap<string, PropSlot>;
  readonly result: LocalTypeId;
  /** Dev: the site's declaration string; undefined when the site has no identity (release, an unresolved tag, an ambiguous site). */
  readonly declaration: ExprId | undefined;
  /** Dev: the site writes a `key`, whose string or number value joins the identity (componentKeyed). */
  readonly keyed: boolean;
  /** Pre-resolved instantiated parameter types of the selected overload signature, if already resolved. */
  readonly params?: readonly LocalTypeId[] | undefined;
}

/** Parameter types of the call signature selected for the JSX site (matching type arguments and supplied props across overloads). */
export function componentParams(
  ctx: TirMacroContext,
  tag: ExprId,
  typeArgs: readonly LocalTypeId[],
  supplied?: { readonly type: LocalTypeId; readonly explicitKeys: ReadonlySet<string> },
): readonly LocalTypeId[] | undefined {
  const candidates: (readonly LocalTypeId[])[] = [];
  const argTypes = supplied === undefined ? undefined : [supplied.type];
  const collect = (ty: LocalTypeId, depth: number): void => {
    const entry = ctx.types.getType(ty);
    if (entry === undefined || depth > 4) return;
    if ("resolved" in entry && entry.resolved !== NO_TYPE) { collect(entry.resolved, depth + 1); return; }
    const sigCount = callSignatures(entry).length;
    for (let sIdx = 0; sIdx < sigCount; sIdx++) {
      const params = ctx.types.instantiateParams(ty, typeArgs, sIdx, argTypes);
      if (params !== undefined) candidates.push(params);
    }
    if (entry.tag === TY_INTERSECTION) for (const m of entry.members) collect(m, depth + 1);
  };
  collect(ctx.reader.typeOf(tag), 0);
  if (candidates.length <= 1 || supplied === undefined) return candidates[0];

  const valid = candidates.filter((cand) => {
    if (cand.length === 0) return supplied.explicitKeys.size === 0;
    const propsTy = cand[0]!, pEntry = ctx.types.getType(propsTy);
    if (pEntry === undefined || pEntry.tag === TY_UNKNOWN) return true;
    const keys = new Set<string>();
    for (const arm of pEntry.tag === TY_UNION ? pEntry.members : [propsTy]) {
      for (const m of ctx.types.getPropertiesOf(arm)) keys.add(m.name);
    }
    for (const k of supplied.explicitKeys) if (k !== "key" && !keys.has(k)) return false;
    return true;
  });
  return valid.find((c) => c[0] !== undefined && ctx.types.isSubtypeOf(supplied.type, c[0])) ?? valid[0] ?? candidates[0];
}

/** `component(DEV_ID, () => Comp({ …written keys… }))` (or `componentKeyed` at a dev keyed site). */
export function lowerComponent(ctx: TirMacroContext, site: ComponentSite): ExprId | undefined {
  const { reader, editor } = ctx;
  const params = site.params ?? componentParams(ctx, site.tag, site.typeArgs);
  if (params === undefined) {
    ctx.reportError(site.tag, `a JSX component must be a function (props) => Child (its type is t${reader.typeOf(site.tag)}, tag ${ctx.types.getType(reader.typeOf(site.tag))?.tag})`);
    return undefined;
  }
  const propsTy: LocalTypeId | undefined = params[0];
  const declared = new Map<string, LocalTypeId>();
  if (propsTy !== undefined) for (const m of ctx.types.getPropertiesOf(propsTy)) if (!declared.has(m.name)) declared.set(m.name, m.type);
  const unknownTy = editor.internPrimitiveType(TY_UNKNOWN);

  const keyed = site.keyed && site.declaration !== undefined && site.props.has("key");
  const build = (keyParam: (() => ExprId) | undefined): ExprId => {
    const members: MacroObjectMember[] = [];
    const types: ObjectMemberInput<LocalTypeId>[] = [];
    for (const [key, slot] of site.props) {
      if (key === "key" && keyParam !== undefined) {
        types.push({ name: key, type: memberType(ctx, slot.expr, declared.get(key)), flags: MEM_NONE });
        members.push({ name: key, value: keyParam() });
        continue;
      }
      const t = memberType(ctx, slot.expr, declared.get(key));
      types.push({ name: key, type: t !== NO_TYPE ? t : unknownTy, flags: MEM_NONE });
      const own = reader.typeOf(slot.expr);
      // the declared type stands in where the subtype check cannot see what the checker's JSX check proved: say so on the value
      const value = t !== NO_TYPE && own !== t && !ctx.types.isSubtypeOf(own, t) ? editor.typeAssert(t, ASSERT_AS, slot.expr) : slot.expr;
      // dev keeps a static value a getter too: a literal class's data fields are its layout, and a layout change is a hot restart
      // (watch.ts classChange), while a getter added or removed is a method change the patch applies
      if (slot.fn || (!ctx.project.dev && isStaticValue(ctx, slot.expr))) members.push({ name: key, value });
      else members.push({ name: key, get: value });
    }
    const objTy = editor.internObjectType({ members: types });
    let props = ctx.editor.object(objTy, members);
    // the literal's type is the written keys' types; where the subtype check is stricter than the checker's JSX check, say what the checker proved
    if (propsTy !== undefined && !ctx.types.isSubtypeOf(reader.typeOf(props), propsTy)) props = editor.typeAssert(propsTy, ASSERT_AS, props);
    return editor.call(site.result, site.tag, params.length === 0 ? [] : [props], site.typeArgs);
  };

  // <Else> is a marker its parent <Show> / <Switch> recognises without running a component: a direct call.
  if (reader.resolveTargetDef(site.tag) === DEF_ELSE) return build(undefined);
  if (!keyed) {
    const declaration = site.declaration ?? editor.litStr(editor.internPrimitiveType(TY_STRING), "");
    return componentOf(ctx, declaration, () => build(undefined), site.result);
  }
  const keyExpr = site.props.get("key")!.expr;
  const keyTy = reader.typeOf(keyExpr);
  const buildTy = editor.internFuncType([{ params: [{ name: "key", type: keyTy }], returnType: site.result }]);
  const closure = editor.closure(buildTy, ["key"], (param) => build(() => param(0)));
  return editor.callDef(DEF_COMPONENT_KEYED, [site.declaration!, keyExpr, closure], [keyTy], site.result);
}

function unwrap(ctx: TirMacroContext, e: ExprId): ExprId {
  let cur = e;
  while (ctx.reader.is(cur, TK_TYPE_ASSERT)) cur = ctx.reader.readTypeAssert(cur);
  return cur;
}

function isFnLit(ctx: TirMacroContext, e: ExprId): boolean {
  const u = unwrap(ctx, e);
  return ctx.reader.is(u, TK_ARROW_FN) || ctx.reader.is(u, TK_FN_EXPR);
}

/**
 * Compile dynamic object-literal properties inside `a11y({ ... })` into getters (`{ get checked() { return on.value; } }`)
 * so per-key `bindingEffect` inside `a11y()` tracks signal reads without rerunning the outer `use` attachment list.
 */
export function expandA11yCall(ctx: TirMacroContext): void {
  const { reader, editor, site } = ctx;
  const args = reader.readCallArgs(site);
  if (args.length !== 1) return;
  const rawArg = args[0]!;
  const obj = unwrap(ctx, rawArg);
  if (!reader.is(obj, HK_OBJECT_LIT)) return;
  const props = reader.readObjectProps(obj);
  if (props.length === 0) return;

  let hasDynamic = false;
  for (let i = 0; i < props.length; i++) {
    const p = props[i]!;
    if (!reader.is(p, HK_OBJ_PROP) && !reader.is(p, TK_OBJ_SHORTHAND)) return;
    const view = reader.readObjProp(p);
    if (view.key === "") return;
    if (view.key !== "autofocus" && !isFnLit(ctx, view.value) && (ctx.project.dev || !isStaticValue(ctx, view.value))) {
      hasDynamic = true;
    }
  }
  if (!hasDynamic) return;

  const params = componentParams(ctx, reader.readCallee(site), []);
  const optsTy = params?.[0];
  const declared = new Map<string, LocalTypeId>();
  if (optsTy !== undefined) {
    for (const m of ctx.types.getPropertiesOf(optsTy)) {
      if (!declared.has(m.name)) declared.set(m.name, m.type);
    }
  }
  const unknownTy = editor.internPrimitiveType(TY_UNKNOWN);
  const members: MacroObjectMember[] = [];
  const types: ObjectMemberInput<LocalTypeId>[] = [];
  for (let i = 0; i < props.length; i++) {
    const view = reader.readObjProp(props[i]!);
    const t = memberType(ctx, view.value, declared.get(view.key));
    types.push({ name: view.key, type: t !== NO_TYPE ? t : unknownTy, flags: MEM_NONE });
    const own = reader.typeOf(view.value);
    const value = t !== NO_TYPE && own !== t && !ctx.types.isSubtypeOf(own, t)
      ? editor.typeAssert(t, ASSERT_AS, view.value)
      : view.value;
    if (view.key === "autofocus" || isFnLit(ctx, view.value) || (!ctx.project.dev && isStaticValue(ctx, view.value))) {
      members.push({ name: view.key, value });
    } else {
      members.push({ name: view.key, get: value });
    }
  }
  const objTy = editor.internObjectType({ members: types });
  let nextObj = editor.object(objTy, members);
  if (optsTy !== undefined && !ctx.types.isSubtypeOf(reader.typeOf(nextObj), optsTy)) {
    nextObj = editor.typeAssert(optsTy, ASSERT_AS, nextObj);
  }
  editor.replaceNode(rawArg, nextObj);
}

function isVoidOrUndefinedType(ctx: TirMacroContext, ty: LocalTypeId): boolean {
  if (ty === NO_TYPE) return true;
  const entry = ctx.types.getType(ty);
  if (entry === undefined) return false;
  if (entry.tag === TY_VOID || entry.tag === TY_UNDEFINED) return true;
  if (entry.tag === TY_UNION) return entry.members.every((m) => isVoidOrUndefinedType(ctx, m));
  return false;
}

function isVoidOrUndefinedExpr(ctx: TirMacroContext, expr: ExprId): boolean {
  const u = unwrap(ctx, expr);
  if (ctx.reader.is(u, HK_LIT_UNDEF)) return true;
  if (ctx.reader.is(u, HK_UNARY) && ctx.reader.readUnary(u).op === UOP_VOID) return true;
  return isVoidOrUndefinedType(ctx, ctx.reader.typeOf(u));
}

function isCleanupLikeType(ctx: TirMacroContext, ty: LocalTypeId): boolean {
  if (ty === NO_TYPE) return false;
  const entry = ctx.types.getType(ty);
  if (entry === undefined) return false;
  if (callSignatures(entry).length > 0) return true;
  if (entry.tag === TY_OBJECT || entry.tag === TY_IFACE || entry.tag === TY_CLASS) {
    const props = ctx.types.getPropertiesOf(ty);
    return props.some((p) => p.name === "dispose" || p.name === "unsubscribe");
  }
  if (entry.tag === TY_UNION) return entry.members.some((m) => isCleanupLikeType(ctx, m));
  return false;
}

/**
 * Warn (`TSS0018`) when an `effect(...)` or `onMount(...)` callback returns a cleanup function / non-void value
 * (catching React `useEffect(() => () => cleanup())` habits that would otherwise leak silently).
 */
export function checkLifecycleCall(ctx: TirMacroContext, label: "effect" | "onMount"): void {
  const { reader, site } = ctx;
  const args = reader.readCallArgs(site);
  if (args.length < 1) return;
  const cb = unwrap(ctx, args[0]!);
  const msg = `'${label}(...)' ignores its callback's return value; call 'defer(() => ...)' inside '${label}' to register cleanup`;

  const scanBlock = (block: NodeId): void => {
    const walk = (n: NodeId): void => {
      if (n === NO_NODE) return;
      const k = reader.kindOf(n);
      if (k === TK_ARROW_FN || k === TK_FN_EXPR || k === TK_FUNC_DECL || k === TK_CLASS_DECL || k === TK_CLASS_EXPR) return;
      if (k === HK_RETURN) {
        const retExpr = reader.readReturn(n);
        if (retExpr !== NO_NODE && !isVoidOrUndefinedExpr(ctx, retExpr)) {
          ctx.reportWarning(n, msg);
        }
        return;
      }
      reader.forEachChild(n, walk);
    };
    walk(block);
  };

  if (reader.is(cb, TK_ARROW_FN)) {
    const fn = reader.readArrowFn(cb);
    if (fn.isAsync) {
      ctx.reportWarning(cb, `'${label}(...)' ignores returned Promises; spawn async work explicitly and use 'defer(...)' for cleanup`);
      return;
    }
    if (reader.is(fn.body, HK_BLOCK)) {
      scanBlock(fn.body);
    } else if (fn.body !== NO_NODE) {
      const expr = fn.body as ExprId;
      if (isFnLit(ctx, expr) || isCleanupLikeType(ctx, reader.typeOf(expr))) {
        ctx.reportWarning(expr, msg);
      }
    }
  } else if (reader.is(cb, TK_FN_EXPR)) {
    for (const child of reader.childrenOf(cb)) {
      if (reader.is(child, HK_BLOCK)) scanBlock(child);
    }
  }
}
