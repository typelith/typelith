// Object literals. A plain one is HK_OBJECT_LIT with its entries in source order; a spread is copied where it stands.
//
// A literal with an accessor or with a method that uses `this` is an instance of an anonymous final class: a DECL_CLASS "<around>.$obj"
// (DECL_FLAG_LITERAL), whose TK_CLASS_DECL joins the roots of the module, and the literal is `new $obj(v1, …, vn)`.
//   - A property, a shorthand and a method without `this` are fields: their values are arguments of the constructor, evaluated where the literal
//     stands. A generic function, which no parameter can be, is passed as `unknown` and checked. The other members are methods and accessors of the class. Each own key has DECL_FLAG_ENUMERABLE, so that the order of the
//     declarations is the key order of the literal.
//   - `this` in the members has the class as its type. A member body names the locals around it as they are: t6-closures makes the instance
//     carry the captures.
//   - With a spread, the entries stay in order on an HK_OBJECT_LIT with the type of the class: t5 allocates the receiver once and copies each
//     source at its turn, and the constructor only establishes the identity of the class.
import {
  contextualType, expression, indexInfosOf, indexKeyType, initializer, kind, nodeName, nonNullable, properties, propertyOf, symbolName, text, typeAt, typeFlags, typeOfSymbol, type Node, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_ComputedPropertyName, K_GetAccessor, K_MethodDeclaration, K_PropertyAssignment, K_SetAccessor, K_ShorthandPropertyAssignment, K_SpreadAssignment, TF_Object, TF_String,
} from "../flags.gen.ts";
import {
  ASSERT_AS, FLAG_OBJECT_DICT, HK_BLOCK, HK_EXPR_STMT, HK_LIT_STR, HK_OBJECT_LIT, HK_OBJ_ACCESSOR, HK_OBJ_PROP, HK_PROP, HK_SEQ, HK_THIS, TK_ASSIGN, TK_CLASS_DECL, TK_FN_EXPR, TK_IDENT, TK_NEW, TK_OBJ_COMPUTED, TK_OBJ_METHOD,
  TK_OBJ_SHORTHAND, TK_OBJ_SPREAD, TK_TYPE_ASSERT,
} from "../../../hir/schema.ts";
import { BIND_CLASS, BIND_PARAM } from "../../../hir/shared/bind-kinds.ts";
import { DECL_CLASS, DECL_CTOR, DECL_FIELD, DECL_FLAG_ENUMERABLE, DECL_FLAG_LITERAL, DECL_METHOD } from "../../../hir/tree/segment.ts";
import { TY_STRING, TY_UNKNOWN } from "../../../hir/types/type-tags.ts";
import { isComputedDataKey } from "../nodes.ts";
import { accessor } from "./classes.ts";
import { expr } from "./expressions.ts";
import { functionNode, functionValue } from "./functions.ts";
import { isLiteralClass, memberPath, needsObject } from "./names.ts";
import { shorthand } from "./reads.ts";
import { kindText } from "./unit.ts";
import type { Writer } from "./writer.ts";

/** The number of members before a computed entry is in the flags of its node. */
const MOST_BEFORE = 0xffff;

function hasStringIndex(w: Writer, of: Type): boolean {
  const t = of ? nonNullable(w.u.c, of) : of;
  return t !== 0 && (typeFlags(t) & TF_Object) !== 0 && indexInfosOf(w.u.c, t).some((i) => (typeFlags(indexKeyType(i)) & TF_String) !== 0);
}
/** The key and the value of a computed entry, evaluated in this order; undefined for one that has a name. `constant`: its key is one. */
function computedEntry(w: Writer, literal: Node, prop: Node, constant: boolean): readonly [number, number] | undefined {
  const name = nodeName(prop);
  if (kind(name) !== K_ComputedPropertyName || constant && w.names.isPlainKey(name) || !isComputedDataKey(w.u.c, literal, prop)) return undefined;
  const key = expr(w, expression(name));
  return [key, expr(w, initializer(prop))];
}
function spread(w: Writer, prop: Node, before: number): number {
  const v = expr(w, expression(prop));
  return w.u.seg.node(TK_OBJ_SPREAD, 0, w.u.seg.typeOf(v), v, before, w.u.pos(prop));
}

