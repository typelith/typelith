// Rules at value sinks, where a value flows into a place with a contextual type: classes are nominal (TSS1024), mutable generic
// containers do not widen (TSS1035), and a method does not become a property of a function type (TSS1057), which is called without the
// receiver of the method.
import * as q from "lith:native:checker";
import {
  argumentsOf, asteriskOfYield, baseConstraint, body, contextualType, declarations, erasedSignature, expression, fileOf, hasModifier, hasRestParameter, initializer, isArrayType, isAssignable, isDeclarationFile,
  isExpression, isParameterProperty, isThisType, isTuple, kind, nodeName, nonNullable, numberType, indexTypeOf, operator, left, right, parameters, parent, propertiesOf, properties, propertyOf, resolvedSignature, shorthandDefault,
  signatureCount, signatureDeclaration, signatureParameters, signaturesOf, statements, symbolFlags, symbolName, symbolOfDeclaration, symbolText, text, typeArgumentsOf, typeAt, typeFlags, typeName, typeNode, typeOfSymbol,
  typeParameters, typeText, whenFalse, whenTrue, type Node, type Sig, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_AmpersandAmpersandEqualsToken, K_AmpersandAmpersandToken, K_ArrayLiteralExpression, K_ArrowFunction, K_BarBarEqualsToken, K_BarBarToken, K_BinaryExpression, K_BindingElement, K_CallExpression, K_ClassDeclaration,
  K_ConditionalExpression, K_ConstructorType, K_EqualsToken, K_FunctionDeclaration, K_FunctionType, K_GetAccessor, K_Identifier, K_InterfaceDeclaration, K_IntersectionType, K_JsxExpression, K_JsxSpreadAttribute,
  K_MethodDeclaration, K_MethodSignature, K_NewExpression, K_ObjectLiteralExpression, K_Parameter, K_ParenthesizedType, K_PropertyAssignment, K_PropertyDeclaration, K_PropertySignature, K_QuestionQuestionEqualsToken,
  K_QuestionQuestionToken, K_ReturnStatement, K_SatisfiesExpression, K_SetAccessor, K_ShorthandPropertyAssignment, K_TypeAliasDeclaration, K_TypeLiteral, K_TypeReference, K_UnionType, K_VariableDeclaration, K_YieldExpression,
  MF_Readonly, SF_Property, TF_Any, TF_Intersection, TF_Never, TF_Object, TF_TypeParameter, TF_Unknown,
} from "../flags.gen.ts";
import { NULLISH, children, isClassLike, isClassType, nonNullish, skipParens, unionMembers } from "../nodes.ts";
import { bodyUsesThis } from "../this.ts";
import { CALL, CONSTRUCT, isAssignmentPattern, type Subset } from "./context.ts";

/** `=`, `??=`, `||=`, `&&=` store their right operand itself. */
export const storesRight = (op: number): boolean => op === K_EqualsToken || op === K_QuestionQuestionEqualsToken || op === K_BarBarEqualsToken || op === K_AmpersandAmpersandEqualsToken;

function isSink(e: Node): boolean {
  const p = parent(e);
  if (!p) return false;
  switch (kind(p)) {
    case K_CallExpression: case K_NewExpression: return argumentsOf(p).includes(e);
    case K_ReturnStatement: case K_ArrayLiteralExpression: return true;
    case K_JsxExpression: case K_JsxSpreadAttribute: return expression(p) === e;
    // `yield*` delegates elements, which flow as those of an array do (arrays widen).
    case K_YieldExpression: return !asteriskOfYield(p);
    case K_VariableDeclaration: case K_PropertyAssignment: case K_PropertyDeclaration: case K_Parameter: case K_BindingElement: return initializer(p) === e;
    case K_ShorthandPropertyAssignment: return shorthandDefault(p) === e;
    case K_ArrowFunction: return body(p) === e;
    case K_BinaryExpression: return right(p) === e && storesRight(operator(p));
    default: return false;
  }
}

export function flowRules(s: Subset, n: Node): void {
  if (isExpression(n) && isSink(n) && !isAssignmentPattern(n)) {
    classSink(s, n);
    const target = contextualType(s.c, n);
    if (target) {
      containerWidening(s, n, nonNullish(target));
      methodToFunctionProperty(s, n, target);
    }
  }
  if (kind(n) === K_ShorthandPropertyAssignment) shorthandSink(s, n);
  else if (kind(n) === K_CallExpression || kind(n) === K_NewExpression) typeArgumentBounds(s, n);
}

