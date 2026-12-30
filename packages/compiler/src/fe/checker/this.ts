// Which receiver a function value requires. The subset rules check the receivers with it, and the TIR writer types with it a method
// read as a value and a binding that holds one.
//
// A value requires a receiver of type T when calling it without one would fail: a function with a declared `this: T` where undefined is
// not assignable to T (`this: void` / `this: unknown` do not count), or a method read as a value whose body uses `this` / `super`, typed
// `(this: R, …) => …` with R the static type of the receiver. A method whose implementation is not visible (a method signature, a method
// of a declaration file) is assumed to use `this`, unless it is read from a static side (a class, an enum, a built-in global object):
// that is resolved statically. A binding without a type annotation inherits what its initializer requires.
import {
  apparentType, argumentExpression, baseConstraint, baseOfLiteral, bindingKey, bindingRest, body, declarations, expression, fileOf, initializer, isAssignable, isDeclarationFile, kind, left, nodeName,
  nonNullable, operator, parameters, parent, propertyOf, right, signaturesOf, symbolAt, symbolFlags, text, thisParameter, typeAt, typeFlags, typeNode, typeOfSymbol, undefinedType, valueDeclaration, whenFalse, whenTrue,
  type Checker, type Node, type Sym, type Type,
} from "./checker.gen.ts";
import {
  K_AmpersandAmpersandToken, K_BarBarToken, K_BinaryExpression, K_BindingElement, K_ClassDeclaration, K_ClassExpression, K_CommaToken, K_ConditionalExpression, K_Constructor, K_ElementAccessExpression,
  K_EqualsToken, K_FunctionDeclaration, K_FunctionExpression, K_GetAccessor, K_Identifier, K_MethodDeclaration, K_ObjectBindingPattern, K_ObjectLiteralExpression, K_PropertyAccessExpression,
  K_QuestionQuestionToken, K_SetAccessor, K_StringLiteral, K_SuperKeyword, K_ThisKeyword, K_VariableDeclaration, SF_Class, SF_Enum, SF_Method, SF_ValueModule, SF_Variable, TF_Any, TF_Object, TF_TypeParameter,
  TF_Unknown, TF_Void,
} from "./flags.gen.ts";
import { NULLISH, isClassLike, isSameValue, literalKey, memberName, referenced, skipParens, someNode, unalias, unionMembers } from "./nodes.ts";

const CALL = 0;

/**
 * Whether calling a function-like declaration reads `this` or `super`, in its body or for a parameter. Arrow functions count; nested
 * functions, accessors, constructors and classes bind their own.
 */
export function bodyUsesThis(c: Checker, fn: Node): boolean {
  return parameters(fn).some((p) => usesThis(c, nodeName(p)) || usesThis(c, initializer(p))) || usesThis(c, body(fn)); // a default value or a computed key of a pattern
}
/** The same for an expression or a statement */
export function usesThis(c: Checker, n: Node): boolean {
  const reads = (n: Node): boolean => kind(n) === K_ThisKeyword || kind(n) === K_SuperKeyword;
  const into = (n: Node): boolean => {
    switch (kind(n)) {
      case K_FunctionDeclaration: case K_FunctionExpression: case K_ClassDeclaration: case K_ClassExpression:
      case K_MethodDeclaration: case K_GetAccessor: case K_SetAccessor: case K_Constructor: return false;
      default: return true;
    }
  };
  return n !== 0 && someNode(c, n, reads, into);
}

/** The receiver that a function value declares. */
export interface ThisInfo {
  /** 0: none, it ignores the receiver */
  readonly type: Type;
  /** Calling it without a receiver fails. */
  readonly required: boolean;
  /** It is a method read as a value: its TypeScript signature lacks `this: T`. */
  readonly unbound: boolean;
  /** It is a method of this object literal that uses `this`: only the objects of the literal fit. */
  readonly literal: Node;
  /** What the other arms (`c ? a.m : b.m`, `f ?? g`) declare: a receiver must fit each. */
  readonly others: readonly ThisInfo[];
}
export const NO_THIS: ThisInfo = { type: 0 as Type, required: false, unbound: false, literal: 0 as Node, others: [] };
export const declaredThis = (type: Type, required: boolean): ThisInfo => ({ type, required, unbound: false, literal: 0 as Node, others: [] });

