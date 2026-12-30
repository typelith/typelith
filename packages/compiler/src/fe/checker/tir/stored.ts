// What a place can hold. The type that the checker gives a read by narrowing may be out of date: in `b.f = null; b.load(); b.f ?? x` it types
// `b.f` null, for it does not look into the call. A read yields the value whatever its type says, so this matters only where the type decides
// what runs or what is checked: the edges of a short circuit, `x!`, and a read narrowed to single values, which the back end would check for.
//
// The same holds for a variable that takes such a value: from all writes to the variables of a file, each write narrows its variable to the
// checker's type of the value, so one value that is out of date (`this.on = false; this.flush(); again = this.on`) makes the narrowing of
// every read of the variable out of date, and of whatever it is then assigned to.
import * as q from "lith:native:checker";
import {
  argumentExpression, argumentsOf, assignedType, callbackParameter, awaitedType, baseOfLiteral, bindingKey, bindingRest, body, declarations, declarationsOf, elements, expression, fileOf, flowStorageType, forInitializer, initializer, isAssignable, isDeclarationFile, isFunctionLike, isOptionalChain, isTuple, jsxAttributes, kind, left, memberTypeOf,
  nodeName, nonNullable, operator, parameters, parent, placeType, prefixOperand, prefixOperator, properties, propertyOf, readSymbol, resolvedSignature, right, shorthandDefault, shorthandValue, signatureDeclaration, signatureTarget, signatureTypeParameters, symbolAt, symbolName, symbolOfDeclaration, text, typeArguments, typeAt, typeFlags, typeMembers, typeNode, typeOfSymbol, unionOf, valueDeclaration,
  whenFalse, whenTrue, widenedReturnType, writtenReturnType, type Node, type Sig, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_AmpersandAmpersandEqualsToken, K_AmpersandAmpersandToken, K_ArrayBindingPattern, K_ArrayLiteralExpression, K_ArrowFunction, K_AwaitExpression, K_BarBarEqualsToken, K_BarBarToken, K_BinaryExpression, K_BindingElement, K_Block, K_CallExpression, K_CommaToken,
  K_ConditionalExpression, K_Constructor, K_ElementAccessExpression, K_EqualsToken, K_ExclamationToken, K_ForOfStatement, K_FunctionExpression, K_GetAccessor, K_Identifier, K_JsxAttribute, K_JsxExpression, K_JsxOpeningElement, K_JsxSelfClosingElement, K_NewExpression, K_NonNullExpression, K_NumericLiteral, K_ObjectBindingPattern, K_ObjectLiteralExpression, K_OmittedExpression,
  K_Parameter, K_ParenthesizedExpression, K_PrefixUnaryExpression, K_PropertyAccessExpression, K_PropertyAssignment, K_QuestionQuestionEqualsToken, K_QuestionQuestionToken, K_ReturnStatement, K_SatisfiesExpression, K_SetAccessor, K_ShorthandPropertyAssignment,
  K_SpreadElement, K_StringLiteral, K_TaggedTemplateExpression, K_VariableDeclaration, K_VariableDeclarationList, TF_Any, TF_BigIntLiteral, TF_BooleanLike, TF_EnumLiteral, TF_Never, TF_Null, TF_NumberLiteral, TF_StringLiteral, TF_Undefined,
} from "../flags.gen.ts";
import { isClassLike, skipParens, someNode, type Tree, unionMembers, wholeEnums } from "../nodes.ts";
import type { Unit } from "./unit.ts";

const NONE = 0 as Type;
const isFunctionValue = (n: Node): boolean => kind(n) === K_ArrowFunction || kind(n) === K_FunctionExpression;
const isAny = (t: Type): boolean => (typeFlags(t) & TF_Any) !== 0;
const isNullish = (t: Type): boolean => (typeFlags(t) & (TF_Null | TF_Undefined)) !== 0;