function shorthandSink(s: Subset, n: Node): void {
  const literal = parent(n), target = contextualType(s.c, literal), name = nodeName(n);
  if (!target || s.patternSource(literal) || kind(name) !== K_Identifier) return;
  const types: Type[] = [];
  for (const t of nonNullish(target)) {
    const prop = propertyOf(s.c, t, text(name)), of = prop ? typeOfSymbol(s.c, prop) : s.dictionaryValue(t);
    if (of) types.push(of);
  }
  if (types.length === 0) return;
  containerWidening(s, name, types.flatMap(nonNullish));
  if (types.length === 1) methodToFunctionProperty(s, name, types[0]!);
}

// ---- nominal classes (TSS1024)

/**
 * Some member of `source` is a class instance that no target accepts nominally. The classes of std beside one that is accepted do not
 * count: its methods declare a result as any of them (AnyTypedArray), checked where it is stored.
 */
function nominalMismatch(s: Subset, source: Type, of: readonly Type[]): boolean {
  const targets = of.filter((t) => (typeFlags(t) & (NULLISH | TF_Never)) === 0);
  if (!targets.some(isClassType)) return false;
  const accepts = (from: Type): boolean => targets.some((t) => isClassType(t)
    ? s.classSymbol(t) === 0 || s.isSubclass(from, t)
    : (typeFlags(t) & (TF_Any | TF_Unknown | TF_TypeParameter | TF_Intersection)) !== 0 || isAssignable(s.c, from, t));
  let std = false, accepted = false;
  for (const from of unionMembers(source)) {
    const sym = s.classSymbol(from);
    if (!sym) continue;
    if (accepts(from)) accepted ||= s.isLibSymbol(sym);
    else if (s.isLibSymbol(sym)) std = true;
    else return true;
  }
  return std && !accepted;
}

/** The type of the parameter of the selected overload for the argument `e` of `call`. */
function parameterType(s: Subset, call: Node, e: Node): Type {
  const at = argumentsOf(call).lastIndexOf(e);
  const signature = resolvedSignature(s.c, call);
  if (at < 0 || !signature) return 0 as Type;
  const params = signatureParameters(signature), last = params.length - 1;
  if (hasRestParameter(signature) && last >= 0 && at >= last) {
    const rest = typeOfSymbol(s.c, params[last]!);
    if (isArrayType(s.c, rest)) {
      const element = typeArgumentsOf(s.c, rest)[0];
      if (element !== undefined) return element;
    }
    if (isTuple(rest)) return typeArgumentsOf(s.c, rest)[at - last] ?? indexTypeOf(s.c, rest, numberType(s.c));
    return contextualType(s.c, e);
  }
  return at < params.length ? typeOfSymbol(s.c, params[at]!) : 0 as Type;
}

function classSink(s: Subset, e: Node): void {
  const c = s.c, p = parent(e);
  let target = contextualType(c, e);
  if (kind(p) === K_CallExpression || kind(p) === K_NewExpression) {
    if (signatureCount(c, typeAt(c, expression(p)), kind(p) === K_NewExpression ? CONSTRUCT : CALL) > 1) {
      target = parameterType(s, p, e);
      if (!target || !isAssignable(c, typeAt(c, e), target)) return;
    }
  }
  if (!target) return;
  const targets = nonNullish(target), others = targets.filter((t) => !isClassType(t));
  if (others.length === targets.length) return;
  const inner = skipParens(e);
  if (kind(inner) === K_ObjectLiteralExpression) {
    // A literal is fine only when some member of the target that is no class takes it.
    if (!s.assignableToAny(typeAt(c, inner), others)) s.report(e, "literalToClass");
  } else if (nonNullish(typeAt(c, e)).some((t) => s.isPlainObject(t) && !s.assignableToAny(t, others))) s.report(e, "objectToClass");
  else if (nominalMismatch(s, typeAt(c, e), unionMembers(target))) s.report(e, "nominalClassFlow");
}

/** A type argument bounded by a class must be that class or a subclass, nominally. */
function typeArgumentBounds(s: Subset, call: Node): void {
  const words: number[] = [];
  for (let i = 0, n = q.instantiation(s.c, call, resolvedSignature(s.c, call)); i < n; i++) words.push(q.outAt(s.c, i));
  const count = words[1]!;
  for (let i = 0; 2 + count + i < words.length; i++) {
    const bound = words[2 + count + i]! as Type, arg = words[2 + i]! as Type;
    if (!bound) continue;
    const targets = unionMembers(bound).filter((t) => (typeFlags(t) & (NULLISH | TF_Never)) === 0), others = targets.filter((t) => !isClassType(t));
    if (others.length === targets.length) continue;
    if (nonNullish(arg).some((t) => s.isPlainObject(t) && !s.assignableToAny(t, others))) return s.report(call, "objectToClass");
    if (nominalMismatch(s, arg, targets)) return s.report(call, "nominalClassFlow");
  }
}

// ---- mutable generic containers do not widen (TSS1035)

const LIB_WRITERS: ReadonlySet<string> = new Set(["add", "set", "getOrInsert", "getOrInsertComputed"]);
const LIB_CONTAINERS: ReadonlySet<string> = new Set(["Set", "Map", "WeakSet", "WeakMap"]);