/** Every constraint on the receiver of the value; a receiver must fit all. */
export const thisParts = (i: ThisInfo): readonly ThisInfo[] => i.type === 0 ? [] : [{ ...i, others: [] }, ...i.others];

/** The value of an expression with two arms requires a receiver when either arm does. A required constraint leads: it names what a bare call lacks. */
function either(l: ThisInfo, r: ThisInfo): ThisInfo {
  if (l.type === 0) return r;
  if (r.type === 0) return l;
  if (!l.required && r.required) [l, r] = [r, l];
  const known = [...thisParts(l)];
  for (const p of thisParts(r)) if (!known.some((q) => q.type === p.type && q.required === p.required && q.literal === p.literal)) known.push(p);
  return { type: l.type, required: l.required, unbound: l.unbound || r.unbound, literal: l.literal, others: known.slice(1) };
}

/** `e` names a class, an enum or an object whose members are resolved statically: `ambient` decides about a variable. */
export function isStaticSide(c: Checker, e: Node, modules: boolean, ambient: (sym: Sym) => boolean): boolean {
  const name = kind(e) === K_Identifier ? e : kind(e) === K_PropertyAccessExpression ? nodeName(e) : 0 as Node;
  if (!name) return false;
  const sym = unalias(c, symbolAt(c, name));
  if (!sym) return false;
  const flags = symbolFlags(sym);
  return (flags & (SF_Class | SF_Enum)) !== 0 || modules && (flags & SF_ValueModule) !== 0 || (flags & SF_Variable) !== 0 && ambient(sym) && (typeFlags(typeAt(c, e)) & TF_Object) !== 0;
}
const fromDeclarationFile = (sym: Sym): boolean => { const d = declarations(sym)[0]; return d !== undefined && isDeclarationFile(fileOf(d)); };
/** A method whose body this program compiles. */
export const isVisibleMethod = (d: Node): boolean =>
  kind(d) === K_MethodDeclaration && parent(d) !== 0 && !isDeclarationFile(fileOf(d)) && (isClassLike(parent(d)) || kind(parent(d)) === K_ObjectLiteralExpression);

export class ThisAnalysis {
  private readonly c: Checker;
  private readonly memo = new Map<Sym, ThisInfo>();
  private readonly active = new Set<Sym>();
  constructor(c: Checker) { this.c = c; }

  /** Undefined as the receiver does not fit `t`. */
  needsReceiver(t: Type): boolean {
    return t !== 0 && (typeFlags(t) & (TF_Any | TF_Unknown | TF_Void)) === 0 && !isAssignable(this.c, undefinedType(this.c), t);
  }

  private fromType(t: Type): ThisInfo {
    let out = NO_THIS;
    for (const m of unionMembers(t)) {
      if (typeFlags(m) & NULLISH) continue;
      for (const s of signaturesOf(this.c, m, CALL)) {
        const p = thisParameter(s);
        if (!p) continue;
        const of = typeOfSymbol(this.c, p);
        if (of && !(typeFlags(of) & TF_Void)) out = either(out, declaredThis(of, this.needsReceiver(of)));
      }
    }
    return out;
  }

  /** The methods that an access may read; more than one when the type of the key of `r[k]` is a union of literals. */
  methodsRead(access: Node): Sym[] {
    const c = this.c, name = memberName(access);
    let found: Sym[] = [];
    if (name) found = [symbolAt(c, name)];
    else if (kind(access) === K_ElementAccessExpression) {
      const receiver = apparentType(c, nonNullable(c, typeAt(c, expression(access))));
      for (const k of unionMembers(typeAt(c, argumentExpression(access)))) {
        const key = literalKey(k);
        if (key !== undefined) found.push(propertyOf(c, receiver, key));
      }
    }
    return found.filter((s) => s !== 0 && (symbolFlags(s) & SF_Method) !== 0);
  }

