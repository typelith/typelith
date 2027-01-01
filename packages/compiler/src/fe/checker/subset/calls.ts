// Rules on calls, `this` and members: `this` in a plain function needs a declared `this: T` and a method declares none (TSS1019);
// `.call`, `.apply`, `.bind`, `Reflect.apply` and a `thisArg` of the library pass a receiver that fits (receivers.ts); copying a method
// that uses `this` into another object would call it there (TSS1057); the properties of a function are static (TSS1066); and constructs
// without an equivalent (TSS8001): `prototype`, `instanceof` with something that is no class, computed access without a literal key.
import {
  argumentExpression, argumentsOf, baseConstraint, bindingKey, bindingRest, declarations, expression, extendsElement, fileOf, hasModifier, hasStaticModifier, heritageClause, heritageTypes, initializer, isArrayType, isOptionalChain, isPartOfTypeNode,
  isTuple, isWriteAccess, kind, left, nodeName, nonNullable, operator, parent, propertiesOf, propertyOf, resolvedSignature, returnType, right, signatureDeclaration, signatureParameters, signaturesOf, symbolFlags,
  symbolName, tag, text, thisContainer, thisParameter, tupleElementCount, tupleElementFlags, typeArguments, typeArgumentsOf, typeAt, typeFlags, typeFromNode, typeName, typeNode, typeOfSymbol, typeSymbol,
  valueDeclaration, type Node, type Sig, type Sym, type Type,
} from "../checker.gen.ts";
import {
  EF_Optional, EF_Variable, K_ArrowFunction, K_AsExpression, K_BinaryExpression, K_BindingElement, K_CallExpression, K_ClassDeclaration, K_ClassExpression, K_ComputedPropertyName, K_Constructor, K_ElementAccessExpression, K_EqualsToken,
  K_ExportSpecifier, K_ExpressionStatement, K_ExtendsKeyword, K_FunctionDeclaration, K_FunctionExpression, K_GetAccessor, K_Identifier, K_ImportClause, K_ImportSpecifier, K_InstanceOfKeyword, K_MethodDeclaration, K_MethodSignature,
  K_NamespaceImport, K_NewExpression, K_NonNullExpression, K_NumericLiteral, K_ObjectBindingPattern, K_ObjectLiteralExpression, K_Parameter, K_ParenthesizedExpression, K_PropertyAccessExpression, K_PropertyAssignment,
  K_PropertyDeclaration, K_PropertySignature, K_QualifiedName, K_SatisfiesExpression, K_SetAccessor, K_ShorthandPropertyAssignment, K_SourceFile, K_SpreadAssignment, K_SpreadElement, K_StringLiteral, K_SuperKeyword,
  K_TaggedTemplateExpression, K_ThisKeyword, K_TypeAssertionExpression, K_TypeReference, K_VariableDeclaration, MF_Accessor, MF_ParameterPropertyModifier, SF_Class, SF_Function, SF_Method, TF_Any, TF_Intersection, TF_Never, TF_NumberLiteral, TF_Object, TF_StringLike,
  TF_StringLiteral, TF_TypeParameter, TF_UniqueESSymbol, TF_Unknown, TF_Void,
} from "../flags.gen.ts";
import { dataDescriptor, isClassLike, isClassType, isStringLiteral, isSuperData, literalKey, memberName, memberText, nonNullish, refTarget, skipParens, unalias, unionMembers } from "../nodes.ts";
import { bodyUsesThis, isStaticSide } from "../this.ts";
import { isError, isObjectAssign, objectAssign } from "./assign.ts";
import { CALL, CONSTRUCT, functionScope, isAssignmentPattern, isWriteTarget, outermost, stripTypeOnly, type Subset } from "./context.ts";
import { isOnlyMacro } from "../macros.ts";
import { bareCall, checkReceiver, declaresThis, type PassedArgument } from "./receivers.ts";