/** Does the type node mention one of `names` in a position that is written? The parameters of a function type flip it. */
function mentions(s: Subset, n: Node, names: ReadonlySet<string>, write: boolean): boolean {
  if (!n) return false;
  const k = kind(n);
  if (k === K_TypeReference && kind(typeName(n)) === K_Identifier && names.has(text(typeName(n)))) return write;
  if (k === K_FunctionType || k === K_ConstructorType) return parameters(n).some((p) => mentions(s, typeNode(p), names, !write)) || mentions(s, typeNode(n), names, write);
  return children(s.c, n).some((child) => mentions(s, child, names, write));
}

/** A member through which a value of a type parameter of its container is written. */
function isWriter(s: Subset, sym: Sym): boolean {
  let r = s.writers.get(sym);
  if (r === undefined) s.writers.set(sym, r = declarations(sym).some((d) => declaresWriter(s, sym, d)));
  return r;
}
function declaresWriter(s: Subset, sym: Sym, d: Node): boolean {
  let holder = parent(d);
  if (!holder) return false;
  if (isParameterProperty(d, holder)) holder = parent(holder); // `constructor(public value: T)`
  if (s.isLibDecl(d)) {
    return (kind(holder) === K_ClassDeclaration || kind(holder) === K_InterfaceDeclaration) && nodeName(holder) !== 0 && LIB_CONTAINERS.has(text(nodeName(holder))) && LIB_WRITERS.has(symbolName(sym));
  }
  if (isDeclarationFile(fileOf(d))) return false;
  // The object type of a generic alias (`type Box<T> = { v: T }`) declares its members like an interface.
  if (kind(holder) === K_TypeLiteral) {
    for (let p = parent(holder); p; p = parent(p)) {
      const k = kind(p);
      if (k === K_TypeAliasDeclaration) holder = p;
      if (k !== K_ParenthesizedType && k !== K_IntersectionType && k !== K_UnionType) break;
    }
  }
  if (!isClassLike(holder) && kind(holder) !== K_InterfaceDeclaration && kind(holder) !== K_TypeAliasDeclaration) return false;
  const names = new Set(typeParameters(holder).map((p) => text(nodeName(p))));
  if (names.size === 0) return false;
  switch (kind(d)) {
    case K_PropertyDeclaration: case K_PropertySignature: case K_Parameter: return !hasModifier(d, MF_Readonly) && mentions(s, typeNode(d), names, true);
    case K_MethodDeclaration: case K_MethodSignature: case K_SetAccessor: return parameters(d).some((p) => mentions(s, typeNode(p), names, true));
    default: return false;
  }
}

function isReadonlyMember(sym: Sym): boolean {
  let getter = false, setter = false;
  for (const d of declarations(sym)) {
    switch (kind(d)) {
      case K_PropertyDeclaration: case K_PropertySignature: case K_Parameter:
        if (hasModifier(d, MF_Readonly)) return true;
        break;
      case K_GetAccessor: getter = true; break;
      case K_SetAccessor: setter = true;
    }
  }
  return getter && !setter;
}

/**
 * The first member through which `target` could write a value that the storage of `source` was not checked for; "" without one. A
 * readonly link forbids replacement, but a writable cell reached through it still aliases the original storage, so instantiated members
 * are followed in pairs.
 */
function writeHole(s: Subset, source: Type, target: Type, seen: Set<string>): string {
  const c = s.c;
  if (typeFlags(source) & TF_TypeParameter && !isThisType(source)) source = baseConstraint(c, source) || source;
  const structural = TF_Object | TF_Intersection, pair = `${source} ${target}`;
  if (source === target || seen.has(pair) || !(typeFlags(source) & structural) || !(typeFlags(target) & structural)) return "";
  seen.add(pair);
  for (const m of propertiesOf(c, source)) {
    const writer = isWriter(s, m);
    if (!writer && !isReadonlyMember(m)) continue;
    const name = symbolName(m), other = propertyOf(c, target, name);
    if (!other || other === m) continue;
    const from = typeOfSymbol(c, m), to = typeOfSymbol(c, other);
    if (!writer || isReadonlyMember(other)) {
      for (const a of nonNullish(from)) for (const b of nonNullish(to)) {
        const hole = a !== b && isAssignable(c, a, b) ? writeHole(s, a, b, seen) : "";
        if (hole !== "") return `${name}.${hole}`;
      }
      continue;
    }
    const have = signaturesOf(c, from, CALL), want = signaturesOf(c, to, CALL);
    if (have.length > 0 && want.length > 0) {
      // The overloads of one declaration pair up in order. The type parameters of a method (`reduce<U>`) are its caller's choice, and
      // those of two declarations never match.
      const params = (g: Sig): Sym[] => signatureParameters(erasedSignature(c, g));
      for (let o = 0; o < have.length && o < want.length; o++) {
        const a = params(have[o]!), b = params(want[o]!);
        for (let i = 0; i < a.length && i < b.length; i++) if (!isAssignable(c, typeOfSymbol(c, b[i]!), typeOfSymbol(c, a[i]!))) return name;
      }
    } else if (have.length === 0 && want.length === 0 && !(isAssignable(c, from, to) && isAssignable(c, to, from))) return name;
  }
  return "";
}

