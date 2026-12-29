// Destructuring. The patterns of declarations, parameters and catch clauses and the literals on the left of `=` are all written as pattern nodes:
//   TK_PAT_OBJECT [TK_PAT_PROP(key, [target, default, computed key])]   TK_PAT_ARRAY [TK_PAT_ELEM(target, default)], a hole is (0, 0)
// with FLAG_PAT_REST for `...rest`. The type is that of the value taken apart, 0 when it is not known. A target is another pattern, the
// identifier of a new binding, or in an assignment any place.
import * as q from "lith:native:checker";
import { bindingKey, bindingRest, elements, expression, forInitializer, forOfElementType, initializer, kind, left, nodeName, operator, properties, right, shorthandDefault, shorthandValue, text, typeAt, typeFlags, isAssignable, type Node } from "../checker.gen.ts";
import {
  K_ArrayLiteralExpression, K_BinaryExpression, K_ComputedPropertyName, K_EqualsToken, K_Identifier, K_ObjectBindingPattern, K_ObjectLiteralExpression, K_OmittedExpression, K_PrivateIdentifier, K_PropertyAssignment,
  K_ShorthandPropertyAssignment, K_SpreadAssignment, K_SpreadElement, TF_Any,
} from "../flags.gen.ts";
import { FLAG_PAT_REST, TK_IDENT, TK_PAT_ARRAY, TK_PAT_ELEM, TK_PAT_OBJECT, TK_PAT_PROP } from "../../../hir/schema.ts";
import { DECL_GLOBAL } from "../../../hir/tree/segment.ts";
import { isStringDictKey } from "../nodes.ts";
import { expr, target } from "./expressions.ts";
import { reference } from "./reads.ts";
import { kindText } from "./unit.ts";
import type { Writer } from "./writer.ts";

/** A binding pattern; each name gets a binding of kind `bind`, unless it has one already. */
export function bindingPattern(w: Writer, n: Node, bind: number): number {
  const { u } = w, { seg } = u, p = u.pos(n), type = w.typeAt(n), isObject = kind(n) === K_ObjectBindingPattern, items: number[] = [];
  for (const e of elements(n)) {
    if (kind(e) === K_OmittedExpression || !nodeName(e)) {
      items.push(seg.node(TK_PAT_ELEM, 0, 0, 0, 0, u.pos(e)));
      continue;
    }
    const isRest = bindingRest(e) !== 0, key = isObject && !isRest ? patternKey(w, n, bindingKey(e) || nodeName(e)) : NO_KEY;
    if (key === undefined) continue;
    const to = boundTarget(w, e, bind), init = initializer(e) ? expr(w, initializer(e)) : 0, flags = isRest ? FLAG_PAT_REST : 0;
    items.push(isObject ? seg.struct(TK_PAT_PROP, flags, 0, key.name, [to, init, key.computed], u.pos(e)) : seg.node(TK_PAT_ELEM, flags, 0, to, init, u.pos(e)));
  }
  return seg.slice(isObject ? TK_PAT_OBJECT : TK_PAT_ARRAY, 0, type, items, p);
}
function boundTarget(w: Writer, e: Node, as: number): number {
  const name = nodeName(e);
  if (kind(name) !== K_Identifier) return bindingPattern(w, name, as);
  const sym = w.u.symbolOf(e);
  let bind = w.binds.get(sym);
  const type = bind === undefined ? w.typeOfSymbol(sym) : w.u.seg.bindType(bind);
  bind ??= w.bind(sym, text(name), type, as, 0);
  return w.u.seg.node(TK_IDENT, 0, type, bind, w.str(text(name)), w.u.pos(name));
}

/** The name of the property, or the expression of a string-typed key of a dictionary that is no plain constant */
interface PatternKey { readonly name: number; readonly computed: number }
const NO_KEY: PatternKey = { name: 0, computed: 0 };
function patternKey(w: Writer, pattern: Node, key: Node): PatternKey | undefined {
  const name = w.names.memberName(key);
  if (kind(key) === K_ComputedPropertyName && (name === undefined || !w.names.isPlainKey(key)) && isStringDictKey(w.u.c, pattern, key)) return { name: 0, computed: expr(w, expression(key)) };
  if (name !== undefined && kind(key) !== K_PrivateIdentifier) return { name: w.str(name), computed: 0 };
  w.u.unsupported(key, "a non-constant computed key in a destructuring pattern");
  return undefined;
}

