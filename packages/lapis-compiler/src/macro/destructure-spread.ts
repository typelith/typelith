// Props destructuring stays lazy, and a JSX spread forwards the keys its source
// type declares.
//
// 1. In a module with JSX, a function whose body has JSX and destructures its first parameter (`function Btn({ variant = "primary",
//    label, ...rest }: BtnProps)`, or a first statement `const { … } = p`) reads each destructured prop where it is used:
//    `variant` is `($p.variant !== undefined ? $p.variant! : "primary")`, `label` is `$p.label`, so a read inside an effect tracks the
//    prop. `rest` is a static key projection: `const rest = $p` with rest's own type (the keys of $p's type the pattern did not
//    name), which a JSX spread forwards key by key. Used anywhere else, rest stays JS's own rest (see rewriteFunction). A default
//    that is not a literal (or an imported / module function or class) keeps the eager JS destructuring for that prop, and a
//    function that writes a destructured binding keeps all of it.
// 2. A JSX spread `<T {...src} c={x}/>` reads the closed key set of src's type (an index signature, `unknown` or `any` is a compile
//    error): on a built-in element only the keys the element takes, each command guarded by `'k' in src`; on a component the union
//    of the sources' keys, a later source with `'k' in src` winning (standard JSX override semantics, matching Web mergeProps).
import {
  NO_NODE, NO_TYPE, TY_UNKNOWN, TY_UNION, TY_INTERSECTION, TY_OBJECT, TY_IFACE, TY_TPARAM, TY_UNDEFINED, TY_NULL, TY_NEVER, TY_BOOLEAN, TY_NUMBER, BOP_NE,
  ASSERT_NON_NULL, ASSERT_AS, MEM_OPTIONAL, VAR_CONST, BIND_CONST, BIND_IMPORT, BIND_FUNC, BIND_CLASS, BIND_FLAG_PARAM_PATTERN, HK_LIT_STR, HK_LIT_NUM, HK_LIT_BOOL,
  HK_LIT_NULL, HK_LIT_UNDEF, HK_LIT_BIGINT, HK_UNARY, HK_PROP, HK_ELEM, HK_BLOCK, UOP_NEG, TK_IDENT, TK_NO_SUB_TEMPLATE, TK_ARROW_FN, TK_FN_EXPR,
  TK_FUNC_DECL, TK_JSX_ELEM, TK_JSX_FRAG, TK_JSX_SPREAD, TK_OBJ_SHORTHAND, TK_VAR_STMT, TK_PAT_OBJECT, TK_ASSIGN, TK_ASSIGN_LOGICAL, TK_UPDATE,
  TK_FOR_IN, TK_FOR_OF, TK_PAT_ARRAY, TK_PAT_PROP, TK_PAT_ELEM, TK_PAT_ASSIGN, TK_CALL, TK_OPT_CALL, TK_TAGGED_TEMPLATE, TK_TYPE_ASSERT, TK_SPREAD,
} from "@typelith/compiler/macro-sdk";
import type { TirMacroContext, ExprId, LocalTypeId, NodeId, BindingId } from "@typelith/compiler/macro-sdk";

/** The members of a props type, an optional member's type with `undefined` (a read of an absent key). */
export function propTypes(ctx: TirMacroContext, ty: LocalTypeId): Map<string, { readonly type: LocalTypeId; readonly optional: boolean }> {
  const out = new Map<string, { readonly type: LocalTypeId; readonly optional: boolean }>();
  const undef = ctx.editor.internPrimitiveType(TY_UNDEFINED);
  for (const m of ctx.types.getPropertiesOf(ty)) {
    if (out.has(m.name)) continue;
    const optional = (m.flags & MEM_OPTIONAL) !== 0;
    out.set(m.name, { type: optional ? ctx.editor.internUnionType([m.type, undef]) : m.type, optional });
  }
  return out;
}

export interface SpreadSource {
  readonly keys: Map<string, LocalTypeId>;
  readonly nonNullType: LocalTypeId;
  readonly hasUndef: boolean;
  readonly hasNull: boolean;
}