/** The operator of `l && r`, `l || r`, `l ?? r`, also for the assigning form; 0 for any other */
export function logicalOperator(op: number): number {
  switch (op) {
    case K_AmpersandAmpersandToken: case K_AmpersandAmpersandEqualsToken: return K_AmpersandAmpersandToken;
    case K_BarBarToken: case K_BarBarEqualsToken: return K_BarBarToken;
    case K_QuestionQuestionToken: case K_QuestionQuestionEqualsToken: return K_QuestionQuestionToken;
    default: return 0;
  }
}
/** Every member is a boolean, or a literal of a number, string, bigint or enum. */
export const isAllLiterals = (t: Type): boolean => unionMembers(t).every((m) => (typeFlags(m) & (TF_BooleanLike | TF_NumberLiteral | TF_StringLiteral | TF_BigIntLiteral | TF_EnumLiteral)) !== 0);
/** Nothing but single values: null, undefined, literals. `boolean` is a kind, not two values. */
export const isAllUnits = (t: Type): boolean => {
  const all = unionMembers(t);
  return !(typeFlags(t) & TF_Never) && all.filter((m) => (typeFlags(m) & TF_BooleanLike) !== 0).length < 2 && all.every((m) => isNullish(m) || isAllLiterals(m));
};
/** The property that a name in a pattern or a literal stands for; "" for a computed one */
const keyText = (name: Node): string => kind(name) === K_Identifier || kind(name) === K_StringLiteral || kind(name) === K_NumericLiteral ? text(name) : "";

/** The expressions that the attributes of a JSX element have as their values */
const attributeValues = (n: Node): Node[] => properties(jsxAttributes(n)).flatMap((a) => {
  const value = kind(a) === K_JsxAttribute ? initializer(a) : 0 as Node;
  return value && kind(value) === K_JsxExpression && expression(value) ? [expression(value)] : [];
});
/** The value of `n` is an array or object literal, or can be one. */
export function holdsLiteral(n: Node): boolean {
  switch (kind(n)) {
    case K_ArrayLiteralExpression: case K_ObjectLiteralExpression: return true;
    case K_ParenthesizedExpression: case K_SatisfiesExpression: return holdsLiteral(expression(n));
    case K_ConditionalExpression: return holdsLiteral(whenTrue(n)) || holdsLiteral(whenFalse(n));
    default: return false;
  }
}
/** The constant key of `o.key`, `o["key"]` and `o[0]`; "" for any other */
const accessedKey = (n: Node): string => {
  const key = kind(n) === K_PropertyAccessExpression ? nodeName(n) : argumentExpression(n);
  return kind(n) === K_PropertyAccessExpression || kind(key) === K_StringLiteral || kind(key) === K_NumericLiteral ? text(key) : "";
};

/** What a variable or parameter can hold, from everything that is written to it */
interface Held {
  /** 0 while nothing written to it yields more than the checker thinks */
  readonly type: Type;
  /** It takes a value out of a mutable place. */
  readonly through: boolean;
}
const NOTHING: Held = { type: NONE, through: false };
/** `sym` receives the part of `from` that `path` takes: names of properties, numbers of elements, "*" for one step of a for-of. `target` is the name in an assignment, 0 in a declaration. */
interface Write { readonly sym: Sym; readonly target: Node; readonly from: Node; readonly path: readonly string[] }

export class Stored {
  private readonly u: Unit;
  private readonly types = new Map<Node, Type>();
  private readonly places = new Map<Node, boolean>();
  private readonly results = new Map<Node, Type>();
  private readonly calls = new Map<Node, Sig>();
  private readonly held = new Map<Sym, Held>();
  private readonly files = new Set<Node>();
  private readonly writes: Write[] = [];
  private solving = false;
  private readonly storage = new Map<Sym, Type>();

  constructor(u: Unit) { this.u = u; }

  // ---- expressions

  /** The type of the values that `n` can yield when each mutable place in it holds anything that its declaration allows: the checker's own type when that says as much */
  typeOf(n: Node): Type {
    let t = this.types.get(n);
    if (t === undefined) this.types.set(n, t = this.find(n));
    return t;
  }
  private saysMore(n: Node): boolean { return this.typeOf(n) !== typeAt(this.u.c, n); }

