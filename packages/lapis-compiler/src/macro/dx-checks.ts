// Compile-time DX checks on a JSX site (native macro). The Web transform (transform.ts) runs the same rules on the TS AST
// with the same messages (dx-messages.ts), so both hosts report the same diagnostics.
//
// - TSS0019 (warning): a structural branch written as a child expression — `cond && <A/>`, `c ? <A/> : <B/>`, `xs.map(x => <A/>)`.
//   Each change of the condition / array rebuilds the subtree; <Show> / <For> keep it.
// - TSS0020 (warning): an `on*` handler reads its event's `currentTarget` after the dispatch (in a nested function, a timer or
//   promise callback, or after an `await`); the host clears it once the dispatch returns.
import {
  NO_NODE, HK_LIT_STR, HK_LOGICAL, HK_COND, HK_PROP, HK_BLOCK, HK_RETURN, HK_AWAIT, LOP_AND,
  TK_IDENT, TK_CALL, TK_ARROW_FN, TK_FN_EXPR, TK_JSX_ELEM, TK_JSX_FRAG, TK_JSX_ATTR, TK_TYPE_ASSERT,
} from "@typelith/compiler/macro-sdk";
import type { TirMacroContext, ExprId, NodeId, BindingId } from "@typelith/compiler/macro-sdk";
import type { TirReader } from "@typelith/compiler/macro-sdk";
import { dxMessages, controlMessages, type DxWarning } from "../dx-messages.js";
import { DEF_COMPONENT, DEF_COMPONENT_KEYED, DEF_SHOW, DEF_SWITCH, DEF_MATCH, DEF_ELSE } from "./component-call.js";
import { DEF_HOST_ELEMENT, DEF_HOST_ELEMENT_AT } from "./element-commands.js";

function warn(ctx: TirMacroContext, at: NodeId, w: DxWarning): void { ctx.reportWarning(at, w.message, w.code); }


function unwrap(reader: TirReader, id: ExprId): ExprId {
  let n = id;
  while (n !== NO_NODE && reader.is(n, TK_TYPE_ASSERT)) n = reader.readTypeAssert(n);
  return n;
}

/** A JSX value: an element or fragment, or one the macro already expanded. */
function isJsx(reader: TirReader, id: ExprId, expanded: (id: ExprId) => boolean): boolean {
  const n = unwrap(reader, id);
  return reader.is(n, TK_JSX_ELEM) || reader.is(n, TK_JSX_FRAG) || expanded(n);
}

/** The value a function literal returns when it is an expression body or a block of a single `return`. */
function returned(reader: TirReader, fn: ExprId): ExprId {
  const body = reader.readArrowFn(fn).body;
  if (body === NO_NODE || !reader.is(body, HK_BLOCK)) return body;
  const stmts = reader.readBlockStmts(body);
  return stmts.length === 1 && reader.is(stmts[0]!, HK_RETURN) ? reader.readReturn(stmts[0]!) : NO_NODE;
}

/** TSS0019 for the child expressions of one JSX site. */
export function checkStructuralChildren(ctx: TirMacroContext, children: readonly ExprId[], expanded: (id: ExprId) => boolean): void {
  const { reader } = ctx;
  for (const child of children) {
    const n = unwrap(reader, child);
    if (reader.is(n, HK_LOGICAL)) {
      const b = reader.readBinary(n);
      if (b.op === LOP_AND && isJsx(reader, b.right, expanded)) warn(ctx, n, dxMessages.and);
    } else if (reader.is(n, HK_COND)) {
      const c = reader.readCond(n);
      if (isJsx(reader, c.whenTrue, expanded) || isJsx(reader, c.whenFalse, expanded)) warn(ctx, n, dxMessages.cond);
    } else if (reader.is(n, TK_CALL)) {
      const callee = unwrap(reader, reader.readCallee(n)), args = reader.readCallArgs(n);
      if (!reader.is(callee, HK_PROP) || reader.readProp(callee).name !== "map" || args.length === 0) continue;
      const fn = unwrap(reader, args[0]!);
      if ((reader.is(fn, TK_ARROW_FN) || reader.is(fn, TK_FN_EXPR)) && isJsx(reader, returned(reader, fn), expanded)) warn(ctx, n, dxMessages.map);
    }
  }
}