/**
 * Analyze a spread source's type: closed key set (unioning colliding property types across union branches and adding `undefined`
 * when a property is absent in any branch), nullish flags (`P | undefined | null`), and stripped `nonNullType`. Returns `undefined`
 * (after reporting at `at`) for open types (`unknown` / `any`, index signature, or unconstrained type parameter).
 */
export function analyzeSpread(ctx: TirMacroContext, ty: LocalTypeId, at: NodeId): SpreadSource | undefined {
  let open: string | undefined, hasUndef = false, hasNull = false;
  const undef = ctx.editor.internPrimitiveType(TY_UNDEFINED);
  const nonNullArms: LocalTypeId[] = [];
  const hasIndexSig = (id: LocalTypeId): boolean => {
    const e = ctx.types.getType(id);
    return e?.tag === TY_OBJECT && (e.stringIndex !== undefined || e.numberIndex !== undefined);
  };
  const visit = (t: LocalTypeId, depth: number, top: boolean): Map<string, LocalTypeId> | null | undefined => {
    if (open !== undefined) return undefined;
    const entry = ctx.types.getType(t);
    if (entry === undefined || depth > 8) { open = "an unresolved type"; return undefined; }
    if ("resolved" in entry && entry.resolved !== NO_TYPE) return visit(entry.resolved, depth + 1, top);
    if (entry.tag === TY_UNKNOWN) { open = "unknown / any"; return undefined; }
    if (entry.tag === TY_NEVER) return null;
    if (entry.tag === TY_UNDEFINED || entry.tag === TY_NULL) {
      if (top) { if (entry.tag === TY_UNDEFINED) hasUndef = true; else hasNull = true; }
      return null;
    }
    if (entry.tag === TY_TPARAM) {
      if (entry.constraint === NO_TYPE) { open = "an unconstrained type parameter"; return undefined; }
      return visit(entry.constraint, depth + 1, top);
    }
    if (entry.tag === TY_UNION) {
      const arms: Map<string, LocalTypeId>[] = [];
      for (const m of entry.members) {
        const sub = visit(m, depth + 1, top);
        if (sub === undefined) return undefined;
        if (sub !== null) arms.push(sub);
      }
      if (arms.length === 0) return null;
      const keys = new Map<string, LocalTypeId>();
      for (const a of arms) for (const name of a.keys()) {
        if (keys.has(name)) continue;
        const ts = arms.map((arm) => arm.get(name) ?? undef);
        keys.set(name, ts.length === 1 ? ts[0]! : ctx.editor.internUnionType(ts));
      }
      return keys;
    }
    if (entry.tag === TY_INTERSECTION) {
      const arms: Map<string, LocalTypeId>[] = [];
      for (const m of entry.members) {
        const sub = visit(m, depth + 1, false);
        if (sub === undefined) return undefined;
        if (sub === null) return null;
        arms.push(sub);
      }
      if (top) nonNullArms.push(t);
      const keys = new Map<string, LocalTypeId>();
      for (const a of arms) for (const name of a.keys()) {
        if (keys.has(name)) continue;
        const ts = arms.map((arm) => arm.get(name)).filter((v): v is LocalTypeId => v !== undefined);
        keys.set(name, ts.length === 1 ? ts[0]! : ctx.editor.internIntersectionType(ts));
      }
      return keys;
    }
    if (hasIndexSig(t) || (entry.tag === TY_IFACE && hasIndexSig(ctx.types.lookupDecl(entry.def)?.localTypeId ?? NO_TYPE))) {
      open = "an index signature";
      return undefined;
    }
    if (top) nonNullArms.push(t);
    const keys = new Map<string, LocalTypeId>();
    for (const [name, m] of propTypes(ctx, t)) keys.set(name, m.type);
    return keys;
  };
  const root = visit(ty, 0, true);
  if (open !== undefined || root === undefined) {
    ctx.reportError(at, `a JSX spread needs a closed set of keys, but its source has ${open ?? "an unresolved type"}: spread an object whose type lists its props`);
    return undefined;
  }
  const nonNullType = nonNullArms.length === 0 ? ctx.editor.internObjectType({ members: [] })
    : nonNullArms.length === 1 ? nonNullArms[0]! : ctx.editor.internUnionType(nonNullArms);
  return { keys: root ?? new Map(), nonNullType, hasUndef, hasNull };
}