export function callRules(s: Subset, n: Node): void {
  const c = s.c;
  switch (kind(n)) {
    case K_ThisKeyword: {
      const holder = thisContainer(n);
      if (holder && (kind(holder) === K_FunctionDeclaration || kind(holder) === K_FunctionExpression) && !declaresThis(holder)) {
        s.report(n, "dynamicThis", "'this' in a plain function without a 'this: T' parameter; declare 'this: T', or make it a method or an arrow function");
      }
      return;
    }
    case K_Parameter:
      if (kind(nodeName(n)) === K_Identifier && text(nodeName(n)) === "this") {
        switch (kind(parent(n))) {
          case K_MethodDeclaration: case K_GetAccessor: case K_SetAccessor: case K_Constructor:
            s.report(n, "dynamicThis", "a 'this' parameter on a method or accessor (its receiver is the class or object it belongs to)");
        }
      }
      return;
    case K_BindingElement: return bindingElement(s, n);
    case K_PropertyAssignment: case K_ShorthandPropertyAssignment:
      if (kind(parent(n)) === K_ObjectLiteralExpression) patternPrototype(s, n, nodeName(n), s.patternSource(parent(n)));
      return;
    case K_PropertyAccessExpression:
      memberRules(s, n, text(nodeName(n)), s.sym(nodeName(n)));
      methodAssign(s, n, nodeName(n));
      if (!s.sym(nodeName(n)) && isError(s, nonNullable(c, typeAt(c, expression(n))))) s.report(n, "errorMember", text(nodeName(n)));
      return superAssign(s, n);
    case K_ElementAccessExpression: {
      const key = argumentExpression(n);
      if (isStringLiteral(key)) {
        memberRules(s, n, text(key), s.sym(key));
        methodAssign(s, n, key);
      } else computedPrototype(s, n, key, typeAt(c, expression(n)));
      computedAccess(s, n);
      if (kind(expression(n)) === K_SuperKeyword) superAssign(s, n);
      else if (isWriteTarget(n)) staticWriteKeys(s, n);
      return;
    }
    case K_CallExpression:
      bareCall(s, n, expression(n));
      return call(s, n);
    case K_TaggedTemplateExpression: return bareCall(s, n, tag(n));
    case K_SpreadAssignment: return spreadOfThisMethods(s, expression(n), n, true);
    case K_BinaryExpression:
      if (operator(n) === K_EqualsToken) functionProperty(s, n);
      else if (operator(n) === K_InstanceOfKeyword) instanceOfRight(s, right(n));
      return;
    case K_ClassDeclaration: case K_ClassExpression: return builtInBase(s, n);
  }
}

function bindingElement(s: Subset, n: Node): void {
  if (kind(parent(n)) !== K_ObjectBindingPattern) return;
  if (bindingRest(n)) return spreadOfThisMethods(s, nodeName(n), n, true); // the rest object is a copy, as a spread is
  const key = bindingKey(n) || nodeName(n), from = typeAt(s.c, parent(n));
  patternPrototype(s, n, key, from);
  // `const { assign } = Object` reads the member as `Object.assign` does.
  if (kind(key) === K_Identifier || kind(key) === K_StringLiteral) {
    const member = propertyOf(s.c, from, text(key));
    if (member) memberRules(s, n, text(key), member);
  }
}

function builtInBase(s: Subset, n: Node): void {
  const ext = heritageClause(n, K_ExtendsKeyword);
  if (!ext) return;
  const report = (base: Node, name: string): void => {
    if (name === "Promise" || name === "PromiseConstructor") s.report(base, "promiseSubclass");
    else if (name === "Array" || name === "ArrayConstructor") s.report(base, "arraySubclass");
  };
  for (const base of heritageTypes(ext)) {
    const t = typeAt(s.c, base), of = typeSymbol(refTarget(t));
    if (s.isLibSymbol(of)) report(base, symbolName(of));
    else if (isArrayType(s.c, t)) s.report(base, "arraySubclass");
    else {
      const named = s.sym(skipParens(expression(base)));
      if (s.isLibSymbol(named)) report(base, symbolName(named));
    }
  }
}

// ---- members