  private find(n: Node): Type {
    const t = this.findStored(n), sym = kind(n) === K_Identifier || kind(n) === K_PropertyAccessExpression ? readSymbol(this.u.c, n) : 0 as Sym;
    return t && sym && !isAny(t) ? this.wholeEnum(t, typeOfSymbol(this.u.c, sym)) : t;
  }
  /**
   * `t` with every member of a numeric enum of which it has some and `declared` has all. `F.A | F.B` is a value of F, so a test that rules out
   * one member leaves more than the others.
   */
  private wholeEnum(t: Type, declared: Type): Type {
    const c = this.u.c, have = unionMembers(t);
    for (const e of wholeEnums(c, unionMembers(declared))) if (typeMembers(e).some((m) => have.includes(m)) && !typeMembers(e).every((m) => have.includes(m))) t = unionOf(c, t, e);
    return t;
  }
  private findStored(n: Node): Type {
    const c = this.u.c, flow = typeAt(c, n);
    if (!flow || isAny(flow)) return flow;
    switch (kind(n)) {
      case K_PropertyAccessExpression: case K_ElementAccessExpression: {
        const place = this.variable(readSymbol(c, n)).type || placeType(c, n) || flow;
        const own = kind(n) === K_PropertyAccessExpression ? this.accessor(symbolAt(c, nodeName(n)), place) : place, object = expression(n), key = this.saysMore(object) ? accessedKey(n) : "";
        const more = key === "" ? NONE : memberTypeOf(c, this.typeOf(object), key);
        return more && !isAny(more) ? unionOf(c, own, more) : own;
      }
      case K_Identifier: return this.variable(readSymbol(c, n)).type || placeType(c, n) || flow;
      case K_ArrayLiteralExpression: case K_ObjectLiteralExpression: return this.literal(n, flow);
      case K_ParenthesizedExpression: case K_SatisfiesExpression: return this.typeOf(expression(n)) && this.saysMore(expression(n)) ? this.typeOf(expression(n)) : flow;
      case K_NonNullExpression: return this.saysMore(expression(n)) ? nonNullable(c, this.typeOf(expression(n))) : flow;
      case K_CallExpression: case K_NewExpression: case K_TaggedTemplateExpression: {
        const s = this.callOf(n);
        if (!s || s === resolvedSignature(c, n) && !this.returnsBeyond(signatureDeclaration(s))) return flow;
        const t = this.resultOf(s);
        if (t === flow || isAny(t) || isAssignable(c, t, flow)) return flow;
        const missing = unionMembers(flow).filter(isNullish).reduce((all, m) => unionOf(c, all, m), t);
        return isOptionalChain(n) ? missing : t;
      }
      case K_AwaitExpression: return this.saysMore(expression(n)) ? awaitedType(c, this.typeOf(expression(n))) : flow;
      case K_PrefixUnaryExpression: return prefixOperator(n) === K_ExclamationToken && this.isThroughPlace(prefixOperand(n)) ? baseOfLiteral(c, flow) : flow;
      case K_ConditionalExpression: {
        const more = this.saysMore(whenTrue(n)), other = this.saysMore(whenFalse(n));
        return more || other ? unionOf(c, this.typeOf(whenTrue(n)), this.typeOf(whenFalse(n))) : flow;
      }
      case K_BinaryExpression: {
        const op = operator(n), logical = logicalOperator(op);
        if (op === K_CommaToken || op === K_EqualsToken) return this.saysMore(right(n)) ? this.typeOf(right(n)) : flow;
        if (logical === 0) return flow;
        let l = this.typeOf(left(n));
        const r = this.typeOf(right(n));
        if (this.isThroughPlace(left(n))) l = baseOfLiteral(c, l);
        if (l === typeAt(c, left(n)) && !this.saysMore(right(n))) return flow;
        q.logicalFacts(c, logical, l, r);
        return q.outAt(c, 0) as Type;
      }
      default: return flow;
    }
  }

  // ---- calls