const MODULE_BINDS = new Set<number>([BIND_IMPORT, BIND_FUNC, BIND_CLASS]);
const FUNCTIONS = new Set<number>([TK_FUNC_DECL, TK_ARROW_FN, TK_FN_EXPR]);
const WRITES = new Set<number>([TK_ASSIGN, TK_ASSIGN_LOGICAL, TK_UPDATE, TK_FOR_IN, TK_FOR_OF]);
const PATTERNS = new Set<number>([TK_PAT_OBJECT, TK_PAT_ARRAY, TK_PAT_PROP, TK_PAT_ELEM, TK_PAT_ASSIGN]);
/** `a.b = 1` writes the member and reads `a`. */
const MEMBERS = new Set<number>([HK_PROP, HK_ELEM]);
const CALL_TARGETS = new Set<number>([TK_CALL, TK_OPT_CALL, TK_TAGGED_TEMPLATE]);

/** Whether `target` (e.g. a `BIND_PARAM`) is ever reassigned or targeted by a write in the current module. */
export function isBindingReassigned(ctx: TirMacroContext, target: BindingId): boolean {
  return usesOf(ctx, ctx.reader.roots(), new Set([target]), NO_NODE).written.has(target);
}

/** A default a read can write again (a literal, `-n`, an imported or module function / class): the prop can stay lazy. */
function copier(ctx: TirMacroContext, init: ExprId): (() => ExprId) | undefined {
  const { reader, editor } = ctx;
  const k = reader.kindOf(init);
  const ty = reader.typeOf(init);
  if (k === HK_LIT_STR) { const v = reader.readStr(init); return () => editor.litStr(ty, v); }
  if (k === TK_NO_SUB_TEMPLATE) { const v = reader.readNoSubTemplate(init); return () => editor.litStr(ty, v); }
  if (k === HK_LIT_NUM) { const v = reader.readNum(init); return () => editor.litNum(ty, v); }
  if (k === HK_LIT_BOOL) { const v = reader.readBool(init); return () => editor.litBool(ty, v); }
  if (k === HK_LIT_NULL) return () => editor.litNull(ty);
  if (k === HK_LIT_UNDEF) return () => editor.litUndef(ty);
  if (k === HK_UNARY) {
    const u = reader.readUnary(init);
    if (u.op === UOP_NEG && reader.is(u.operand, HK_LIT_NUM)) { const v = reader.readNum(u.operand); return () => editor.litNum(ty, -v); }
  }
  if (k === TK_IDENT) {
    const id = reader.readIdent(init);
    if (MODULE_BINDS.has(reader.getBind(id.binding).kindAndFlags & 0xff)) return () => editor.ident(ty, id.binding, id.nameId);
  }
  return undefined;
}

interface Uses {
  readonly reads: Map<BindingId, NodeId[]>;
  readonly written: Set<BindingId>;
  /** Reads of a binding that are a JSX spread's operand. */
  readonly spreads: Set<NodeId>;
  /** Reads of a binding in direct callee/tag position (must not become a member call `$p.fn()`). */
  readonly callees: Set<NodeId>;
  /** Reads written as an object literal's shorthand (`{ a }`): the entry, which can hold nothing but an identifier. */
  readonly shorthands: Map<NodeId, NodeId>;
}

/** Every TK_IDENT read of `binds` under `root`, the bindings written (assignment, update, for-in/of head, pattern target). */
function usesOf(ctx: TirMacroContext, roots: readonly NodeId[], binds: ReadonlySet<BindingId>, skip: NodeId): Uses {
  const { reader } = ctx;
  const uses: Uses = { reads: new Map(), written: new Set(), spreads: new Set(), callees: new Set(), shorthands: new Map() };
  const walk = (n: NodeId, write: boolean, spread: boolean, called: boolean): void => {
    if (n === NO_NODE || n === skip) return;
    const k = reader.kindOf(n);
    if (k === TK_IDENT) {
      const b = reader.readIdent(n).binding;
      if (!binds.has(b)) return;
      if (write) uses.written.add(b);
      else {
        let list = uses.reads.get(b);
        if (list === undefined) uses.reads.set(b, list = []);
        list.push(n);
        if (spread) uses.spreads.add(n);
        if (called) uses.callees.add(n);
      }
      return;
    }
    const children = reader.childrenOf(n);
    for (let i = 0; i < children.length; i++) {
      if (k === TK_OBJ_SHORTHAND) uses.shorthands.set(children[i]!, n);
      const lhs = i === 0 && WRITES.has(k);
      const childCalled = (i === 0 && CALL_TARGETS.has(k)) || (i === 0 && k === TK_TYPE_ASSERT && called);
      walk(children[i]!, lhs || PATTERNS.has(k) || (write && !MEMBERS.has(k)), k === TK_JSX_SPREAD, childCalled);
    }
  };
  for (const r of roots) walk(r, false, false, false);
  return uses;
}