/** The prototype of a constructor that the library declares describes the result of instanceof. */
function libPrototype(s: Subset, n: Node, receiver: Type): void {
  if (receiver && s.isLibSymbol(propertyOf(s.c, receiver, "prototype")) && s.constructible(receiver)) s.unsupported(n, "a type-only library constructor prototype in value position");
}
function computedPrototype(s: Subset, n: Node, key: Node, receiver: Type): void {
  if (unionMembers(typeAt(s.c, key)).some((m) => (typeFlags(m) & TF_StringLiteral) !== 0 && literalKey(m) === "prototype")) libPrototype(s, n, receiver);
}
function patternPrototype(s: Subset, n: Node, key: Node, receiver: Type): void {
  if (!receiver || !key) return;
  if (kind(key) === K_ComputedPropertyName) computedPrototype(s, n, expression(key), receiver);
  else if ((kind(key) === K_Identifier || kind(key) === K_StringLiteral) && text(key) === "prototype") libPrototype(s, n, receiver);
}

/** `n` is called as a member (parentheses and type-only wrappers keep the receiver), or is the tag of a template. */
function isCallee(n: Node): boolean {
  for (let top = n; ;) {
    const p = parent(top);
    if (!p) return false;
    switch (kind(p)) {
      case K_ParenthesizedExpression: case K_NonNullExpression: case K_AsExpression: case K_SatisfiesExpression: case K_TypeAssertionExpression:
        if (expression(p) !== top) return false;
        top = p;
        continue;
      case K_CallExpression: case K_NewExpression: return expression(p) === top;
      case K_TaggedTemplateExpression: return tag(p) === top;
      default: return false;
    }
  }
}
/** The call whose callee `n` is, through parentheses. */
function directCall(n: Node): Node {
  const top = outermost(n), p = parent(top);
  return p && kind(p) === K_CallExpression && expression(p) === top ? p : 0 as Node;
}
function isTypedAssertionOperand(e: Node): boolean {
  const top = outermost(e), p = parent(top);
  if (!p || kind(p) !== K_AsExpression && kind(p) !== K_TypeAssertionExpression || expression(p) !== top) return false;
  const t = typeNode(p);
  return !(kind(t) === K_TypeReference && kind(typeName(t)) === K_Identifier && text(typeName(t)) === "const");
}

/** A read of the member `name`; `n` is the access or the binding element that destructures it. */
function memberRules(s: Subset, n: Node, name: string, sym: Sym): void {
  switch (name) {
    case "call": case "apply": case "bind":
      if (s.isLibMember(sym, "CallableFunction", "Function") && !isCallee(n)) s.report(n, "dynamicThis", `'.${name}' may only be used directly in call position`);
  }
  switch (name) {
    case "get": case "apply": {
      if (!s.isLibMember(sym, "Reflect")) return;
      const at = directCall(n);
      if (!at || typeArguments(at).length === 0 && !isTypedAssertionOperand(at)) s.report(n, "reflectTypeArgument");
      return;
    }
    case "prototype": {
      if (kind(n) === K_BindingElement) return; // patternPrototype
      const receiver = expression(n);
      libPrototype(s, n, typeAt(s.c, receiver));
      const of = unalias(s.c, s.sym(stripTypeOnly(receiver)));
      if (of && symbolFlags(of) & SF_Class) s.unsupported(n, "'prototype' of a class (there is no prototype chain)");
      return;
    }
    case "constructor":
      if (kind(n) === K_BindingElement || isWriteAccess(n) || !s.isLibSymbol(sym)) return;
      if (!nonNullish(typeAt(s.c, expression(n))).every((t) => isClassType(t) || (typeFlags(t) & TF_TypeParameter) !== 0)) s.unsupported(n, "'.constructor' on a value that is not a class instance");
      return;
    case "assign": {
      if (!isObjectAssign(s, sym)) return;
      const at = directCall(n);
      if (at) objectAssign(s, at);
      else s.report(n, "objectAssign", "it must be called directly");
    }
  }
}