  /**
   * The signature of a call. Where an argument, or the object whose method is called, can hold more than its narrowed type says, the inferred
   * type arguments take that in. The results of callbacks come second: the types of their parameters follow from the rest.
   */
  callOf(n: Node): Sig {
    const known = this.calls.get(n);
    if (known !== undefined) return known;
    const { c } = this.u, resolved = resolvedSignature(c, n);
    this.calls.set(n, resolved); // a call in its own argument
    const isCall = kind(n) === K_CallExpression || kind(n) === K_NewExpression;
    if (!resolved || !isCall && kind(n) !== K_JsxOpeningElement && kind(n) !== K_JsxSelfClosingElement) return resolved;
    const target = signatureTarget(resolved);
    if (!target) return resolved; // nothing was inferred for it
    const args = isCall ? argumentsOf(n) : attributeValues(n), callee = isCall ? skipParens(expression(n)) : 0 as Node;
    const on = callee && kind(callee) === K_PropertyAccessExpression && this.saysMore(expression(callee)) ? this.typeOf(expression(callee)) : NONE;
    const beyond = (callbacks: boolean): Type[] => args.map((a) => {
      const isCallback = isFunctionValue(skipParens(a));
      return kind(a) === K_SpreadElement ? NONE : !isCallback ? this.heldBeyond(a) : callbacks ? this.returnsBeyond(skipParens(a)) : NONE;
    });
    const isGeneric = signatureTypeParameters(target).length > 0;
    let held = isGeneric ? beyond(false) : [], s = resolved;
    const settle = (): void => {
      for (const [i, t] of held.entries()) if (t !== NONE) {
        q.push(c, args[i]!);
        q.push(c, t);
      }
      s = q.widenedCall(c, n, on) as Sig || resolved;
      this.calls.set(n, s);
    };
    if (on || held.some((t) => t !== NONE)) settle();
    if (isGeneric && args.some((a) => isFunctionValue(skipParens(a)))) {
      held = beyond(true);
      if (held.some((t) => t !== NONE)) settle();
    }
    this.calls.set(n, s); // meeting the writes of a file on the way forgets what was known
    return s;
  }
  /** The type of a parameter without a written type, in a function that is the argument of a call which takes in more than the checker inferred; 0 elsewhere */
  callbackParameter(sym: Sym): Type {
    const d = valueDeclaration(sym), fn = d && kind(d) === K_Parameter ? parent(d) : 0 as Node;
    if (!fn || !isFunctionValue(fn) || typeNode(d) || initializer(d)) return NONE;
    let arg = fn;
    while (kind(parent(arg)) === K_ParenthesizedExpression) arg = parent(arg);
    let n = parent(arg);
    if (kind(n) === K_JsxExpression && kind(parent(n)) === K_JsxAttribute) n = parent(parent(parent(n)));
    else if (kind(n) !== K_CallExpression && kind(n) !== K_NewExpression || !argumentsOf(n).includes(arg)) return NONE;
    const s = this.callOf(n);
    if (s === resolvedSignature(this.u.c, n)) return NONE;
    const t = callbackParameter(this.u.c, s, arg, parameters(fn).indexOf(d)), believed = typeOfSymbol(this.u.c, sym);
    return t && !isAny(t) && !isAssignable(this.u.c, t, believed) ? t : NONE;
  }
  /** The result type of a signature: what the checker infers from the body, and what the body can return beyond that */
  resultOf(s: Sig): Type {
    const { c } = this.u, d = signatureDeclaration(s), more = d ? this.returnsBeyond(d) : NONE;
    return more ? widenedReturnType(c, s, more) : writtenReturnType(c, s);
  }
  /** What a function without a written result type can return beyond the type that the checker infers from narrowed reads; 0 for nothing */
  returnsBeyond(d: Node): Type {
    if (!d || typeNode(d) || !body(d)) return NONE;
    let t = this.results.get(d);
    if (t !== undefined) return t;
    const k = kind(d);
    if (!isFunctionLike(d) || k === K_Constructor || k === K_SetAccessor) t = NONE;
    else {
      this.results.set(d, NONE); // it may call itself
      const all: Node[] = [];
      if (kind(body(d)) !== K_Block) all.push(body(d));
      else someNode(this.u.c, body(d), (n) => {
        if (kind(n) === K_ReturnStatement && expression(n)) all.push(expression(n));
        return false;
      }, (n) => !isFunctionLike(n) && !isClassLike(n));
      t = all.reduce((sum, e) => {
        const more = this.heldBeyond(e);
        return !more ? sum : sum ? unionOf(this.u.c, sum, more) : more;
      }, NONE);
    }
    this.results.set(d, t);
    return t;
  }
  /** What reading a property gives: `flow`, and for a getter without a written type what its body can return beyond that */
  private accessor(sym: Sym, flow: Type): Type {
    const get = sym ? declarations(sym).find((d) => kind(d) === K_GetAccessor) : undefined, more = get === undefined ? NONE : this.returnsBeyond(get);
    return more && !isAssignable(this.u.c, more, flow) ? unionOf(this.u.c, flow, more) : flow;
  }
  /** What `n` can yield, where the checker narrowed it to single values that may be out of date; 0 elsewhere: any other read is checked itself */
  private heldBeyond(n: Node): Type {
    const c = this.u.c, believed = typeAt(c, n);
    if (!believed) return NONE;
    const isUnits = isAllUnits(believed);
    if (!isUnits && !holdsLiteral(n)) return NONE;
    const t = this.typeOf(n);
    if (!t || t === believed || isAny(t) || isAssignable(c, t, believed)) return NONE;
    const more = isUnits ? this.sameKind(believed, t) : t;
    return isAssignable(c, more, believed) ? NONE : more;
  }

