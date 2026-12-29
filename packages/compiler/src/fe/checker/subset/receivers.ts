// Rules on values that require a receiver (../this.ts). Such a value is not called bare, and does not flow into a position whose function
// type has no `this` or one that the value does not accept (TSS1057). Comparisons, `typeof`, member reads and explicit `as` assertions
// are no flows; an assertion that drops `this` is checked at run time by the entry of the closure. The receiver that `.call`, `.apply`,
// `.bind`, `Reflect.apply` and a `thisArg` of the library pass has a static type that fits, nominally for a class (TSS1019).
import {
  argumentsOf, baseConstraint, baseTypesOf, body, condition, contextualType, expression, hasRestParameter, initializer, isAssignable, isPartOfTypeNode, isPartOfTypeQuery, kind, left, minArgumentCount, nodeName,
  objectFlags, operator, parameters, parent, propertyOf, resolvedSignature, right, signatureCount, signatureDeclaration, signatureFlags, signatureParameters, signaturesOf, symbolName, tag, text, thisParameter, typeAt, typeFlags,
  typeNode, typeOfSymbol, typeSymbol, typeText, valueDeclaration, type Checker, type Node, type Sig, type Sym, type Type,
} from "../checker.gen.ts";
import {
  GF_IsSignatureCandidateForOverloadFailure, K_AmpersandAmpersandToken, K_ArrayLiteralExpression, K_ArrowFunction, K_BarBarToken, K_BinaryExpression, K_BindingElement, K_BreakStatement, K_CallExpression, K_ClassDeclaration,
  K_ClassExpression, K_CommaToken, K_ConditionalExpression, K_ContinueStatement, K_ElementAccessExpression, K_EnumDeclaration, K_EnumMember, K_ExportAssignment, K_ExportSpecifier, K_FunctionDeclaration, K_FunctionExpression,
  K_GetAccessor, K_Identifier, K_ImportClause, K_ImportEqualsDeclaration, K_ImportKeyword, K_ImportSpecifier, K_InterfaceDeclaration, K_LabeledStatement, K_MethodDeclaration, K_MethodSignature, K_ModuleDeclaration,
  K_NamespaceImport, K_NewExpression, K_ObjectLiteralExpression, K_Parameter, K_PropertyAccessExpression, K_PropertyAssignment, K_PropertyDeclaration, K_PropertySignature, K_QualifiedName, K_QuestionQuestionToken,
  K_ReturnStatement, K_SetAccessor, K_ShorthandPropertyAssignment, K_SpreadElement, K_StringLiteral, K_SuperKeyword, K_TaggedTemplateExpression, K_ThisKeyword, K_TypeAliasDeclaration, K_TypeParameter, K_VariableDeclaration,
  K_YieldExpression, OF_ClassOrInterface, TF_Any, TF_Object, TF_TypeParameter, TF_Undefined, TF_Union, TF_Unknown, TF_Void,
} from "../flags.gen.ts";
import { isClassType, isSameValue, memberName, nonNullish, refTarget, referenced, skipParens, snippet, unionMembers } from "../nodes.ts";
import { declaredThis, thisParts, type ThisInfo } from "../this.ts";
import { CALL, isMethod, isWriteTarget, stripTypeOnly, type Subset } from "./context.ts";
import { storesRight } from "./flow.ts";

/** What a call passes at one parameter position. */
export interface PassedArgument {
  /** The argument there, or the spread argument that covers the position */
  readonly node: Node;
  readonly spread: boolean;
  /** Its type; 0 for an element of a spread that is not known statically */
  readonly type: Type;
  /** The element of the spread is optional. */
  readonly optional: boolean;
}

export function declaresThis(fn: Node): boolean {
  const first = parameters(fn)[0], name = first === undefined ? 0 as Node : nodeName(first);
  return name !== 0 && kind(name) === K_Identifier && text(name) === "this";
}
const isCallable = (s: Subset, t: Type): boolean => nonNullish(t).some((m) => s.callable(m));

/** The class or interface of `t` is that of `base` or declares it as a base, transitively. */
export function derivesFrom(c: Checker, t: Type, base: Sym, depth = 0): boolean {
  const of = refTarget(t);
  if (typeSymbol(of) === base) return true;
  return depth <= 32 && (objectFlags(of) & OF_ClassOrInterface) !== 0 && baseTypesOf(c, of).some((b) => derivesFrom(c, b, base, depth + 1));
}