/** `o.m = v` where m is a method of a class: it is on the prototype, so there is no slot to write. */
function methodAssign(s: Subset, n: Node, name: Node): void {
  if (!isWriteTarget(n) || kind(expression(n)) === K_SuperKeyword) return; // superAssign checks the descriptor of the base
  const sym = s.sym(name);
  if (sym && declarations(sym).some((d) => kind(d) === K_MethodDeclaration && !hasStaticModifier(d) && isClassLike(parent(d)))) s.unsupported(n, `assignment to member '${memberText(symbolName(sym))}'`);
}

/** One store has one kind: a union of keys that can select both a data property and a setter of a constructor needs narrowing. */
function staticWriteKeys(s: Subset, n: Node): void {
  const keys = unionMembers(typeAt(s.c, argumentExpression(n))), of = typeAt(s.c, expression(n));
  if (keys.length < 2) return;
  const isData = (t: Type): boolean => { const key = literalKey(t); return key !== undefined && dataDescriptor(propertyOf(s.c, of, key), true) !== 0; };
  if (keys.some(isData) && !keys.every(isData)) s.report(n, "superAssign", "computed constructor write mixes static data and accessor keys; narrow the key before assigning");
}

/** Every descriptor of the base that the key can select is writable. */
function superAssign(s: Subset, l: Node): void {
  if (kind(expression(l)) !== K_SuperKeyword || !isWriteTarget(l)) return;
  const writable = (sym: Sym): boolean => sym !== 0 && declarations(sym).some((d) => kind(d) === K_SetAccessor || isSuperData(d) || kind(d) === K_PropertyDeclaration && hasModifier(d, MF_Accessor));
  if (kind(l) === K_PropertyAccessExpression) {
    if (!writable(s.sym(nodeName(l)))) s.report(l, "superAssign");
    return;
  }
  const keys = unionMembers(typeAt(s.c, argumentExpression(l))), p = parent(outermost(l));
  if (keys.length > 1 && (kind(p) !== K_BinaryExpression || operator(p) !== K_EqualsToken)) return s.report(l, "superAssign", "a compound super assignment requires a single literal key for the base read");
  for (const t of keys) {
    const key = literalKey(t);
    if (key === undefined) return s.report(l, "superAssign", "computed super assignment requires a finite union of string or number literal keys");
    if (!writable(propertyOf(s.c, typeAt(s.c, expression(l)), key))) return s.report(l, "superAssign", `no base setter, method or static field for computed key '${key}'`);
  }
}

/** A name of a class, an enum or a built-in object (`Math`, `JSON`): its members are resolved statically. */
export const isStatic = (s: Subset, e: Node): boolean => isStaticSide(s.c, e, false, (sym) => s.isLibSymbol(sym));

/** `o[k]` on an object of a fixed shape needs a key of a literal type. */
function computedAccess(s: Subset, n: Node): void {
  const c = s.c, key = argumentExpression(n), bare = skipParens(key);
  if (isStringLiteral(key) || kind(key) === K_NumericLiteral) return;
  const of = typeAt(c, key);
  if (typeFlags(of) & (TF_UniqueESSymbol | TF_Any | TF_Never)) return;
  // A union of literals is lowered as a choice among the members.
  if (unionMembers(of).every((m) => (typeFlags(m) & (TF_StringLiteral | TF_NumberLiteral)) !== 0)) return;
  const object = typeAt(c, expression(n)), what = "computed member access on an object (the key must have a literal type)";
  if (typeFlags(object) & TF_TypeParameter) {
    const base = baseConstraint(c, object); // the members are known only for an instantiation
    if (!base || !s.isArrayOrTuple(base) && !(typeFlags(base) & TF_StringLike) && !s.indexType(base)) s.unsupported(n, what);
    return;
  }
  if (kind(bare) === K_PropertyAccessExpression && kind(expression(bare)) === K_Identifier && text(expression(bare)) === "Symbol") return; // TSS1015
  // Every member of a union must take the key, not one of them.
  const takes = (t: Type): boolean => !(typeFlags(t) & TF_Object) || s.isArrayOrTuple(t) || s.indexType(t) !== 0 || s.isLibSymbol(typeSymbol(refTarget(t))) || s.callable(t);
  if (nonNullish(object).every(takes) || isStatic(s, stripTypeOnly(expression(n)))) return; // TSS1055 covers static members
  s.unsupported(n, what);
}