  /** The type of a literal in which an element or a property is a read narrowed to single values that its place does not keep */
  private literal(n: Node, flow: Type): Type {
    const c = this.u.c, isArray = kind(n) === K_ArrayLiteralExpression;
    let found = false;
    const part = (of: number, value: Node): void => {
      const believed = typeAt(c, value);
      let t = this.typeOf(value);
      if (!believed || t === believed) return;
      if (isAllUnits(believed)) t = this.sameKind(believed, t);
      else if (!holdsLiteral(value)) return; // a read narrowed to anything else is checked itself
      if (isAny(t) || isAssignable(c, t, believed)) return;
      q.push(c, of);
      q.push(c, t);
      found = true;
    };
    if (isArray) {
      const all = elements(n);
      if (isTuple(flow) && all.some((e) => kind(e) === K_SpreadElement)) return flow; // the places after it are not known
      // The types come first: finding one may ask for a literal inside this one.
      for (const e of all) this.typeOf(e);
      for (const [i, e] of all.entries()) if (kind(e) !== K_SpreadElement && kind(e) !== K_OmittedExpression) part(i, e);
      return found ? q.literalElements(c, flow) as Type : flow;
    }
    const all = properties(n).flatMap((p) => kind(p) === K_PropertyAssignment ? [[p, initializer(p)] as const] : kind(p) === K_ShorthandPropertyAssignment ? [[p, nodeName(p)] as const] : []);
    for (const [, value] of all) this.typeOf(value);
    for (const [p, value] of all) {
      const sym = symbolOfDeclaration(c, p);
      part(sym ? propertyOf(c, flow, symbolName(sym)) : 0, value);
    }
    return found ? q.literalMembers(c, flow) as Type : flow;
  }

  /**
   * The value of `n` comes out of a mutable place, perhaps negated or combined with others. The place can be written through a wider alias, so
   * that not even a declared singleton (`flag: true`) proves which way a short circuit goes.
   */
  isThroughPlace(n: Node): boolean {
    let through = this.places.get(n);
    if (through === undefined) this.places.set(n, through = this.findPlace(n));
    return through;
  }
  private findPlace(n: Node): boolean {
    const c = this.u.c;
    switch (kind(n)) {
      case K_Identifier: case K_PropertyAccessExpression: case K_ElementAccessExpression: {
        if (placeType(c, n)) return true;
        const t = typeAt(c, n);
        return t !== 0 && !isAny(t) && this.variable(readSymbol(c, n)).through; // `any` also has an initializer that refers to itself
      }
      case K_ParenthesizedExpression: case K_SatisfiesExpression: case K_NonNullExpression: case K_AwaitExpression: return this.isThroughPlace(expression(n));
      case K_PrefixUnaryExpression: return prefixOperator(n) === K_ExclamationToken && this.isThroughPlace(prefixOperand(n));
      case K_ConditionalExpression: return this.isThroughPlace(whenTrue(n)) || this.isThroughPlace(whenFalse(n));
      case K_BinaryExpression: {
        const op = operator(n);
        if (op === K_CommaToken || op === K_EqualsToken) return this.isThroughPlace(right(n));
        return logicalOperator(op) !== 0 && (this.isThroughPlace(left(n)) || this.isThroughPlace(right(n)));
      }
      default: return false;
    }
  }

  /**
   * What a read that is narrowed to the single values of `flow` is written as, when the place can hold `stored`. Null and undefined say nothing
   * about the value there. A literal is trusted for its kind, which operators and members go by, and not for its value.
   */
  sameKind(flow: Type, stored: Type): Type {
    const c = this.u.c;
    if (unionMembers(flow).some(isNullish)) return stored;
    const base = baseOfLiteral(c, flow);
    return unionMembers(stored).filter((m) => isAssignable(c, m, base)).reduce((all, m) => unionOf(c, all, m), flow);
  }