function hasJsx(ctx: TirMacroContext, root: NodeId): boolean {
  const { reader } = ctx;
  let found = false;
  const walk = (n: NodeId): void => {
    if (found || n === NO_NODE) return;
    if (reader.is(n, TK_JSX_ELEM) || reader.is(n, TK_JSX_FRAG)) { found = true; return; }
    reader.forEachChild(n, walk);
  };
  walk(root);
  return found;
}

/** Run at the module's jsx-runtime import (before any JSX site expands): rewrite each qualifying function's props destructuring. */
export function lazyPropsDestructuring(ctx: TirMacroContext): void {
  const { reader } = ctx;
  const fns: NodeId[] = [];
  const collect = (n: NodeId): void => {
    if (n === NO_NODE) return;
    if (FUNCTIONS.has(reader.kindOf(n))) fns.push(n);
    reader.forEachChild(n, collect);
  };
  for (const r of reader.roots()) collect(r);
  for (const fn of fns) if (hasJsx(ctx, fn)) rewriteFunction(ctx, fn);
}

function rewriteFunction(ctx: TirMacroContext, fn: NodeId): void {
  const { reader, editor } = ctx;
  const view = reader.readArrowFn(fn as ExprId);
  if (view.params.length === 0 || !reader.is(view.params[0]!, TK_IDENT) || !reader.is(view.body, HK_BLOCK)) return;
  const param = reader.readIdent(view.params[0]!);
  const marked = view.params.filter((p) => reader.is(p, TK_IDENT) &&
    (reader.getBind(reader.readIdent(p).binding).kindAndFlags & BIND_FLAG_PARAM_PATTERN) !== 0).length;
  // the first parameter's own pattern is the first statement (the checker writes one per marked parameter, in order), or, with no
  // parameter pattern, a first statement `const { … } = p`
  const firstMarked = (reader.getBind(param.binding).kindAndFlags & BIND_FLAG_PARAM_PATTERN) !== 0;
  if (!firstMarked && marked > 0) return;
  const stmts = reader.readBlockStmts(view.body);
  const decl: NodeId | undefined = stmts[0];
  if (decl === undefined || !reader.is(decl, TK_VAR_STMT)) return;
  const vs = reader.readVarStmt(decl);
  const init = vs.decls[0]!.init;
  if (!reader.is(vs.target, TK_PAT_OBJECT) || !reader.is(init, TK_IDENT) || reader.readIdent(init).binding !== param.binding) return;
  const pattern = reader.readObjectPattern(vs.target);
  if (pattern.props.some((p) => p.computedKey !== NO_NODE || !reader.is(p.target, TK_IDENT))) return;
  if (pattern.rest !== NO_NODE && !reader.is(pattern.rest, TK_IDENT)) return;

  const propsTy = reader.getBind(param.binding).typeId;
  const declared = propTypes(ctx, propsTy);
  const binds = new Set<BindingId>([param.binding]);
  for (const p of pattern.props) binds.add(reader.readIdent(p.target).binding);
  const rest = pattern.rest === NO_NODE ? undefined : reader.readIdent(pattern.rest);
  if (rest !== undefined) binds.add(rest.binding);
  const uses = usesOf(ctx, [view.body], binds, decl);
  const inPattern = usesOf(ctx, pattern.props.map((p) => p.init), binds, NO_NODE);
  if (uses.written.size > 0 || inPattern.reads.has(param.binding)) return;

  const pRead = (): ExprId => editor.ident(propsTy, param.binding, param.nameId);
  const lazy: { readonly key: string; readonly bind: BindingId; readonly type: LocalTypeId; readonly def: (() => ExprId) | undefined }[] = [];
  const keep: NodeId[] = [];
  const propNodes = reader.childrenOf(vs.target);
  pattern.props.forEach((p, i) => {
    const id = reader.readIdent(p.target);
    const def = p.init === NO_NODE ? undefined : copier(ctx, p.init);
    // eager: a default a read cannot write again, a key the props type does not declare, or a binding another default reads
    if ((p.init !== NO_NODE && def === undefined) || !declared.has(p.key) || inPattern.reads.has(id.binding)) keep.push(propNodes[i]!);
    else lazy.push({ key: p.key, bind: id.binding, type: reader.getBind(id.binding).typeId, def });
  });
  if (lazy.length === 0 && rest === undefined) return;

  const undefTy = editor.internPrimitiveType(TY_UNDEFINED);
  const boolTy = editor.internPrimitiveType(TY_BOOLEAN);
  const numTy = editor.internPrimitiveType(TY_NUMBER);
  for (const l of lazy) {
    const propTy = declared.get(l.key)!.type;
    const read = (ty: LocalTypeId): ExprId => editor.prop(ty, pRead(), editor.internStr(l.key));
    for (const at of uses.reads.get(l.bind) ?? []) {
      editor.withOrigin(at, () => {
        let value: ExprId;
        if (l.def === undefined) {
          value = uses.callees.has(at) ? editor.seq(l.type, editor.litNum(numTy, 0), read(l.type)) : read(l.type);
        } else {
          const fnTy = editor.internFuncType([{ params: [{ name: "value", type: propTy }], returnType: l.type }]);
          const choose = editor.closure(fnTy, ["value"], (param) =>
            editor.cond(
              l.type,
              editor.binary(boolTy, BOP_NE, param(0), editor.litUndef(undefTy)),
              editor.typeAssert(l.type, ASSERT_NON_NULL, param(0)),
              l.def!(),
            ),
          );
          value = editor.call(l.type, choose, [read(propTy)]);
        }
        const entry = uses.shorthands.get(at);
        if (entry === undefined) editor.replaceNode(at, value);
        else editor.replaceNode(entry, editor.objProp(reader.readObjProp(entry).keyId, value, reader.typeOf(entry)));
      });
    }
  }
  const restReads = rest === undefined ? [] : uses.reads.get(rest.binding) ?? [];
  // rest used outside a JSX spread stays JS's own rest (its values read here, its keys exactly the present ones: a literal of
  // getters over rest's static keys would make an absent key present, which exactOptionalPropertyTypes rules out); the pattern
  // then keeps every prop, so the rest still excludes them, and only the reads of the named props turn lazy
  if (rest !== undefined && !restReads.every((r) => uses.spreads.has(r))) return;
  // the pattern keeps its eager props (and its slot: t4 reads one declaration per marked parameter)
  editor.replaceSliceNodes(vs.target, keep);
  if (rest === undefined) return;
  // rest is a static key projection of the props object: `const rest = $p`, typed by rest's keys (a supertype of $p's type), a
  // binding the JSX spreads read where they forward a key
  const restTy = reader.getBind(rest.binding).typeId;
  const projection = editor.addLocalBind(rest.name, restTy, BIND_CONST);
  const restName = editor.internStr(rest.name);
  for (const at of restReads) editor.replaceNode(at, editor.ident(restTy, projection, restName));
  // (the cast only where the subtype check cannot see it: a `lith watch` revision checks a module's own interface against the
  // previous revision's index)
  const restInit = (): ExprId => ctx.types.isSubtypeOf(propsTy, restTy) ? pRead() : editor.typeAssert(restTy, ASSERT_AS, pRead());
  const restDecl = editor.withOrigin(pattern.rest, () => editor.varStmt(VAR_CONST, editor.ident(restTy, projection, restName), restInit()));
  const body = [...stmts];
  body.splice(Math.max(marked, 1), 0, restDecl);
  editor.replaceSliceNodes(view.body, body);
}