// ---- calls

/** `.call` / `.apply` / `.bind`, the receivers of Reflect and a `thisArg` of the library. A spread argument is followed to the positions it covers. */
function call(s: Subset, n: Node): void {
  const callee = stripTypeOnly(expression(n)), args = argumentsOf(n), member = memberName(callee);
  if (member) {
    const name = text(member), sym = s.sym(member);
    if ((name === "call" || name === "apply" || name === "bind") && s.isLibMember(sym, "CallableFunction", "Function")) return checkReceiver(s, n, expression(callee), passedAt(s, args, 0), `'.${name}'`);
    if ((name === "apply" || name === "get" || name === "set") && s.isLibMember(sym, "Reflect")) {
      if (name === "apply") {
        const fn = passedAt(s, args, 0);
        if (fn?.spread === true) s.report(n, "dynamicThis", "'Reflect.apply' with the function in a spread argument: its receiver cannot be checked");
        else if (fn !== undefined) checkReceiver(s, n, fn.node, passedAt(s, args, 1), "'Reflect.apply'");
      } else {
        const receiver = passedAt(s, args, name === "get" ? 2 : 3);
        if (receiver !== undefined) s.report(receiver.node, "dynamicThis", `'Reflect.${name}' with a 'receiver'`);
      }
      return;
    }
  }
  const signature = resolvedSignature(s.c, n);
  addonDlopen(s, n, signature);
  if (!signature || !s.isLibDecl(signatureDeclaration(signature))) return;
  for (const [i, p] of signatureParameters(signature).entries()) {
    if (i === 0 || symbolName(p) !== "thisArg") continue;
    const receiver = passedAt(s, args, i), callback = passedAt(s, args, i - 1);
    if (receiver === undefined || callback === undefined) continue;
    if (callback.spread) s.report(receiver.node, "dynamicThis", "a callback's 'thisArg' with the callback in a spread argument: its receiver cannot be checked");
    else checkReceiver(s, receiver.node, callback.node, receiver, "a callback's 'thisArg'");
  }
}

/** What the call passes at parameter position `i`, tuple spreads followed element by element; undefined when no argument reaches it. */
function passedAt(s: Subset, args: readonly Node[], i: number): PassedArgument | undefined {
  const c = s.c, unknown = (node: Node): PassedArgument => ({ node, spread: true, type: 0 as Type, optional: false });
  let at = 0;
  let shifted = 0 as Node; // the spread after whose optional element no position is certain
  for (const a of args) {
    if (shifted && i >= at) return unknown(shifted);
    if (kind(a) !== K_SpreadElement) {
      if (at === i) return { node: a, spread: false, type: typeAt(c, a), optional: false };
      at++;
      continue;
    }
    const t = typeAt(c, expression(a));
    if (!isTuple(t)) return i >= at ? unknown(a) : undefined; // an array or another iterable: length and elements unknown
    const elements = typeArgumentsOf(c, t);
    for (let k = 0, count = tupleElementCount(t); k < count; k++) {
      const flags = tupleElementFlags(t, k), type = elements[k];
      if (flags & EF_Variable || type === undefined) return i >= at ? unknown(a) : undefined;
      if (at === i) return { node: a, spread: true, type, optional: (flags & EF_Optional) !== 0 };
      at++;
      if (flags & EF_Optional) shifted = a;
    }
  }
  return shifted && i >= at ? unknown(shifted) : undefined;
}

/**
 * `{ ...o }` and `Object.assign(t, o)` would copy a method that uses `this` into another object. Classes do not count: their methods are
 * on the prototype, which neither copies.
 */