  // ---- variables

  /** The type that a variable is declared to hold, from its annotation or, for a `let` without one, from everything assigned to it */
  storageOf(sym: Sym): Type {
    let t = this.storage.get(sym);
    if (t !== undefined) return t;
    const c = this.u.c;
    t = flowStorageType(c, sym);
    if (t && !isAny(t)) {
      const held = this.variable(sym).type;
      if (held) t = isAllUnits(t) ? this.sameKind(t, held) : isAny(typeOfSymbol(c, sym)) ? unionOf(c, t, held) : t;
    }
    this.storage.set(sym, t);
    return t;
  }

  variable(sym: Sym): Held {
    const d = sym ? valueDeclaration(sym) : 0 as Node, k = d ? kind(d) : 0;
    if (!d) return NOTHING;
    if (k === K_VariableDeclaration || k === K_BindingElement || k === K_Parameter) {
      const file = fileOf(d);
      if (!isDeclarationFile(file) && !this.files.has(file)) {
        this.files.add(file);
        this.collect(this.u.tree(file));
        this.solve();
      }
    }
    const held = this.held.get(sym);
    if (held?.type || k !== K_Parameter) return held ?? NOTHING;
    const type = this.callbackParameter(sym);
    return type ? { type, through: true } : held ?? NOTHING;
  }

  /** Applies the writes until nothing grows: values pass from one variable to the next, backwards in a loop. A file met on the way adds its writes. */
  private solve(): void {
    if (this.solving) return;
    this.solving = true;
    for (let changed = true; changed;) {
      changed = false;
      this.forget();
      for (let i = 0; i < this.writes.length; i++) {
        const w = this.writes[i]!;
        if (this.apply(w, w.from, w.path)) changed = true;
      }
    }
    this.forget();
    this.solving = false;
  }
  private forget(): void {
    for (const known of [this.types, this.places, this.results, this.calls]) known.clear();
  }

  /** Takes in what `path` takes of `from`: of the literal that is written out there, else of the type that `from` can have. */
  private apply(w: Write, from: Node, path: readonly string[]): boolean {
    const c = this.u.c, [step, ...rest] = path;
    if (step === undefined) {
      const flow = typeAt(c, from), t = this.typeOf(from);
      return this.learn(w.sym, t, t !== 0 && flow !== 0 && t !== flow && !isAny(t) && !isAssignable(c, t, flow), this.isThroughPlace(from));
    }
    const both = (a: Node, b: Node): boolean => { const first = this.apply(w, a, path); return this.apply(w, b, path) || first; };
    switch (kind(from)) {
      case K_ParenthesizedExpression: case K_SatisfiesExpression: case K_NonNullExpression: return this.apply(w, expression(from), path);
      case K_ConditionalExpression: return both(whenTrue(from), whenFalse(from));
      case K_BinaryExpression:
        switch (operator(from)) {
          case K_CommaToken: case K_EqualsToken: return this.apply(w, right(from), path);
          case K_AmpersandAmpersandToken: case K_BarBarToken: case K_QuestionQuestionToken: return both(left(from), right(from));
        }
        break;
      case K_ArrayLiteralExpression: {
        const items = elements(from);
        if (step === "*") return items.filter((i) => kind(i) !== K_SpreadElement && kind(i) !== K_OmittedExpression).map((i) => this.apply(w, i, rest)).includes(true);
        const item = /^\d+$/.test(step) && !items.some((i) => kind(i) === K_SpreadElement) ? items[Number(step)] : undefined;
        if (item !== undefined) return kind(item) !== K_OmittedExpression && this.apply(w, item, rest);
        break;
      }
      case K_ObjectLiteralExpression:
        for (const p of properties(from)) {
          if (kind(p) === K_PropertyAssignment && keyText(nodeName(p)) === step) return this.apply(w, initializer(p), rest);
          if (kind(p) === K_ShorthandPropertyAssignment && text(nodeName(p)) === step) return this.apply(w, nodeName(p), rest);
        }
    }
    if (step === "*") return false; // the element type of anything else is a declared one
    let t = this.typeOf(from);
    for (const key of path) {
      if (!t || isAny(t)) return false;
      t = memberTypeOf(c, t, key);
    }
    if (!t || isAny(t)) return false;
    const believed = w.target ? assignedType(c, w.target) : typeOfSymbol(c, w.sym);
    return this.learn(w.sym, t, believed !== 0 && !isAssignable(c, t, believed), true);
  }

