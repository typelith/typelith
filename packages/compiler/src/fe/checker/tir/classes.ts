// Classes. TK_CLASS_DECL(class, [super, members…]) for a declaration and for a const class alias (`const C = class {…}`), TK_CLASS_EXPR for any
// other class expression. The members, in source order: field initializers (HK_OBJ_PROP), the constructor and methods (TK_FN_EXPR, also the
// body of their declaration), pairs of accessors (HK_OBJ_ACCESSOR), static blocks (HK_BLOCK).
//
// Each member has a declaration that the class owns: DECL_FIELD, DECL_METHOD, DECL_CTOR, DECL_GETTER / DECL_SETTER; DECL_SUPER has the base
// class with its type arguments as its type. Parameter properties are declared before the fields of the body, as TypeScript emits them, and are
// assigned at the start of the constructor, or right after `super(…)`.
//
// The methods of a class are compiled once per class, not per evaluation of the function around it: a local class or a class expression must
// not capture locals of that function (TSS1010).
import * as q from "lith:native:checker";
import {
  baseTypesOf, body, combinedNodeFlags, declarations, declaredType, end, expression, fileOf, hasModifier, heritageClause, heritageTypes, initializer, isAssignable, isEntityName, isPartOfTypeNode, isSuperCall, kind, members as membersOf, modifierFlags,
  modifiers, nodeFlags, nodeName, parameters, parent, pos, propertyOf, signatureOf, staticBlock, statements, symbolAt, symbolFlags, symbolName, text, typeAt, typeFlags, typeNode, typeOfSymbol, typeSymbol, undefinedType, valueDeclaration,
  type Node, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_ClassDeclaration, K_ClassStaticBlockDeclaration, K_Constructor, K_Decorator, K_ExpressionStatement, K_ExtendsKeyword, K_GetAccessor, K_Identifier, K_MethodDeclaration, K_PrivateIdentifier, K_PropertyAccessExpression,
  K_PropertyDeclaration, K_SemicolonClassElement, K_SetAccessor, K_SourceFile, K_VariableDeclaration, MF_Abstract, MF_Accessor, MF_Ambient, MF_ParameterPropertyModifier, MF_Private, MF_Protected, MF_Readonly, MF_Static, NF_Ambient,
  SF_Alias, SF_Class, SF_Function, SF_Variable, TF_Undefined, TF_Unknown, TF_Void,
} from "../flags.gen.ts";
import {
  ASSERT_AS, HK_BLOCK, HK_EXPR_STMT, HK_LIT_BOOL, HK_LIT_UNDEF, HK_OBJ_ACCESSOR, HK_OBJ_PROP, HK_PROP, HK_RETURN, HK_THIS, TK_ASSIGN, TK_CLASS_EXPR, TK_DECORATOR, TK_FN_EXPR, TK_IDENT, TK_TYPE_ASSERT,
} from "../../../hir/schema.ts";
import { BIND_CLASS, BIND_PARAM } from "../../../hir/shared/bind-kinds.ts";
import {
  DECL_CLASS, DECL_CTOR, DECL_FIELD, DECL_FLAG_ABSTRACT, DECL_FLAG_AMBIENT, DECL_FLAG_ANONYMOUS, DECL_FLAG_AUTO_ACCESSOR, DECL_FLAG_HASH_PRIVATE, DECL_FLAG_HIDDEN, DECL_FLAG_NON_ENUMERABLE, DECL_FLAG_PRIVATE,
  DECL_FLAG_PROTECTED, DECL_FLAG_READONLY, DECL_FLAG_REFLECT, DECL_FLAG_STATIC, DECL_GETTER, DECL_METHOD, DECL_SETTER, DECL_SUPER, brandFieldName, storageFieldName,
} from "../../../hir/tree/segment.ts";
import { TY_BOOLEAN, TY_UNDEFINED, TY_UNKNOWN, TY_VOID } from "../../../hir/types/type-tags.ts";
import { decoratorTargets, isLibraryMark } from "../decorators.ts";
import { aliasedClass, children, isClassLike, isLocalTo, referenced, unalias, unionMembers } from "../nodes.ts";
import { functionScope } from "../subset/context.ts";
import { bodyUsesThis, usesThis } from "../this.ts";
import { expr } from "./expressions.ts";
import { functionNode, predeclare } from "./functions.ts";
import { aliasOf, getterPath, memberPath, setterPath, superPath } from "./names.ts";
import { addAccessor } from "./objects.ts";
import { block, statement } from "./statements.ts";
import { kindText } from "./unit.ts";
import { isOverload, type Writer } from "./writer.ts";