/** Declares the names of a pattern at the top level of the module as its globals. */
export function declarePattern(w: Writer, pattern: Node, bind: number, isExported: boolean): void {
  for (const e of elements(pattern)) {
    const name = kind(e) === K_OmittedExpression ? 0 as Node : nodeName(e);
    if (!name) continue;
    if (kind(name) !== K_Identifier) {
      declarePattern(w, name, bind, isExported);
      continue;
    }
    const sym = w.u.symbolOf(e), type = w.typeOfSymbol(sym), ref = w.u.seg.addDecl(text(name), text(name), DECL_GLOBAL, type, 0);
    w.refs.set(e, ref);
    w.bind(sym, text(name), type, bind, ref);
    if (isExported) w.u.seg.addExport(text(name), ref, "", 0);
  }
}

/** The left side of `[a, b] = …`, `({ x, y: o.p } = …)` */
export function assignPattern(w: Writer, n: Node, type: number): number {
  const { u } = w, { seg } = u, p = u.pos(n), items: number[] = [];
  if (kind(n) === K_ArrayLiteralExpression) {
    for (const e of elements(n)) {
      if (kind(e) === K_OmittedExpression) items.push(seg.node(TK_PAT_ELEM, 0, 0, 0, 0, u.pos(e)));
      else if (kind(e) === K_SpreadElement) items.push(seg.node(TK_PAT_ELEM, FLAG_PAT_REST, 0, assignedTarget(w, expression(e)), 0, u.pos(e)));
      else items.push(seg.node(TK_PAT_ELEM, 0, 0, ...withDefault(w, e), u.pos(e)));
    }
    return seg.slice(TK_PAT_ARRAY, 0, type, items, p);
  }
  for (const m of properties(n)) {
    const at = u.pos(m);
    switch (kind(m)) {
      case K_PropertyAssignment: {
        const key = patternKey(w, n, nodeName(m));
        if (key !== undefined) items.push(seg.struct(TK_PAT_PROP, 0, 0, key.name, [...withDefault(w, initializer(m)), key.computed], at));
        break;
      }
      case K_ShorthandPropertyAssignment: {
        const to = reference(w, nodeName(m), shorthandValue(u.c, m)), init = shorthandDefault(m) ? expr(w, shorthandDefault(m)) : 0;
        items.push(seg.struct(TK_PAT_PROP, 0, 0, w.str(text(nodeName(m))), [to, init, 0], at));
        break;
      }
      case K_SpreadAssignment: items.push(seg.struct(TK_PAT_PROP, FLAG_PAT_REST, 0, 0, [assignedTarget(w, expression(m)), 0, 0], at)); break;
      default: u.unsupported(m, "destructuring assignment member of the form " + kindText(m));
    }
  }
  return seg.slice(TK_PAT_OBJECT, 0, type, items, p);
}
function assignedTarget(w: Writer, of: Node): number {
  const n = target(of);
  return kind(n) === K_ObjectLiteralExpression || kind(n) === K_ArrayLiteralExpression ? assignPattern(w, n, 0) : expr(w, n);
}
/** `target = default` in an assignment pattern */
function withDefault(w: Writer, of: Node): readonly [number, number] {
  const n = target(of);
  if (kind(n) !== K_BinaryExpression || operator(n) !== K_EqualsToken) return [assignedTarget(w, n), 0];
  const to = assignedTarget(w, left(n));
  return [to, expr(w, right(n))];
}
/** The left side of a for-of or for-in over existing bindings */
export function loopTarget(w: Writer, st: Node): number {
  const n = target(forInitializer(st));
  if (kind(n) !== K_ObjectLiteralExpression && kind(n) !== K_ArrayLiteralExpression) return expr(w, n);
  const element = forOfElementType(w.u.c, st);
  return assignPattern(w, n, typeFlags(element) & TF_Any ? w.anyAt(n) : w.types.of(element));
}

/**
 * `n` is taken apart by a pattern. An array literal that holds a read which is out of date is written with the types that its elements can
 * have: a release build lays a tuple out by its type. Nothing else sees it.
 */
export function widenLiteral(w: Writer, n: Node): void {
  if (kind(n) !== K_ArrayLiteralExpression) return;
  const { c } = w.u, all = elements(n);
  let stale = false;
  for (const e of all) {
    if (kind(e) === K_SpreadElement || kind(e) === K_OmittedExpression) return;
    widenLiteral(w, e);
    const t = w.stored.typeOf(e), flow = typeAt(c, e);
    if (t !== flow && !isAssignable(c, t, flow)) stale = true;
  }
  const type = typeAt(c, n);
  if (!stale || !type) return;
  for (const e of all) q.push(c, w.stored.typeOf(e));
  w.override.set(n, w.u.within(n, () => w.types.of(q.literalType(c, type) as typeof type)));
}