function receiverFits(s: Subset, source: Type, target: Type): boolean {
  const c = s.c;
  if (!source || !target) return false;
  if (source === target) return true; // a generic receiver keeps its identity before its constraint is looked at
  if (!isAssignable(c, source, target)) return false;
  const targets = unionMembers(target);
  return unionMembers(source).every((of) => {
    const m = typeFlags(of) & TF_TypeParameter ? baseConstraint(c, of) || of : of;
    return targets.some((t) => {
      const sym = typeSymbol(refTarget(t));
      // A class, or a built-in type, which its own std class implements: nominal
      const nominal = sym !== 0 && (isClassType(t) || s.isLibSymbol(sym) && (typeFlags(t) & TF_Object) !== 0);
      return nominal ? derivesFrom(c, m, sym) : isAssignable(c, m, t);
    });
  });
}
const isLiteralObject = (t: Type, literal: Node): boolean => {
  const members = unionMembers(t);
  return members.length > 0 && members.every((m) => typeSymbol(m) !== 0 && valueDeclaration(typeSymbol(m)) === literal);
};
function fits(s: Subset, have: ThisInfo, want: ThisInfo): boolean {
  if (want.literal) return have.literal === want.literal || !have.literal && isLiteralObject(have.type, want.literal);
  return receiverFits(s, have.type, want.type);
}
/** Every receiver that fits what the one value declares also fits what the other declares. */
const allFit = (s: Subset, have: ThisInfo, want: ThisInfo): boolean => thisParts(want).every((w) => thisParts(have).some((h) => fits(s, h, w)));

/** `call` resolved to `signature` cleanly, not as the fallback for a failed overload resolution. */
function matches(c: Checker, call: Node, signature: Sig): boolean {
  if (!signature || !signatureDeclaration(signature) || signatureFlags(signature) & GF_IsSignatureCandidateForOverloadFailure) return false;
  if (kind(call) !== K_CallExpression) return true;
  const args = argumentsOf(call), params = signatureParameters(signature), rest = hasRestParameter(signature);
  if (args.length < minArgumentCount(signature) || !rest && args.length > params.length) return false;
  const fixed = rest && params.length > 0 ? params.length - 1 : params.length;
  for (const [i, a] of args.entries()) {
    if (kind(a) === K_SpreadElement) return true;
    if (i < fixed && !isAssignable(c, typeAt(c, a), typeOfSymbol(c, params[i]!))) return false;
  }
  return true;
}

/** `callee` is called without a receiver, but its value requires one. */
export function bareCall(s: Subset, call: Node, callee: Node): void {
  const c = s.c;
  let inner = callee;
  while (isSameValue(inner)) inner = expression(inner);
  switch (kind(inner)) { case K_PropertyAccessExpression: case K_ElementAccessExpression: case K_SuperKeyword: case K_ImportKeyword: return; }
  const type = typeAt(c, callee);
  if (!isCallable(s, type)) return;
  const bare = (t: Type): void => s.report(call, "unboundMethod", `\`${snippet(callee)}\` requires 'this: ${typeText(c, t)}' and is called without a receiver`);
  if (!(typeFlags(type) & TF_Union) && signatureCount(c, type, CALL) > 1) {
    const signature = resolvedSignature(c, call);
    if (matches(c, call, signature)) {
      const p = thisParameter(signature);
      if (p) {
        const t = typeOfSymbol(c, p);
        if (s.receivers.needsReceiver(t)) bare(t);
        return;
      }
      // An overload without `this` may be called bare, unless the callee is a method read as a value.
      if (kind(inner) !== K_Identifier || s.receivers.variable(referenced(c, inner))?.unbound !== true) return;
    }
  }
  const t = s.receivers.required(callee);
  if (t) bare(t);
}

/** `x.m.bind(x)` / `this.m.call(this)`: the receiver and the argument are the same binding, or both the lexical `this`. */
function isOwnReceiver(s: Subset, fn: Node, arg: Node): boolean {
  const access = stripTypeOnly(fn), name = memberName(access);
  if (!name || !isMethod(s.sym(name))) return false;
  const a = stripTypeOnly(expression(access)), b = stripTypeOnly(arg);
  if (kind(a) === K_ThisKeyword && kind(b) === K_ThisKeyword) return true;
  return kind(a) === K_Identifier && kind(b) === K_Identifier && s.sym(a) !== 0 && s.sym(a) === s.sym(b);
}