export function spreadOfThisMethods(s: Subset, source: Node, at: Node, signatures: boolean): void {
  if (isAssignmentPattern(parent(at))) return;
  for (const t of nonNullish(typeAt(s.c, source))) {
    if (!(typeFlags(t) & (TF_Object | TF_Intersection)) || s.classSymbol(t)) continue;
    for (const p of propertiesOf(s.c, t)) {
      if (s.isLibSymbol(p)) continue;
      for (const d of declarations(p)) {
        const uses = kind(d) === K_MethodDeclaration && kind(parent(d)) === K_ObjectLiteralExpression && bodyUsesThis(s.c, d);
        const may = signatures && kind(d) === K_MethodSignature && !declaresNoThis(s, p);
        if (!uses && !may) continue;
        return s.report(at, "unboundMethod", `the copied method '${memberText(symbolName(p))}' ${uses ? "uses" : "may use"} 'this' and would be called on the new object`);
      }
    }
  }
}
/** Every signature of the method declares `this: void`, so no method that uses `this` can satisfy it. */
function declaresNoThis(s: Subset, method: Sym): boolean {
  const all = signaturesOf(s.c, nonNullable(s.c, typeOfSymbol(s.c, method)), CALL);
  return all.length > 0 && all.every((g) => { const p = thisParameter(g); return p !== 0 && (typeFlags(typeOfSymbol(s.c, p)) & TF_Void) !== 0; });
}

function instanceOfRight(s: Subset, r: Node): void {
  const sym = unalias(s.c, s.sym(stripTypeOnly(r)));
  if (sym && symbolFlags(sym) & SF_Class) return;
  for (const m of nonNullish(typeAt(s.c, r))) {
    const all = signaturesOf(s.c, m, CONSTRUCT);
    if (all.length === 0) return s.unsupported(r, "'instanceof' with a non-class right-hand side");
    const isClass = (g: Sig): boolean => { const t = returnType(s.c, g); return isClassType(t) || s.isLibDecl(signatureDeclaration(g)) || (typeFlags(t) & TF_TypeParameter) !== 0; };
    if (!all.every(isClass)) return s.unsupported(r, "'instanceof' with a right-hand side that may be a function that is not a class");
  }
}

// ---- properties of functions (TSS1066)

/** The assignment `f.x = v` of an expando member: its declaration is the assignment or the left side of it. */
function expandoAssignment(d: Node): Node {
  const a = kind(d) === K_BinaryExpression ? d : parent(outermost(d));
  return a && kind(a) === K_BinaryExpression && operator(a) === K_EqualsToken ? a : 0 as Node;
}
/**
 * The assignment declares the member of the function statically: a statement at the top level of the module for a function of the
 * module, or in the same list as the declaration of a local function. Its slot is then fixed at compile time.
 */
function isStaticExpando(s: Subset, assign: Node, fn: Node): boolean {
  const statement = parent(assign);
  if (!statement || kind(statement) !== K_ExpressionStatement || fileOf(fn) !== s.file) return false;
  const holder = parent(statement);
  return kind(holder) === K_SourceFile && kind(functionScope(fn)) === K_SourceFile || kind(fn) === K_FunctionDeclaration && parent(fn) === holder;
}
/** A property that is declared statically somewhere may be written anywhere. */
function functionProperty(s: Subset, assign: Node): void {
  const l = skipParens(left(assign));
  if (kind(l) !== K_PropertyAccessExpression && kind(l) !== K_ElementAccessExpression) return;
  const receiver = stripTypeOnly(expression(l));
  if (kind(receiver) !== K_Identifier) return;
  const of = unalias(s.c, s.sym(receiver)), fn = of ? valueDeclaration(of) : 0 as Node;
  if (!fn) return;
  const init = kind(fn) === K_VariableDeclaration && initializer(fn) ? kind(skipParens(initializer(fn))) : 0;
  if (!(symbolFlags(of) & SF_Function) && init !== K_ArrowFunction && init !== K_FunctionExpression) return;
  const named = kind(l) === K_PropertyAccessExpression, member = s.sym(named ? nodeName(l) : argumentExpression(l));
  if (!member) {
    if (!named) s.report(l, "functionProperty", "a computed property of a function");
    return;
  }
  if (isStaticExpando(s, assign, fn)) return;
  const expandos = declarations(member).filter((d) => kind(d) === K_BinaryExpression || kind(d) === K_PropertyAccessExpression || kind(d) === K_ElementAccessExpression);
  if (expandos.length === 0 || expandos.some((d) => { const a = expandoAssignment(d); return a !== 0 && isStaticExpando(s, a, fn); })) return;
  s.report(l, "functionProperty");
}