  /** What `methods`, read off `receiver`, declare. */
  private memberInfo(methods: readonly Sym[], receiver: Node): ThisInfo {
    if (methods.length === 0) return NO_THIS;
    const fixed = isStaticSide(this.c, skipParens(receiver), true, fromDeclarationFile);
    let needs = false, literal = 0 as Node;
    for (const m of methods) for (const d of declarations(m)) {
      if (isVisibleMethod(d)) {
        if (!bodyUsesThis(this.c, d)) continue;
        needs = true;
        if (kind(parent(d)) === K_ObjectLiteralExpression) literal = parent(d);
      } else if (!fixed) needs = true;
    }
    return fixed && !needs ? NO_THIS : { type: this.receiverType(receiver), required: needs, unbound: needs, literal, others: [] };
  }

  /** The receiver type that a method read as a value requires. */
  methodValue(access: Node): Type {
    const i = this.memberInfo(this.methodsRead(access), expression(access));
    return i.required ? i.type : 0 as Type;
  }

  /** The static type of a receiver: not nullable, literal types widened, `this` and other type parameters by their constraint. */
  private receiverType(e: Node): Type {
    const t = baseOfLiteral(this.c, nonNullable(this.c, typeAt(this.c, e)));
    return typeFlags(t) & TF_TypeParameter ? baseConstraint(this.c, t) || t : t;
  }

  /** The receiver type that the value of `e` requires. */
  required(e: Node): Type {
    const i = this.info(e);
    return i.required ? i.type : 0 as Type;
  }

  info(e: Node): ThisInfo {
    let n = e;
    while (isSameValue(n)) n = expression(n);
    switch (kind(n)) {
      case K_PropertyAccessExpression: case K_ElementAccessExpression: {
        const methods = this.methodsRead(n);
        if (methods.length > 0) return this.memberInfo(methods, expression(n));
        break;
      }
      case K_Identifier: {
        const of = this.variable(referenced(this.c, n));
        if (of !== undefined) return of;
        break;
      }
      case K_ConditionalExpression: return either(this.info(whenTrue(n)), this.info(whenFalse(n)));
      case K_BinaryExpression:
        switch (operator(n)) {
          case K_BarBarToken: case K_AmpersandAmpersandToken: case K_QuestionQuestionToken: return either(this.info(left(n)), this.info(right(n)));
          case K_CommaToken: case K_EqualsToken: return this.info(right(n));
        }
    }
    return this.fromType(typeAt(this.c, n));
  }

  /** What a variable without a type annotation inherits from its initializer; undefined for any other symbol. */
  variable(of: Sym): ThisInfo | undefined {
    const sym = unalias(this.c, of);
    const d = sym ? valueDeclaration(sym) : 0 as Node;
    if (!d || !nodeName(d) || kind(nodeName(d)) !== K_Identifier) return undefined;
    // `const { m } = a` reads the member as `const m = a.m` does.
    if (kind(d) === K_BindingElement) return this.boundMember(d);
    if (kind(d) !== K_VariableDeclaration || typeNode(d) || !initializer(d)) return undefined;
    const known = this.memo.get(sym);
    if (known !== undefined) return known;
    if (this.active.has(sym)) return NO_THIS;
    this.active.add(sym);
    const i = this.info(initializer(d));
    this.active.delete(sym);
    this.memo.set(sym, i);
    return i;
  }

  private boundMember(d: Node): ThisInfo | undefined {
    const pattern = parent(d), decl = parent(pattern);
    if (bindingRest(d) || initializer(d) || kind(pattern) !== K_ObjectBindingPattern || kind(decl) !== K_VariableDeclaration || typeNode(decl) || !initializer(decl)) return undefined;
    const key = bindingKey(d) || nodeName(d);
    if (kind(key) !== K_Identifier && kind(key) !== K_StringLiteral) return undefined;
    const sym = propertyOf(this.c, this.receiverType(initializer(decl)), text(key));
    return sym && symbolFlags(sym) & SF_Method ? this.memberInfo([sym], initializer(decl)) : undefined;
  }
}