// ---- declarations

export const memberFlags = (m: Node): number => {
  const f = modifierFlags(m), name = nodeName(m);
  return (f & MF_Static ? DECL_FLAG_STATIC : 0) | (f & MF_Private ? DECL_FLAG_PRIVATE : 0) | (f & MF_Protected ? DECL_FLAG_PROTECTED : 0) | (f & MF_Readonly ? DECL_FLAG_READONLY : 0) | (f & MF_Abstract ? DECL_FLAG_ABSTRACT : 0)
    | (f & MF_Ambient ? DECL_FLAG_AMBIENT : 0) | (name && kind(name) === K_PrivateIdentifier ? DECL_FLAG_HASH_PRIVATE : 0);
};
/** The variance of the type parameters of a class or an interface goes beside its declaration. */
export function declareVariance(w: Writer, ref: number, declared: Type): void {
  const count = q.variances(w.u.c, declared), codes = Array.from({ length: count }, (_, i) => q.outAt(w.u.c, i));
  if (codes.length > 0) w.u.seg.setSideWords(ref, codes);
}
function addClass(w: Writer, at: Node, sym: Sym, path: string, name: string, flags: number): readonly [number, number] {
  const type = w.u.within(at, () => w.declaredType(sym)), ref = w.u.seg.addDecl(path, name, DECL_CLASS, type, flags);
  declareVariance(w, ref, declaredType(w.u.c, sym));
  return [ref, type];
}
export function declareClass(w: Writer, d: Node, path: string): void {
  const sym = w.u.symbolOf(d), name = text(nodeName(d)), [ref, type] = addClass(w, d, sym, path, name, 0);
  w.refs.set(d, ref);
  w.bind(sym, name, type, BIND_CLASS, ref);
}
/** The name that a class expression carries, and its flags: the "$class" of a path is only a key. */
function expressionName(w: Writer, cls: Node): readonly [string, number] {
  const name = w.names.evaluationName(cls);
  return [name, name === "" ? DECL_FLAG_ANONYMOUS : 0];
}
/** `const C = class {…}` declares a class: `C.x` and `new C()` are static accesses and direct constructions, as for `class C {…}`. */
export function declareAlias(w: Writer, d: Node, cls: Node, path: string): void {
  const sym = w.u.symbolOf(cls), [name, flags] = expressionName(w, cls), [ref, type] = addClass(w, d, sym, path, name, flags);
  w.refs.set(cls, ref);
  w.refs.set(d, ref);
  w.bind(w.u.symbolOf(d), text(nodeName(d)), type, BIND_CLASS, ref);
  if (nodeName(cls)) w.bind(sym, text(nodeName(cls)), type, BIND_CLASS, ref);
}
export function classExpression(w: Writer, n: Node): number {
  if (w.refs.has(n)) return w.unsupported(n, "a const class alias in this position"); // its statement writes it
  const path = w.names.localPath(n), sym = w.u.symbolOf(n);
  if (path === "" || !sym) return w.unsupported(n, "a class expression in this position");
  checkCaptures(w, n);
  const [name, flags] = expressionName(w, n), [ref, type] = addClass(w, w.u.at, sym, path, name, flags);
  w.refs.set(n, ref);
  if (nodeName(n)) w.bind(sym, text(nodeName(n)), type, BIND_CLASS, ref);
  return classNode(w, n, TK_CLASS_EXPR, w.typeAt(n));
}