/** The body of the function declaration is one `return new X(…)`: nobody else knows its result. */
export function returnsFresh(fn: Node): boolean {
  if (kind(fn) !== K_FunctionDeclaration || !body(fn)) return false;
  const all = statements(body(fn)), only = all[0];
  return all.length === 1 && only !== undefined && kind(only) === K_ReturnStatement && expression(only) !== 0 && kind(skipParens(expression(only))) === K_NewExpression;
}

function containerWidening(s: Subset, e: Node, all: readonly Type[]): void {
  let inner = skipParens(e);
  while (kind(inner) === K_SatisfiesExpression) inner = skipParens(expression(inner));
  switch (kind(inner)) {
    case K_ConditionalExpression:
      containerWidening(s, whenTrue(inner), all);
      return containerWidening(s, whenFalse(inner), all);
    case K_BinaryExpression: {
      // These give one operand itself; the checker's type of the whole drops a narrower arm. A falsy left operand is no container.
      const op = operator(inner);
      if (op === K_QuestionQuestionToken || op === K_BarBarToken) containerWidening(s, left(inner), all);
      if (op === K_QuestionQuestionToken || op === K_BarBarToken || op === K_AmpersandAmpersandToken) return containerWidening(s, right(inner), all);
      break;
    }
    case K_CallExpression: {
      // Only the result of a factory that is proven fresh can take its contextual storage type; another function may return an alias.
      const d = signatureDeclaration(resolvedSignature(s.c, inner));
      if (d && returnsFresh(d)) return;
      break;
    }
    // A fresh allocation takes the storage type of its target, so nothing else aliases the narrower view.
    case K_ArrayLiteralExpression: case K_ObjectLiteralExpression: case K_NewExpression: return;
  }
  for (const from of nonNullish(typeAt(s.c, inner))) {
    if (s.isArrayOrTuple(from)) continue;
    const targets = all.filter((t) => isAssignable(s.c, from, t));
    let hole = "";
    for (const t of targets) if ((hole = writeHole(s, from, t, new Set())) === "") break;
    if (hole === "") continue;
    s.report(e, "containerWidening", `${typeText(s.c, from)} → ${targets.map((t) => typeText(s.c, t)).join(" | ")}: '${hole}' would accept values its storage was not checked for`);
    return;
  }
}

// ---- a method that uses `this` flowing into a property of a function type (TSS1057)

const isFunctionProperty = (s: Subset, sym: Sym): boolean =>
  sym !== 0 && (symbolFlags(sym) & SF_Property) !== 0 && unionMembers(nonNullable(s.c, typeOfSymbol(s.c, sym))).some((m) => s.callable(m));

function methodToFunctionProperty(s: Subset, e: Node, target: Type): void {
  const c = s.c, inner = skipParens(e);
  if (kind(inner) === K_ObjectLiteralExpression) {
    for (const p of properties(inner)) {
      if (kind(p) !== K_MethodDeclaration || !nodeName(p) || !bodyUsesThis(c, p)) continue;
      // The symbol names a computed key too, such as the late-bound `[Symbol.asyncIterator]() {}`.
      const sym = symbolOfDeclaration(c, p);
      if (!sym) continue;
      const t = nonNullish(target).find((t) => isFunctionProperty(s, propertyOf(c, t, symbolName(sym)))), name = symbolText(c, sym);
      if (t !== undefined) s.report(p, "unboundMethod", `the method '${name}' uses 'this' and becomes the function-typed property '${name}' of ${typeText(c, t)}`);
    }
    return;
  }
  for (const from of nonNullish(typeAt(c, inner))) {
    if (!(typeFlags(from) & TF_Object)) continue;
    for (const t of nonNullish(target)) {
      if (!(typeFlags(t) & TF_Object) || t === from) continue;
      for (const prop of propertiesOf(c, t)) {
        if (!isFunctionProperty(s, prop)) continue;
        const method = propertyOf(c, from, symbolName(prop));
        if (!s.isEscapingMethod(method) || s.isLibSymbol(method)) continue;
        const name = symbolText(c, prop);
        return s.report(e, "unboundMethod", `the method '${name}' of ${typeText(c, from)} would become the function-typed property '${name}' of ${typeText(c, t)}`);
      }
    }
  }
}