  /**
   * `sym` receives a value of type `t`. Where the program says what `sym` is, that bounds what it holds; otherwise the type was inferred from a
   * narrowing too, and `t` adds to it. So does the type of a name in a pattern, annotated or not.
   */
  private learn(sym: Sym, t: Type, stale: boolean, through: boolean): boolean {
    const c = this.u.c, before = this.held.get(sym) ?? NOTHING;
    let type = before.type;
    if (stale) {
      let base = type || typeOfSymbol(c, sym);
      if (!type && isAny(base)) base = flowStorageType(c, sym);
      if (base && !isAny(base)) {
        const d = valueDeclaration(sym);
        type = kind(d) === K_BindingElement || kind(d) === K_VariableDeclaration && !typeNode(d) ? unionOf(c, base, t) : base;
      }
    }
    if (type === before.type && (before.through || !through)) return false;
    this.held.set(sym, { type, through: before.through || through });
    return true;
  }

  // ---- writes

  private collect(all: Tree): void {
    for (let i = 0; i < all.count; i++) {
      const n = all.node(i);
      switch (all.kind(i)) {
        case K_VariableDeclaration:
          if (initializer(n)) this.write(nodeName(n), true, initializer(n), []);
          break;
        case K_BinaryExpression:
          switch (operator(n)) { case K_EqualsToken: case K_QuestionQuestionEqualsToken: case K_BarBarEqualsToken: case K_AmpersandAmpersandEqualsToken: this.write(left(n), false, right(n), []); }
          break;
        case K_ForOfStatement: {
          const list = forInitializer(n);
          if (kind(list) !== K_VariableDeclarationList) this.write(list, false, expression(n), ["*"]);
          else for (const d of declarationsOf(list)) this.write(nodeName(d), true, expression(n), ["*"]);
        }
      }
    }
  }
  /** `target`, a name or a pattern of names, receives what `path` takes of `from`. */
  private write(target: Node, declares: boolean, from: Node, path: readonly string[]): void {
    const c = this.u.c;
    const add = (sym: Sym, name: Node, of: Node, at: readonly string[]): void => {
      if (sym && valueDeclaration(sym)) this.writes.push({ sym, target: declares ? 0 as Node : name, from: of, path: at });
    };
    switch (kind(target)) {
      case K_Identifier: return add(symbolAt(c, target), target, from, path);
      case K_ParenthesizedExpression: case K_NonNullExpression: return this.write(expression(target), declares, from, path);
      case K_BinaryExpression: return this.write(left(target), declares, from, path); // `[x = d] = from`; `d` is a write of its own
      case K_ArrayLiteralExpression:
        for (const [i, e] of elements(target).entries()) if (kind(e) !== K_SpreadElement && kind(e) !== K_OmittedExpression) this.write(e, declares, from, [...path, String(i)]);
        return;
      case K_ObjectLiteralExpression:
        for (const p of properties(target)) {
          const name = nodeName(p);
          if (kind(p) === K_PropertyAssignment && keyText(name) !== "") this.write(initializer(p), declares, from, [...path, keyText(name)]);
          if (kind(p) !== K_ShorthandPropertyAssignment) continue;
          add(shorthandValue(c, p), name, from, [...path, text(name)]);
          if (shorthandDefault(p)) add(shorthandValue(c, p), name, shorthandDefault(p), []);
        }
        return;
      case K_ArrayBindingPattern: case K_ObjectBindingPattern:
        for (const [i, e] of elements(target).entries()) {
          if (kind(e) !== K_BindingElement || !nodeName(e) || bindingRest(e)) continue;
          const key = kind(target) === K_ArrayBindingPattern ? String(i) : keyText(bindingKey(e) || nodeName(e));
          if (initializer(e)) this.write(nodeName(e), declares, initializer(e), []);
          if (key !== "") this.write(nodeName(e), declares, from, [...path, key]);
        }
    }
  }
}