/** Reports the first local of a function around the class that it refers to. */
export function checkCaptures(w: Writer, cls: Node): void {
  const { u } = w, alias = aliasOf(cls);
  const visit = (n: Node): boolean => {
    if (isPartOfTypeNode(n)) return false;
    if (kind(n) === K_Identifier) {
      const sym = referenced(u.c, n), d = sym && symbolFlags(sym) & (SF_Variable | SF_Function) ? valueDeclaration(sym) : 0 as Node;
      const inside = d !== 0 && fileOf(d) === u.file && pos(d) >= pos(cls) && end(d) <= end(cls);
      // A const class alias of the module is a class declaration.
      if (d && !inside && fileOf(d) === u.file && isLocalTo(d, n, cls) && d !== alias && !(kind(functionScope(d)) === K_SourceFile && kind(d) === K_VariableDeclaration && aliasedClass(d) !== 0)) {
        u.report(n, "TSS1010", `a class declared in a function, block or loop, or a class expression, must not capture local \`${text(n)}\` around it (its methods are compiled once per class); declare the class outside and pass the value to its constructor`);
        return true;
      }
    }
    return children(u.c, n).some(visit);
  };
  children(u.c, cls).some(visit);
}

/** The class that an `extends` clause names: the declaration that its name is bound to, else that of its type; 0 when none is known */
export function baseClassRef(w: Writer, base: Node): number {
  const c = w.u.c, sym = symbolAt(c, expression(base));
  const ref = sym && symbolFlags(sym) & (SF_Class | SF_Alias) ? w.refOf(sym) : 0;
  if (ref !== 0) return ref;
  const t = typeAt(c, base), d = t && typeSymbol(t) ? valueDeclaration(typeSymbol(t)) : 0 as Node;
  return w.refs.get(d) ?? 0;
}
/** The expression names a class statically: an identifier, or a class in a namespace. */
function namesClass(w: Writer, e: Node): boolean {
  if (kind(e) === K_Identifier) return true;
  const sym = kind(e) === K_PropertyAccessExpression && isEntityName(e) ? symbolAt(w.u.c, e) : 0 as Sym;
  return sym !== 0 && (symbolFlags(sym) & SF_Class) !== 0;
}

// ---- the class