/** Only a missing argument and undefined / void supply no receiver; null is a value. */
export function checkReceiver(s: Subset, at: Node, fn: Node, passed: PassedArgument | undefined, what: string): void {
  const c = s.c, need = s.receivers.info(fn);
  if (!need.type || passed !== undefined && !passed.spread && isOwnReceiver(s, fn, passed.node)) return;
  const source = passed?.type ?? 0 as Type;
  const missing = passed === undefined || source !== 0 && (typeFlags(source) & (TF_Undefined | TF_Void)) !== 0;
  if (need.required && (missing || passed.optional)) {
    return s.report(at, "dynamicThis", `${what} may pass no receiver, but \`${snippet(fn)}\` requires 'this: ${typeText(c, need.type)}'`);
  }
  if (missing) return;
  for (const p of thisParts(need)) {
    if (!p.literal && typeFlags(p.type) & (TF_Any | TF_Unknown)) continue;
    if (!source) return s.report(at, "dynamicThis", `${what} takes an unknown spread receiver for 'this: ${typeText(c, p.type)}'`);
    if (!fits(s, declaredThis(source, false), p)) {
      return s.report(at, "dynamicThis", `${what}: receiver '${typeText(c, source)}' does not satisfy 'this: ${typeText(c, p.type)}' (class and literal receivers are nominal)`);
    }
  }
}

/** An identifier in the position of an expression, not the name of a declaration or a member. */
function isValue(n: Node): boolean {
  const p = parent(n);
  if (!p) return false;
  switch (kind(p)) {
    case K_PropertyAccessExpression: return expression(p) === n;
    case K_VariableDeclaration: case K_Parameter: case K_PropertyAssignment: case K_PropertyDeclaration: case K_BindingElement: case K_EnumMember: return initializer(p) === n;
    case K_QualifiedName: case K_FunctionDeclaration: case K_FunctionExpression: case K_MethodDeclaration: case K_ImportSpecifier: case K_ExportSpecifier: case K_ImportClause: case K_NamespaceImport: case K_ClassDeclaration:
    case K_ClassExpression: case K_InterfaceDeclaration: case K_TypeAliasDeclaration: case K_EnumDeclaration: case K_GetAccessor: case K_SetAccessor: case K_PropertySignature: case K_MethodSignature: case K_TypeParameter:
    case K_LabeledStatement: case K_BreakStatement: case K_ContinueStatement: case K_ModuleDeclaration: case K_ImportEqualsDeclaration: return false;
    default: return true;
  }
}

/** The outermost node that has the value of `e` unchanged: through parentheses, `!`, `satisfies`, the arms of `?:`, `||`, `&&`, `??` and the right of a comma. */
function sameValue(e: Node): Node {
  for (let top = e; ;) {
    const p = parent(top);
    if (!p) return top;
    let through = isSameValue(p);
    if (kind(p) === K_ConditionalExpression) through = condition(p) !== top;
    else if (kind(p) === K_BinaryExpression) {
      const op = operator(p);
      through = op === K_BarBarToken || op === K_AmpersandAmpersandToken || op === K_QuestionQuestionToken || op === K_CommaToken && right(p) === top;
    }
    if (!through) return top;
    top = p;
  }
}

/** Whether `p` takes the value `top` as one: the callee and the object of an access are checked elsewhere. */
function takes(p: Node, top: Node): boolean {
  switch (kind(p)) {
    case K_CallExpression: case K_NewExpression: case K_PropertyAccessExpression: case K_ElementAccessExpression: return expression(p) !== top;
    case K_TaggedTemplateExpression: return tag(p) !== top;
    case K_VariableDeclaration: return initializer(p) === top && typeNode(p) !== 0; // without an annotation the binding inherits the requirement
    case K_BinaryExpression: {
      const l = kind(skipParens(left(p)));
      return storesRight(operator(p)) && right(p) === top && l !== K_ArrayLiteralExpression && l !== K_ObjectLiteralExpression;
    }
    case K_Parameter: case K_PropertyDeclaration: case K_BindingElement: return initializer(p) === top;
    case K_ArrowFunction: return body(p) === top;
    case K_ReturnStatement: case K_PropertyAssignment: case K_ShorthandPropertyAssignment: case K_ArrayLiteralExpression: case K_YieldExpression: case K_ExportAssignment: case K_SpreadElement: return true;
    default: return false;
  }
}