// ---- lith:ffi

const FFI = "lith:ffi";
/**
 * The overload `dlopen<T>(path)` projects a Node-API addon onto T, so T is written at the call and concrete. The TIR writes explicit and
 * inferred type arguments alike, so `const a: Addon = dlopen(path)` is rejected here.
 */
function addonDlopen(s: Subset, n: Node, signature: Sig): void {
  if (!signature || signatureParameters(signature).length !== 1) return;
  const d = signatureDeclaration(signature);
  if (!d || kind(d) !== K_FunctionDeclaration || !nodeName(d) || text(nodeName(d)) !== "dlopen" || s.keyOf(d) !== FFI) return;
  const args = typeArguments(n);
  if (args.length !== 1) return s.report(n, "ffiAddonType");
  if (typeFlags(typeFromNode(s.c, args[0]!)) & (TF_Any | TF_Unknown | TF_Never | TF_TypeParameter)) s.report(args[0]!, "ffiAddonType");
}

/**
 * A function or method that is only a macro makes sense only as the callee of a call, and a subclass cannot redefine such a method: the call is
 * expanded for the declared type. The symbol is resolved through aliases; names in imports, exports and types are no uses.
 */
export function macroEscape(s: Subset, id: Node): void {
  const p = parent(id);
  if (!p || isPartOfTypeNode(id)) return;
  let use = id;
  switch (kind(p)) {
    case K_ImportSpecifier: case K_ExportSpecifier: case K_ImportClause: case K_NamespaceImport: case K_QualifiedName: case K_FunctionDeclaration: case K_ClassDeclaration: return;
    case K_PropertyAccessExpression:
      if (nodeName(p) === id) use = p;
      break;
    case K_ElementAccessExpression:
      if (argumentExpression(p) === id) use = p;
      break;
    case K_Parameter:
      if (nodeName(p) === id && hasModifier(p, MF_ParameterPropertyModifier)) redefined(s, id, parent(parent(p)));
      return;
    case K_PropertyAssignment: case K_PropertyDeclaration: case K_PropertySignature: case K_MethodDeclaration: case K_MethodSignature:
      if (nodeName(p) === id) return redefined(s, id, parent(p));
  }
  const sym = unalias(s.c, s.sym(id));
  if (!sym || !(symbolFlags(sym) & (SF_Function | SF_Class | SF_Method))) return;
  const top = outermost(use), at = parent(top);
  if (at && kind(at) === (symbolFlags(sym) & SF_Class ? K_NewExpression : K_CallExpression) && expression(at) === top
      && !(symbolFlags(sym) & SF_Method && (isOptionalChain(at) || kind(expression(top)) === K_SuperKeyword))) return;
  // `x instanceof C` and the static members of a class need no macro
  if (at && symbolFlags(sym) & SF_Class && (kind(at) === K_PropertyAccessExpression || kind(at) === K_BinaryExpression && operator(at) === K_InstanceOfKeyword)) return;
  if (isOnlyMacro(s.c, sym, s.params)) s.report(use, "macroEscape", symbolName(sym));
}
function redefined(s: Subset, name: Node, cls: Node): void {
  const base = isClassLike(cls) ? extendsElement(cls) : 0 as Node, sym = base && propertyOf(s.c, typeAt(s.c, base), text(name));
  if (sym && symbolFlags(sym) & SF_Method && isOnlyMacro(s.c, sym, s.params)) s.report(name, "macroEscape", `${symbolName(sym)} of the base class`);
}