export function classNode(w: Writer, n: Node, as: number, type: number): number {
  const { u } = w, { c, seg, types } = u, ref = w.refs.get(n)!, path = seg.declPath(ref), self = seg.declType(ref), list = membersOf(n);
  if (hasModifier(n, MF_Abstract)) seg.addDeclFlags(ref, DECL_FLAG_ABSTRACT);
  if (isNonEnumerable(w, n)) seg.addDeclFlags(ref, DECL_FLAG_NON_ENUMERABLE);
  let base = 0;
  const ext = heritageClause(n, K_ExtendsKeyword);
  for (const t of ext ? heritageTypes(ext) : []) {
    if (!namesClass(w, expression(t))) {
      u.unsupported(t, "a computed base class");
      continue;
    }
    base = expr(w, expression(t));
    seg.addDecl(superPath(path), "", DECL_SUPER, w.typeAt(t), 0, ref);
  }
  for (const m of list) if (kind(m) === K_Constructor && body(m)) for (const p of parameterProperties(m)) {
    const name = text(nodeName(p));
    seg.addDecl(memberPath(path, name, false), name, DECL_FIELD, w.typeOfSymbol(u.symbolOf(p)), memberFlags(p) & ~DECL_FLAG_ABSTRACT, ref);
  }
  const late = w.names.lateBrands(n), members: number[] = [], accessors = new Map<string, number>(), dead = superseded(w, list);
  /** The hidden bit of a private member: `true` once the member is there */
  const brand = (m: Node, name: string): void => {
    const field = brandFieldName(name), unknown = types.prim(TY_UNKNOWN);
    seg.addDecl(memberPath(path, field, false), field, DECL_FIELD, unknown, DECL_FLAG_HIDDEN, ref);
    members.push(seg.node(HK_OBJ_PROP, 0, unknown, seg.node(HK_LIT_BOOL, 0, types.prim(TY_BOOLEAN), 1, 0, u.pos(m)), w.str(field), u.pos(m)));
  };
  // Private methods and accessors are there before the first field initializer runs.
  for (const m of list) if (late.has(m) && kind(m) !== K_PropertyDeclaration) brand(m, w.names.memberName(nodeName(m))!);

  const around = u.at;
  for (const m of list) {
    if (dead.has(m)) continue;
    u.at = m;
    const name = nodeName(m) ? w.names.memberName(nodeName(m)) : "", p = u.pos(m);
    if (name === undefined) {
      u.unsupported(m, "a computed or literal member name (other than a well-known symbol)");
      continue;
    }
    const flags = memberFlags(m) | (isReflected(w, m) ? DECL_FLAG_REFLECT : 0) | (isNonEnumerable(w, m) ? DECL_FLAG_NON_ENUMERABLE : 0), fixed = flags & DECL_FLAG_STATIC;
    switch (kind(m)) {
      case K_PropertyDeclaration:
        if (hasModifier(m, MF_Accessor)) {
          if (flags & DECL_FLAG_ABSTRACT) u.unsupported(m, "an abstract auto-accessor");
          else autoAccessor(w, m, n, ref, path, self, name, flags, members);
          continue;
        }
        field(w, m, n, ref, path, name, flags & DECL_FLAG_ABSTRACT ? flags | DECL_FLAG_AMBIENT : flags, members);
        if (late.has(m)) brand(m, name);
        continue;
      case K_Constructor: {
        if (!body(m)) continue; // an overload
        const of = w.types.ofSignature(signatureOf(c, m), self), ctor = seg.addDecl(path + ".constructor", "constructor", DECL_CTOR, of, 0, ref), outer = w.constructed;
        w.constructed = self;
        const fn = functionNode(w, m, TK_FN_EXPR, ctor, of);
        w.constructed = outer;
        seg.setBody(ctor, fn);
        members.push(fn);
        continue;
      }
      case K_MethodDeclaration: {
        const of = w.functionType(m, u.symbolOf(m)), at = memberPath(path, name, fixed !== 0);
        if (!body(m)) {
          if (flags & DECL_FLAG_ABSTRACT) seg.addDecl(at, name, DECL_METHOD, of, flags, ref);
          else if (!isOverload(u, m)) u.unsupported(m, "a method without a body");
          continue;
        }
        const method = seg.addDecl(at, name, DECL_METHOD, staticReceiver(w, m, flags, of), flags, ref), fn = functionNode(w, m, TK_FN_EXPR, method, of);
        seg.setBody(method, fn);
        members.push(fn);
        macroDecorators(w, m, method);
        continue;
      }
      case K_GetAccessor: case K_SetAccessor: {
        const { ref: of, body: fn } = accessor(w, m, ref, path, name, flags);
        if (fn === 0) continue;
        if (macros(w, m).length > 0) {
          macroDecorators(w, m, of);
          if (kind(m) === K_GetAccessor) {
            // The macro of a getter (`@cached get m()`) may store its value: a hidden slot of the class, undefined at first.
            const slot = storageFieldName(name), unknown = types.prim(TY_UNKNOWN);
            seg.addDecl(memberPath(path, slot, fixed !== 0), slot, DECL_FIELD, unknown, DECL_FLAG_HIDDEN | fixed, ref);
            members.push(seg.node(HK_OBJ_PROP, fixed, unknown, seg.node(HK_LIT_UNDEF, 0, types.prim(TY_UNDEFINED), 0, 0, p), w.str(slot), p));
          }
        }
        addAccessor(w, members, accessors, fixed !== 0 ? "static " + name : name, m, fn, name, fixed);
        continue;
      }
      case K_ClassStaticBlockDeclaration: members.push(block(w, staticBlock(m))); continue; // t6-classes runs it among the static initializers
      case K_SemicolonClassElement: continue;
      default: u.unsupported(m, "class member of the form " + kindText(m));
    }
  }
  u.at = around;
  return seg.headSlice(as, 0, type, ref, [base, ...members], u.pos(n));
}

/** Methods and accessors that a later member of the same name, kind and placement redefines: nothing can observe them. */
function superseded(w: Writer, all: readonly Node[]): ReadonlySet<Node> {
  const out = new Set<Node>(), last = new Map<string, Node>();
  for (const m of all) {
    if (kind(m) !== K_MethodDeclaration && kind(m) !== K_GetAccessor && kind(m) !== K_SetAccessor || !body(m)) continue;
    const path = w.names.segmentOf(m), before = path === undefined ? undefined : last.get(path);
    if (before !== undefined) out.add(before);
    if (path !== undefined) last.set(path, m);
  }
  return out;
}