/** A value that requires a receiver and flows somewhere. */
export function receiverRules(s: Subset, n: Node): void {
  switch (kind(n)) {
    case K_Identifier:
      if (!isValue(n)) return;
      break;
    case K_PropertyAccessExpression: case K_ElementAccessExpression: case K_CallExpression: case K_FunctionExpression: break;
    default: return;
  }
  if (isPartOfTypeNode(n) || isPartOfTypeQuery(n) || isWriteTarget(n)) return;
  const c = s.c, top = sameValue(n), p = parent(top);
  // The consumer sees every arm of `?:` / `||` / `&&` / `??`, not only the arm n.
  if (!p || !takes(p, top) || s.sunk.has(top) || !isCallable(s, typeAt(c, top))) return;
  const need = s.receivers.info(top);
  if (!need.required) return;
  s.sunk.add(top);
  const what = `\`${snippet(top)}\` requires 'this: ${typeText(c, need.type)}'`;
  let target: Type;
  switch (kind(p)) {
    case K_PropertyAssignment: case K_ShorthandPropertyAssignment: {
      const slot = methodSlot(s, p, need);
      if (slot === false) s.report(top, "unboundMethod", `${what}, which this object's type does not provide`);
      if (slot !== undefined) return;
      target = contextualType(c, top);
      break;
    }
    case K_BinaryExpression: {
      const to = skipParens(left(p)), have = kind(to) === K_Identifier ? s.receivers.variable(s.sym(to)) : undefined;
      if (have !== undefined) {
        if (!have.required || !allFit(s, have, need)) s.report(top, "unboundMethod", `${what}, which the variable's other values do not`);
        return;
      }
      target = typeAt(c, to);
      break;
    }
    case K_VariableDeclaration: case K_Parameter: case K_PropertyDeclaration: case K_BindingElement: target = typeAt(c, nodeName(p)); break;
    case K_CallExpression: case K_NewExpression:
      if (suppliesThisArg(s, p, top)) return;
      target = contextualType(c, top);
      break;
    case K_SpreadElement: return;
    default: target = contextualType(c, top);
  }
  if (!target) return s.report(top, "unboundMethod", `${what} and flows into a position whose inferred type has no 'this'`);
  for (const m of nonNullish(target)) for (const g of signaturesOf(c, m, CALL)) {
    const param = thisParameter(g), t = param ? typeOfSymbol(c, param) : 0 as Type;
    if (!s.receivers.needsReceiver(t)) return s.report(top, "unboundMethod", `${what} and flows into '${typeText(c, m)}', which has no 'this'`);
    if (!allFit(s, declaredThis(t, false), need)) {
      return s.report(top, "unboundMethod", `${what} and flows into '${typeText(c, m)}', whose 'this: ${typeText(c, t)}' does not satisfy every receiver constraint (including literal identity)`);
    }
  }
}

/**
 * The member `p` of an object literal fills a method of its contextual type. A member call passes the object itself as the receiver, so
 * the value fits when the type of the object fits its `this`. Undefined when `p` fills no such method.
 */
function methodSlot(s: Subset, p: Node, need: ThisInfo): boolean | undefined {
  const c = s.c, name = nodeName(p);
  if (kind(name) !== K_Identifier && kind(name) !== K_StringLiteral) return undefined;
  const holders = nonNullish(contextualType(c, parent(p)));
  for (const h of holders) {
    const slot = propertyOf(c, h, text(name));
    if (!isMethod(slot)) return undefined;
    // Else the declared receiver is checked, not the object.
    if (nonNullish(typeOfSymbol(c, slot)).some((m) => signaturesOf(c, m, CALL).some((g) => thisParameter(g) !== 0))) return undefined;
  }
  return holders.length === 0 ? undefined : thisParts(need).every((w) => !w.literal && holders.every((h) => receiverFits(s, h, w.type)));
}

/** `arg` is the callback of a call of the library that also passes a `thisArg`. */
function suppliesThisArg(s: Subset, call: Node, arg: Node): boolean {
  const signature = resolvedSignature(s.c, call);
  if (!signature || !s.isLibDecl(signatureDeclaration(signature))) return false;
  const args = argumentsOf(call);
  return signatureParameters(signature).some((p, i) => i > 0 && i < args.length && args[i - 1] === arg && symbolName(p) === "thisArg");
}
