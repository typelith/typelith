// JSX, with `jsx: react-jsx` and a `jsxImportSource`. An element is written as it was checked, with a reference to the `jsx` export of the
// jsx-runtime module: a macro that registered that export rewrites it in t2-macro, and one that no macro takes is TSS0011 there. The text of
// children follows the whitespace rule of the react-jsx transform.
import * as q from "lith:native:checker";
import { expression, initializer, kind, jsxAttributes, jsxChildren, jsxOpening, jsxTag, nodeName, properties, restOfJsx, text, type Node, type Sym } from "../checker.gen.ts";
import { K_Identifier, K_JsxElement, K_JsxExpression, K_JsxNamespacedName, K_JsxSpreadAttribute, K_JsxText, K_StringLiteral } from "../flags.gen.ts";
import { HK_LIT_STR, TK_JSX_ATTR, TK_JSX_ELEM, TK_JSX_FRAG, TK_JSX_SPREAD, TK_SPREAD } from "../../../hir/schema.ts";
import { IMP_TYPE } from "../../../hir/tree/segment.ts";
import { unalias } from "../nodes.ts";
import { expr } from "./expressions.ts";
import type { Writer } from "./writer.ts";

function factory(w: Writer, n: Node): number {
  if (w.jsxFactory !== 0) return w.jsxFactory;
  const { u } = w, file = q.jsxRuntime(u.c) as Node;
  if (!file) {
    u.report(n, "TSS0001", "JSX needs `jsx: react-jsx` with a `jsxImportSource` whose jsx-runtime module resolves");
    return 0;
  }
  const key = w.needs(file), [as, type] = w.importedAs(unalias(u.c, q.moduleMember(u.c, file, "jsx") as Sym));
  if (as === IMP_TYPE) {
    u.report(n, "TSS0001", `the jsx-runtime module ${JSON.stringify(key)} exports no value \`jsx\``);
    return 0;
  }
  return w.jsxFactory = w.importRef(key, "jsx", as, type);
}
const nameText = (n: Node): string => kind(n) === K_JsxNamespacedName ? q.namespacedName(n) : text(n);
const literal = (w: Writer, v: string, at: Node): number => w.u.seg.node(HK_LIT_STR, 0, w.u.types.string(v), w.str(v), 0, w.u.pos(at));

export function jsxElement(w: Writer, n: Node): number {
  const { u } = w, opening = kind(n) === K_JsxElement ? jsxOpening(n) : n, name = jsxTag(opening), runtime = factory(w, n);
  u.seg.hasMacros = true;
  const isIntrinsic = kind(name) === K_JsxNamespacedName || kind(name) === K_Identifier && q.isIntrinsicJsx(text(name));
  const tag = isIntrinsic ? literal(w, nameText(name), name) : expr(w, name), typeArgs = isIntrinsic ? [] : w.typeArguments(opening);
  const args = [...attributes(w, jsxAttributes(opening)), ...(kind(n) === K_JsxElement ? childNodes(w, jsxChildren(n)) : [])];
  return u.seg.jsx(TK_JSX_ELEM, w.typeAt(n), tag, runtime, args, typeArgs, u.pos(n));
}
export function jsxFragment(w: Writer, n: Node): number {
  const runtime = factory(w, n);
  w.u.seg.hasMacros = true;
  const type = w.typeAt(n);
  return w.u.seg.headSlice(TK_JSX_FRAG, 0, type, runtime, childNodes(w, jsxChildren(n)), w.u.pos(n));
}

function attributes(w: Writer, all: Node): number[] {
  const { u } = w, { seg } = u, out: number[] = [];
  for (const a of all ? properties(all) : []) {
    const p = u.pos(a);
    if (kind(a) === K_JsxSpreadAttribute) {
      const type = w.typeAt(expression(a));
      out.push(seg.node(TK_JSX_SPREAD, 0, type, expr(w, expression(a)), 0, p));
      continue;
    }
    const name = nameText(nodeName(a)), init = initializer(a);
    let value = 0, type = u.types.boolean(true);
    if (init && kind(init) === K_StringLiteral) {
      const v = q.jsxAttributeText(text(init));
      type = u.types.string(v);
      value = literal(w, v, init);
    } else if (init) {
      const e = kind(init) === K_JsxExpression ? expression(init) : init;
      if (!e) {
        u.report(init, "TSS0001", `JSX attribute ${JSON.stringify(name)} has an empty expression`);
        continue;
      }
      value = expr(w, e);
      type = w.typeAt(e); // after the value, which can be wider than the checker says
    }
    out.push(seg.node(TK_JSX_ATTR, 0, type, value, w.str(name), p));
  }
  return out;
}
function childNodes(w: Writer, all: readonly Node[]): number[] {
  const { u } = w, out: number[] = [];
  for (const k of all) {
    if (kind(k) === K_JsxText) {
      const v = q.jsxChildText(k);
      if (v !== "") out.push(literal(w, v, k));
    } else if (kind(k) !== K_JsxExpression) out.push(expr(w, k));
    else if (expression(k)) {
      const v = expr(w, expression(k));
      out.push(restOfJsx(k) ? u.seg.node(TK_SPREAD, 0, w.typeAt(expression(k)), v, 0, u.pos(k)) : v);
    }
  }
  return out;
}