/** Declaration files drop the type of a private member, which the checker then reads as `any`. No code outside the class reaches it. */
export function ambientMemberType(w: Writer, m: Node, sym: Sym): number {
  const isOpaque = (nodeFlags(m) & NF_Ambient) !== 0 && (modifierFlags(m) & MF_Private) !== 0 && !typeNode(m) && !initializer(m);
  return isOpaque ? w.u.types.prim(TY_UNKNOWN) : w.typeOfSymbol(sym);
}
function field(w: Writer, m: Node, cls: Node, ref: number, path: string, name: string, flags: number, members: number[]): void {
  const { u } = w, { seg } = u, sym = u.symbolOf(m), type = ambientMemberType(w, m, sym), fixed = flags & DECL_FLAG_STATIC, at = u.pos(m);
  const of = seg.addDecl(memberPath(path, name, fixed !== 0), name, DECL_FIELD, type, flags, ref);
  macroDecorators(w, m, of);
  // Without an initializer a static field still defines a property here, and so does an instance field that may have been written already.
  if (!initializer(m) && (flags & DECL_FLAG_AMBIENT || fixed === 0 && !redefines(w, cls, m, typeOfSymbol(u.c, sym)))) return;
  const v = initializer(m) ? expr(w, initializer(m)) : seg.node(HK_LIT_UNDEF, 0, u.types.prim(TY_UNDEFINED), 0, 0, at);
  members.push(seg.node(HK_OBJ_PROP, fixed, type, v, w.str(name), at));
}
/**
 * Defining the field stores undefined over a value that is there already. The constructor of a base class writes a field of its own or runs a
 * method of this class, and an initializer before the field can write it through `this`. A field that may not hold undefined keeps the value
 * until the constructor assigns it.
 */
function redefines(w: Writer, cls: Node, m: Node, type: Type): boolean {
  if (kind(nodeName(m)) === K_PrivateIdentifier || !unionMembers(type).some((t) => (typeFlags(t) & (TF_Undefined | TF_Void | TF_Unknown)) !== 0)) return false;
  if (heritageClause(cls, K_ExtendsKeyword) && baseMayWrite(w, cls, symbolName(w.u.symbolOf(m)))) return true;
  return membersOf(cls).some((o) => pos(o) < pos(m) && kind(o) === K_PropertyDeclaration && !hasModifier(o, MF_Static) && usesThis(w.u.c, initializer(o)));
}

/** Creating the base part of `cls` can write the field: a base class declares it, has a constructor or an initializer that uses `this`, or is not known. */
function baseMayWrite(w: Writer, cls: Node, name: string): boolean {
  const { u } = w, owner = u.symbolOf(cls), bases = owner ? baseTypesOf(u.c, declaredType(u.c, owner)) : [];
  return bases.length === 0 || bases.some((b) => {
    const sym = typeSymbol(b), d = sym ? valueDeclaration(sym) : 0 as Node;
    if (!d || !isClassLike(d) || combinedNodeFlags(d) & NF_Ambient) return true;
    if (membersOf(d).some((o) => kind(o) === K_Constructor
      || kind(o) === K_PropertyDeclaration && !hasModifier(o, MF_Static) && (symbolName(u.symbolOf(o)) === name || usesThis(u.c, initializer(o))))) return true;
    return heritageClause(d, K_ExtendsKeyword) !== 0 && baseMayWrite(w, d, name);
  });
}