export function objectLiteral(w: Writer, n: Node): number {
  if (isLiteralClass(w.u, n)) return literalClass(w, n);
  const { u } = w, { c, seg } = u, entries: number[] = [];
  for (const m of properties(n)) {
    const p = u.pos(m), name = kind(m) === K_SpreadAssignment ? 0 as Node : nodeName(m);
    switch (kind(m)) {
      case K_PropertyAssignment: {
        const key = w.names.memberName(name), computed = computedEntry(w, n, m, key !== undefined);
        if (computed !== undefined) entries.push(seg.node(TK_OBJ_COMPUTED, 0, seg.typeOf(computed[1]), ...computed, p));
        else if (key === undefined) u.unsupported(m, "a non-constant computed property key (requires a string-indexed literal and a string / number key)");
        else {
          const v = expr(w, initializer(m));
          entries.push(seg.node(HK_OBJ_PROP, 0, seg.typeOf(v), v, w.str(key), p));
        }
        break;
      }
      case K_ShorthandPropertyAssignment: {
        const v = shorthand(w, m);
        entries.push(seg.node(TK_OBJ_SHORTHAND, 0, seg.typeOf(v), v, w.str(text(name)), p));
        break;
      }
      case K_SpreadAssignment: entries.push(spread(w, m, 0)); break;
      case K_MethodDeclaration: {
        const key = w.names.memberName(name);
        if (key === undefined) {
          u.unsupported(m, "a computed or numeric property key");
          break;
        }
        const type = w.typeAt(m), fn = functionValue(w, m, type);
        entries.push(seg.node(TK_OBJ_METHOD, 0, type, fn, w.str(key), p));
        break;
      }
      default: u.unsupported(m, "object literal member of the form " + kindText(m));
    }
  }
  // The literal keeps its precise type and its entries for macros; after their expansion t5 chooses ordered writes for an indexed object.
  const isIndexed = hasStringIndex(w, contextualType(c, n)) || hasStringIndex(w, typeAt(c, n));
  return seg.slice(HK_OBJECT_LIT, isIndexed ? FLAG_OBJECT_DICT : 0, w.typeAt(n), entries, u.pos(n));
}

/**
 * The order in which V8 defines the members after a leading spread: accessors with a constant name go to the end of the run that the next
 * spread or computed name closes. Only the definitions move, never the evaluation of values.
 */
function definitionOrder(all: readonly Node[]): readonly Node[] {
  if (all[0] === undefined || kind(all[0]) !== K_SpreadAssignment) return all;
  const closes = all.findIndex((m, i) => i > 0 && (kind(m) === K_SpreadAssignment || kind(nodeName(m)) === K_ComputedPropertyName));
  const run = closes < 0 ? all : all.slice(0, closes), isAccessor = (m: Node): boolean => kind(m) === K_GetAccessor || kind(m) === K_SetAccessor;
  return [...run.filter((m) => !isAccessor(m)), ...run.filter(isAccessor), ...all.slice(run.length)];
}

interface Parameter { readonly name: string; readonly type: number; readonly value: number; readonly pos: number }
/** `parameter` is the last writer of the field. */
interface Field { readonly key: string; readonly type: number; parameter: number; readonly pos: number }