/** TSS0020 for the `on*` attributes of one JSX element. */
export function checkHandlerAttrs(ctx: TirMacroContext, attrs: readonly NodeId[]): void {
  const { reader } = ctx;
  for (const attr of attrs) {
    if (!reader.is(attr, TK_JSX_ATTR)) continue;
    const a = reader.readJsxAttr(attr);
    if (!/^on[A-Z]/.test(a.name) || a.value === NO_NODE) continue;
    const fn = unwrap(reader, a.value);
    if (!reader.is(fn, TK_ARROW_FN) && !reader.is(fn, TK_FN_EXPR)) continue;
    const view = reader.readArrowFn(fn);
    const param = view.params[0];
    if (param === undefined || !reader.is(param, TK_IDENT)) continue;
    checkLateCurrentTarget(ctx, reader.readIdent(param).binding, view.body);
  }
}

function checkLateCurrentTarget(ctx: TirMacroContext, event: BindingId, body: NodeId): void {
  const { reader } = ctx;
  // Children are visited in evaluation order: once an `await` of the handler itself has run, later reads are late; a nested
  // function runs after the dispatch, and its own awaits do not move the handler's.
  let awaited = false;
  const walk = (n: NodeId, late: boolean): void => {
    if (n === NO_NODE) return;
    if (reader.is(n, TK_ARROW_FN) || reader.is(n, TK_FN_EXPR)) {
      const outer = awaited;
      walk(reader.readArrowFn(n).body, true);
      awaited = outer;
      return;
    }
    if (reader.is(n, HK_AWAIT)) { reader.forEachChild(n, c => walk(c, late)); awaited = true; return; }
    if (reader.is(n, HK_PROP)) {
      const p = reader.readProp(n), object = unwrap(reader, p.object);
      if (p.name === "currentTarget" && reader.is(object, TK_IDENT) && reader.readIdent(object).binding === event && (late || awaited)) {
        warn(ctx, n, dxMessages.currentTarget);
        return;
      }
    }
    reader.forEachChild(n, c => walk(c, late));
  };
  walk(body, false);
}

/** The element a JSX child is: the tag of an unexpanded element, or what the macro expanded it to (a built-in element, the direct
 *  `Else(…)` call, or the component a `component(…, () => C(…))` site builds); undefined for any other expression. */
function componentOfChild(ctx: TirMacroContext, id: ExprId): string | undefined {
  const { reader } = ctx;
  const n = unwrap(reader, id);
  if (reader.is(n, TK_JSX_ELEM)) return reader.resolveTargetDef(reader.readJsxElement(n).tag);
  if (!reader.is(n, TK_CALL)) return undefined;
  const target = reader.resolveTargetDef(unwrap(reader, reader.readCallee(n)));
  // what the macro made of a JSX element: a built-in element, the direct <Else> call, a component site; other calls are expressions
  if (target === DEF_HOST_ELEMENT || target === DEF_HOST_ELEMENT_AT || target === DEF_ELSE) return target;
  if (target !== DEF_COMPONENT && target !== DEF_COMPONENT_KEYED) return undefined;
  const args = reader.readCallArgs(n), build = args.length > 0 ? unwrap(reader, args[args.length - 1]!) : NO_NODE;
  if (build === NO_NODE || (!reader.is(build, TK_ARROW_FN) && !reader.is(build, TK_FN_EXPR))) return undefined;
  const body = returned(reader, build);
  return body === NO_NODE ? undefined : componentOfChild(ctx, body);
}

/** (Error): <Else> only as the one last child of <Show> / <Switch>, never with `fallback`; <Switch> children are
 *  <Match> elements and that <Else>. Expression children are checked when mounted (they may build Match elements). */
export function checkControlChildren(ctx: TirMacroContext, parent: string | undefined, attrs: readonly NodeId[], children: readonly ExprId[]): void {
  const { reader } = ctx;
  const control = parent === DEF_SHOW || parent === DEF_SWITCH;
  if (control) for (const attr of attrs) {
    if (reader.is(attr, TK_JSX_ATTR) && reader.readJsxAttr(attr).name === "fallback") ctx.reportError(attr, controlMessages.retiredFallback);
  }
  const kept = children.filter(c => !(reader.is(c, HK_LIT_STR) && reader.readStr(c).trim() === ""));
  let elses = 0;
  for (let i = 0; i < kept.length; i++) {
    const child = kept[i]!, kind = componentOfChild(ctx, child);
    if (kind === DEF_ELSE) {
      elses++;
      if (!control) ctx.reportError(child, controlMessages.elseOutside);
      else if (elses > 1) ctx.reportError(child, controlMessages.elseRepeated);
      else if (i !== kept.length - 1) ctx.reportError(child, controlMessages.elseNotLast);
    } else if (parent === DEF_SWITCH && (kind !== undefined ? kind !== DEF_MATCH : reader.is(child, HK_LIT_STR))) {
      ctx.reportError(child, controlMessages.switchChild);
    }
  }
}