/** Declares a getter or a setter and writes its function; `body` is 0 for an abstract one. */
export function accessor(w: Writer, m: Node, owner: number, path: string, name: string, flags: number): { readonly ref: number; readonly body: number } {
  const { u } = w, isSetter = kind(m) === K_SetAccessor, type = staticReceiver(w, m, flags, w.types.ofSignature(signatureOf(u.c, m)));
  const ref = u.seg.addDecl((isSetter ? setterPath : getterPath)(path, name, (flags & DECL_FLAG_STATIC) !== 0), name, isSetter ? DECL_SETTER : DECL_GETTER, type, flags, owner);
  if (!body(m)) {
    if (!(flags & DECL_FLAG_ABSTRACT)) u.unsupported(m, "an accessor without a body");
    return { ref, body: 0 };
  }
  const fn = functionNode(w, m, TK_FN_EXPR, ref, type);
  u.seg.setBody(ref, fn);
  return { ref, body: fn };
}
/** A static member that uses `this` or `super` takes the class value as its receiver: a caller passes the class that it calls it through. */
function staticReceiver(w: Writer, m: Node, flags: number, type: number): number {
  if (!(flags & DECL_FLAG_STATIC) || type === 0 || !isClassLike(parent(m)) || !bodyUsesThis(w.u.c, m)) return type;
  return w.u.types.withReceiver(type, w.types.classReceiver(w.u.symbolOf(parent(m))));
}

/**
 * `accessor m: T = init`: a hidden field `m$storage` with the initializer, and a getter and a setter that read and write it. With a decorator for
 * a macro the field is `unknown`, so that the macro can store there what it likes.
 */
function autoAccessor(w: Writer, m: Node, cls: Node, owner: number, path: string, self: number, name: string, flags: number, members: number[]): void {
  const { u } = w, { c, seg, types } = u, p = u.pos(m), t = typeOfSymbol(c, u.symbolOf(m)), type = w.types.of(t), decorated = macros(w, m).length > 0, fixed = flags & DECL_FLAG_STATIC;
  const slot = storageFieldName(name), held = decorated ? types.prim(TY_UNKNOWN) : type;
  seg.addDecl(memberPath(path, slot, fixed !== 0), slot, DECL_FIELD, held, DECL_FLAG_HIDDEN | fixed, owner);
  if (initializer(m)) members.push(seg.node(HK_OBJ_PROP, fixed, held, expr(w, initializer(m)), w.str(slot), p));
  else if (decorated || isAssignable(c, undefinedType(c), t)) members.push(seg.node(HK_OBJ_PROP, fixed, held, seg.node(HK_LIT_UNDEF, 0, types.prim(TY_UNDEFINED), 0, 0, p), w.str(slot), p));

  const receiver = fixed !== 0 ? w.types.classReceiver(u.symbolOf(cls)) : self;
  let getter = types.func([{ typeParams: [], params: [], result: type, receiver: 0 }]), setter = types.func([{ typeParams: [], params: [{ name: "v", type, optional: false, rest: false }], result: types.prim(TY_VOID), receiver: 0 }]);
  if (fixed !== 0) {
    getter = types.withReceiver(getter, receiver);
    setter = types.withReceiver(setter, receiver);
  }
  const place = (): number => seg.node(HK_PROP, 0, held, seg.node(HK_THIS, 0, receiver, 0, 0, p), w.str(slot), p);
  const get = seg.addDecl(getterPath(path, name, fixed !== 0), name, DECL_GETTER, getter, flags | DECL_FLAG_AUTO_ACCESSOR, owner);
  let value = place();
  if (decorated) value = seg.node(TK_TYPE_ASSERT, 0, type, value, ASSERT_AS, p);
  const read = seg.headSlice(TK_FN_EXPR, 0, getter, get, [seg.slice(HK_BLOCK, 0, 0, [seg.node(HK_RETURN, 0, 0, value, 0, p)], p)], p);
  seg.setBody(get, read);

  const set = seg.addDecl(setterPath(path, name, fixed !== 0), name, DECL_SETTER, setter, flags | DECL_FLAG_AUTO_ACCESSOR, owner), bind = seg.addBind("v", type, BIND_PARAM, set);
  const v = (): number => seg.node(TK_IDENT, 0, type, bind, w.str("v"), p), slotOfV = v(), from = v(), to = place(), store = seg.node(HK_EXPR_STMT, 0, 0, seg.node(TK_ASSIGN, 0, held, to, from, p), 0, p);
  const write = seg.headSlice(TK_FN_EXPR, 0, setter, set, [seg.slice(HK_BLOCK, 0, 0, [store], p), slotOfV], p);
  seg.setBody(set, write);
  members.push(seg.struct(HK_OBJ_ACCESSOR, fixed, 0, w.str(name), [read, write], p));
  if (decorated) macroDecorators(w, m, get);
}