function literalClass(w: Writer, n: Node): number {
  const { u } = w, { c, seg, types } = u, p = u.pos(n), path = w.names.localPath(n), all = properties(n);
  if (path === "") return w.unsupported(n, "an object literal with accessors or `this` methods in this position");
  const type = types.classOf(`${u.keyOf(n)}#${path}`, []), ref = seg.addDecl(path, "$obj", DECL_CLASS, type, DECL_FLAG_LITERAL), bind = w.bind(0 as Sym, "$obj", type, BIND_CLASS, ref);
  w.literalClasses.set(n, type);
  const own = w.stored.typeOf(n), context = contextualType(c, n), ordered = all.some((m) => kind(m) === K_SpreadAssignment);
  /** The type of the value that `m` writes */
  const writtenType = (m: Node): number => {
    const sym = u.symbolOf(m), wider = own === typeAt(c, n) || !sym ? 0 : propertyOf(c, own, symbolName(sym));
    return w.typeOfSymbol(wider || sym);
  };
  const entries: number[] = [], params: Parameter[] = [], fields = new Map<string, Field>(), methods = new Set<string>(), members: number[] = [], accessors = new Map<string, number>();
  let before = 0, afterSpread = false; // `before` counts the static members that are no indices: the runtime moves indices to the front
  /** The field of a key is declared at its first writer, with the type of its context when there is one. */
  const field = (key: string, written: number, pos: number): void => {
    const known = fields.get(key);
    if (known !== undefined) {
      known.parameter = params.length - 1;
      return;
    }
    const sym = (context ? propertyOf(c, context, key) : 0) || propertyOf(c, own, key), of = sym ? w.types.of(typeOfSymbol(c, sym)) : written;
    fields.set(key, { key, type: of, parameter: params.length - 1, pos });
    seg.addDecl(memberPath(path, key, false), key, DECL_FIELD, of, DECL_FLAG_ENUMERABLE, ref);
  };
  const around = u.at;
  for (const m of definitionOrder(all)) {
    u.at = m;
    const at = u.pos(m);
    if (kind(m) === K_SpreadAssignment) {
      entries.push(spread(w, m, before));
      afterSpread = true;
      continue;
    }
    const key = w.names.memberName(nodeName(m)), isMember = needsObject(u, m);
    if (key === undefined) {
      u.unsupported(m, "a non-constant computed property key");
      continue;
    }
    // After a spread the key may be there already, at an earlier place: it is written to the same table as the copied ones.
    const isDynamic = afterSpread && !fields.has(key) && !isMember;
    if (ordered && !isDynamic && !methods.has(key) && !fields.has(key) && !(/^(?:0|[1-9]\d{0,9})$/.test(key) && Number(key) < 0xffffffff)) before++;
    if (isMember && kind(m) === K_MethodDeclaration) {
      methods.add(key);
      const of = w.typeOfSymbol(u.symbolOf(m)), method = seg.addDecl(memberPath(path, key, false), key, DECL_METHOD, of, DECL_FLAG_ENUMERABLE, ref), fn = functionNode(w, m, TK_FN_EXPR, method, of);
      seg.setBody(method, fn);
      members.push(fn);
      continue;
    }
    if (isMember) {
      methods.add(key);
      const fn = accessor(w, m, ref, path, key, DECL_FLAG_ENUMERABLE).body;
      if (fn !== 0) addAccessor(w, members, accessors, key, m, fn, key, 0);
      continue;
    }
    let written: number, v: number;
    if (kind(m) === K_PropertyAssignment) {
      written = writtenType(m);
      const computed = computedEntry(w, n, m, true);
      v = computed === undefined ? expr(w, initializer(m)) : seg.node(HK_SEQ, 0, seg.typeOf(computed[1]), ...computed, at); // evaluating the key can have effects
    } else if (kind(m) === K_ShorthandPropertyAssignment) {
      written = writtenType(m);
      v = shorthand(w, m);
    } else if (kind(m) === K_MethodDeclaration) {
      written = w.typeAt(m);
      v = functionValue(w, m, written);
    } else {
      u.unsupported(m, "object literal member of the form " + kindText(m));
      continue;
    }
    if (isDynamic) {
      if (before > MOST_BEFORE) u.unsupported(m, `more than ${MOST_BEFORE} static members before a computed entry`);
      else {
        const name = seg.node(HK_LIT_STR, 0, types.prim(TY_STRING), w.str(key), 0, at);
        entries.push(seg.node(TK_OBJ_COMPUTED, before, written, name, v, at));
      }
      continue;
    }
    if (ordered) entries.push(seg.node(HK_OBJ_PROP, 0, written, v, w.str(key), at));
    else params.push({ name: key, type: types.higherRank(written, true) === undefined ? written : types.prim(TY_UNKNOWN), value: v, pos: at });
    field(key, written, at);
  }
  u.at = around;
  for (const key of fields.keys()) if (methods.has(key)) return w.unsupported(n, `a data property and a method or accessor with the same key ${JSON.stringify(key)}`);

  const ctorType = types.func([{ typeParams: [], params: params.map((a) => ({ name: a.name, type: a.type, optional: false, rest: false })), result: type, receiver: 0 }]);
  const ctor = seg.addDecl(path + ".constructor", "constructor", DECL_CTOR, ctorType, 0, ref), binds: number[] = [], slots: number[] = [], statements: number[] = [];
  for (const a of params) {
    const b = w.bind(0 as Sym, a.name, a.type, BIND_PARAM, ctor);
    binds.push(b);
    slots.push(seg.node(TK_IDENT, 0, a.type, b, w.str(a.name), a.pos));
  }
  if (!ordered) for (const f of fields.values()) {
    const a = params[f.parameter]!, value = seg.node(TK_IDENT, 0, a.type, binds[f.parameter]!, w.str(a.name), f.pos);
    const from = a.type === f.type || types.tag(a.type) !== TY_UNKNOWN ? value : seg.node(TK_TYPE_ASSERT, 0, f.type, value, ASSERT_AS, f.pos), to = seg.node(HK_PROP, 0, f.type, seg.node(HK_THIS, 0, type, 0, 0, f.pos), w.str(f.key), f.pos);
    statements.push(seg.node(HK_EXPR_STMT, 0, 0, seg.node(TK_ASSIGN, 0, f.type, to, from, f.pos), 0, f.pos));
  }
  const code = seg.headSlice(TK_FN_EXPR, 0, ctorType, ctor, [seg.slice(HK_BLOCK, 0, 0, statements, p), ...slots], p);
  seg.setBody(ctor, code);
  w.classDeclarations.push(seg.headSlice(TK_CLASS_DECL, 0, 0, ref, [0, code, ...members], p));
  if (ordered) return seg.slice(HK_OBJECT_LIT, 0, type, entries, p);
  return seg.call(TK_NEW, 0, type, seg.node(TK_IDENT, 0, type, bind, w.str("$obj"), p), params.map((a) => a.value), [], p);
}

/** The getter and the setter of one property share a node HK_OBJ_ACCESSOR(name, [getter, setter]), at the place of the first. */
export function addAccessor(w: Writer, members: number[], known: Map<string, number>, key: string, m: Node, fn: number, name: string, flags: number): void {
  const slot = kind(m) === K_SetAccessor ? 1 : 0, pair = known.get(key);
  if (pair !== undefined) {
    w.u.seg.setSlot(pair, slot, fn);
    return;
  }
  const node = w.u.seg.struct(HK_OBJ_ACCESSOR, flags, 0, w.str(name), slot === 0 ? [fn, 0] : [0, fn], w.u.pos(m));
  known.set(key, node);
  members.push(node);
}