// ---- constructors

const parameterProperties = (ctor: Node): Node[] => parameters(ctor).filter((p) => hasModifier(p, MF_ParameterPropertyModifier) && kind(nodeName(p)) === K_Identifier);
/** The body of a constructor with `this.x = x` for its parameter properties, at the start or right after the first `super(…)` statement */
export function constructorBody(w: Writer, ctor: Node): number {
  const { u } = w, { seg } = u, of = body(ctor), items: number[] = [], isDerived = heritageClause(parent(ctor), K_ExtendsKeyword) !== 0;
  const sets: number[] = [];
  for (const d of parameterProperties(ctor)) {
    const sym = u.symbolOf(d), bind = w.binds.get(sym);
    if (bind === undefined) continue; // it was rejected
    const name = w.str(text(nodeName(d))), type = w.typeOfSymbol(sym), p = u.pos(d), to = seg.node(HK_PROP, 0, type, seg.node(HK_THIS, 0, w.constructed, 0, 0, p), name, p);
    sets.push(seg.node(HK_EXPR_STMT, 0, 0, seg.node(TK_ASSIGN, 0, type, to, seg.node(TK_IDENT, 0, type, bind, name, u.pos(nodeName(d))), p), 0, p));
  }
  if (sets.length === 0) return block(w, of);
  if (!isDerived) items.push(...sets.splice(0));
  predeclare(w, statements(of));
  for (const st of statements(of)) {
    items.push(...statement(w, st));
    if (sets.length > 0 && kind(st) === K_ExpressionStatement && isSuperCall(expression(st))) items.push(...sets.splice(0));
  }
  if (sets.length > 0) u.unsupported(ctor, "parameter properties in a derived constructor without a top-level `super(...)` statement");
  return seg.slice(HK_BLOCK, 0, 0, items, u.pos(of));
}

// ---- decorators

/** The decorators of a member that are for a macro */
const macros = (w: Writer, m: Node): Node[] => modifiers(m).filter((d) => kind(d) === K_Decorator && decoratorTargets(w.u.c, d, w.u.params).some((key) => w.u.params.macroDecorators.has(key)));
/** TK_DECORATOR(expression, member) for each: only the place of the declaration, no access is intercepted. */
function macroDecorators(w: Writer, m: Node, ref: number): void {
  for (const d of macros(w, m)) {
    const e = expr(w, expression(d));
    w.decorators.push(w.u.seg.node(TK_DECORATOR, 0, 0, e, ref, w.u.pos(d)));
    w.u.seg.hasMacros = true;
  }
}
function isNonEnumerable(w: Writer, n: Node): boolean {
  return modifiers(n).some((m) => kind(m) === K_Decorator && isLibraryMark(w.u.c, m, "nonEnumerable"));
}
/** The member has `@reflect` of lith:reflect, or overrides one that has it. */
function isReflected(w: Writer, m: Node): boolean {
  const { c } = w.u;
  const own = modifiers(m).some((d) => {
    if (kind(d) !== K_Decorator) return false;
    const e = expression(d), name = kind(e) === K_PropertyAccessExpression ? nodeName(e) : e, sym = kind(name) === K_Identifier ? unalias(c, symbolAt(c, name)) : 0 as Sym, first = sym ? declarations(sym)[0] : undefined;
    return first !== undefined && symbolName(sym) === "reflect" && w.u.keyOf(first) === "lith:reflect";
  });
  const cls = parent(m);
  if (own || !cls || kind(cls) !== K_ClassDeclaration || !nodeName(m) || hasModifier(m, MF_Static)) return own;
  if (kind(m) !== K_MethodDeclaration && kind(m) !== K_GetAccessor && kind(m) !== K_SetAccessor && kind(m) !== K_PropertyDeclaration) return false;
  const name = w.names.memberName(nodeName(m)), sym = w.u.symbolOf(cls);
  return name !== undefined && sym !== 0 && baseTypesOf(c, declaredType(c, sym)).some((b) => {
    const p = propertyOf(c, b, name);
    return p !== 0 && declarations(p).some((d) => d !== m && kind(parent(d)) === K_ClassDeclaration && isReflected(w, d));
  });
}
