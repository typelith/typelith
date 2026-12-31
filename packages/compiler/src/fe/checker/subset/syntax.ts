// The rules on syntax and names, on class expressions and computed keys, and the compile-time check of constant regular expressions.
import * as q from "lith:native:checker";
import {
  argumentExpression, argumentsOf, assignmentTarget, awaitModifier, bigintType, bindingKey, bindingRest, body, booleanType, caseBlock, clauses, baseConstraint, combinedNodeFlags, contextualType, declarationList,
  declarations, elements, end, exportClause, exportLocalTarget, exportModule, exportSpecifierTypeOnly, exportTypeOnly, exportsOf, expression, fileOf, hasModifier, hasStaticModifier, heritageToken, importClause, initializer, namedBindings, specifierKey, isAssignable,
  isDeclarationFile, isPartOfTypeNode, isTypeOnlyImport, kind, left, metaKeyword, nodeFlags, nodeName, nonNullable, numberType, operator, operatorToken, parent, pos, prefixOperand, prefixOperator, properties, propertyOf, right, statements, stringType,
  symbolAt, symbolFlags, symbolName, templateSpans, text, typeAt, typeFlags, typeMembers, typeNode, valueDeclaration, whenFalse, whenTrue, type Checker, type Node, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_AmpersandAmpersandToken, K_AnyKeyword, K_ArrayLiteralExpression, K_ArrowFunction, K_AsExpression, K_AwaitExpression, K_BarBarToken, K_BinaryExpression, K_BindingElement, K_CallExpression, K_ClassDeclaration,
  K_ClassExpression, K_CommaToken, K_ComputedPropertyName, K_ConditionalExpression, K_Constructor, K_Decorator, K_DoStatement, K_ElementAccessExpression, K_EnumDeclaration, K_EnumMember, K_EqualsEqualsToken, K_EqualsToken,
  K_ExclamationEqualsToken, K_ExportDeclaration, K_ExportSpecifier, K_ExpressionStatement, K_ExpressionWithTypeArguments, K_ExtendsKeyword, K_ForInStatement, K_ForOfStatement, K_ForStatement, K_FunctionDeclaration,
  K_FunctionExpression, K_GetAccessor, K_HeritageClause, K_Identifier, K_IfStatement, K_ImportClause, K_ImportDeclaration, K_ImportAttributes, K_ImportEqualsDeclaration, K_ImportKeyword, K_ImportSpecifier, K_InterfaceDeclaration, K_LabeledStatement, K_MetaProperty,
  K_MethodDeclaration, K_MethodSignature, K_MinusToken, K_ModuleBlock, K_ModuleDeclaration, K_NamedExports, K_NamedImports, K_NamespaceExport, K_NamespaceImport, K_NewExpression, K_NoSubstitutionTemplateLiteral, K_NullKeyword, K_NumericLiteral,
  K_ObjectBindingPattern, K_ObjectLiteralExpression, K_OmittedExpression, K_Parameter, K_ParenthesizedType, K_PlusToken, K_PrefixUnaryExpression, K_PrivateIdentifier, K_PropertyAccessExpression, K_PropertyAssignment,
  K_PropertyDeclaration, K_PropertySignature, K_QualifiedName, K_QuestionQuestionToken, K_RegularExpressionLiteral, K_SatisfiesExpression, K_SetAccessor, K_ShorthandPropertyAssignment, K_SourceFile, K_SpreadAssignment,
  K_StringLiteral, K_SuperKeyword, K_SwitchStatement, K_TemplateExpression, K_ThisType, K_TypeAliasDeclaration, K_TypeParameter, K_UnionType, K_VariableDeclaration, K_VariableDeclarationList, K_VariableStatement,
  K_WhileStatement, K_WithStatement, MF_Export, NF_Ambient, NF_AwaitUsing, NF_BlockScoped, NF_Constant, NF_JsonFile, NF_Let, NF_Using, SF_Class, SF_EnumMember, SF_Function, SF_Variable, TF_Any, TF_BigInt, TF_Boolean,
  TF_Intersection, TF_Never, TF_NonPrimitive, TF_Number, TF_NumberLiteral, TF_Object, TF_String, TF_StringLiteral, TF_TypeParameter, TF_UniqueESSymbol, TF_Union, TF_Unknown,
} from "../flags.gen.ts";
import { brandPrimitive, primitiveAdmissions, primitiveMember } from "../brand.ts";
import { decoratorTargets, isLibraryMark } from "../decorators.ts";
import {
  WELL_KNOWN_SYMBOLS, aliasedClass, children, isAmbientModule, isClassLike, isComputedDataKey, isForInOrOf, isLocalTo, isStdKey, isStringDictKey, isStringLiteral, isWorkerClass, literalKey, skipParens, someNode, unalias, unionMembers, workerUrl,
} from "../nodes.ts";
import { isStaticSide } from "../this.ts";
import { ffiEscape, isStatic } from "./calls.ts";
import { extendsExpression, functionScope, isAssignmentPattern, isMethod, isWriteTarget, outermost, stripTypeOnly, type Subset } from "./context.ts";

const LITERAL = TF_StringLiteral | TF_NumberLiteral;

// ---- names reserved for std

const isReserved = (name: string): boolean => name.startsWith("__lib_") || name.startsWith("__rt_");
export const isPrivilegedStd = (s: Subset): boolean => (s.params.role === "std" || s.params.role === "lib") && isStdKey(s.params.moduleKey);
export function reservedName(s: Subset, n: Node): void {
  if (kind(n) === K_ExportDeclaration) {
    const from = exportModule(n), module = !exportClause(n) && from ? symbolAt(s.c, from) : 0 as Sym;
    const names = module ? exportsOf(s.c, module).map(symbolName).filter(isReserved).sort() : [];
    if (names.length > 0) s.report(from, "reservedStdIdentifier", names[0]!);
    return;
  }
  if (kind(n) !== K_Identifier && kind(n) !== K_StringLiteral || !isReserved(text(n)) || !parent(n)) return;
  switch (kind(parent(n))) {
    case K_FunctionDeclaration: case K_FunctionExpression: case K_ClassDeclaration: case K_ClassExpression: case K_InterfaceDeclaration: case K_TypeAliasDeclaration: case K_EnumDeclaration: case K_ModuleDeclaration:
    case K_VariableDeclaration: case K_Parameter: case K_BindingElement: case K_TypeParameter: case K_ImportClause: case K_ImportSpecifier: case K_NamespaceImport: case K_ImportEqualsDeclaration: case K_ExportSpecifier:
    case K_NamespaceExport: case K_PropertyDeclaration: case K_PropertySignature: case K_MethodDeclaration: case K_MethodSignature: case K_GetAccessor: case K_SetAccessor: case K_EnumMember:
      if (nodeName(parent(n)) === n) s.report(n, "reservedStdIdentifier", text(n));
  }
}

// ---- the rules by kind of node

export function syntaxRules(s: Subset, n: Node): void {
  const c = s.c;
  switch (kind(n)) {
    case K_AnyKeyword: return s.report(n, "any");
    case K_VariableDeclarationList: {
      const scope = nodeFlags(n) & NF_BlockScoped;
      if (scope === 0) s.report(n, "var");
      else if (scope === NF_AwaitUsing) awaits(s, n);
      return;
    }
    case K_WithStatement: return s.report(n, "with");
    case K_AwaitExpression: return awaits(s, n);
    case K_ForOfStatement:
      if (awaitModifier(n)) awaits(s, n);
      return;
    case K_Identifier:
      ffiEscape(s, n);
      return identifier(s, n);
    case K_BinaryExpression: return looseEquality(s, n);
    case K_ClassExpression: {
      const local = capturedLocal(s, n), base = extendsExpression(n);
      if (local !== "") s.report(n, "classExpression", `would capture local \`${local}\`; declare it outside and pass the value to its constructor`);
      if (base && !namesClass(s, base)) s.report(parent(base), "classExpression", "dynamic 'extends'");
      return;
    }
    case K_ClassDeclaration: {
      const local = capturedLocal(s, n);
      if (local !== "") s.report(n, "classExpression", `a class declared here would capture local \`${local}\`; declare the class outside and pass the value to its constructor`);
      return merging(s, n);
    }
    case K_Decorator: return decorator(s, n);
    case K_ThisType:
      if (!isThisTypeAllowed(n)) s.report(n, "thisType");
      return;
    case K_ComputedPropertyName: return computedName(s, n);
    case K_ModuleDeclaration:
      // `declare module "lith:…"` is TSS1038 (spec/module-keys.ts).
      if (!(isAmbientModule(n) && text(nodeName(n)).startsWith("lith:")) && !isTypeNamespace(n)) s.report(n, "namespace");
      return;
    case K_CallExpression:
      if (kind(expression(n)) === K_ImportKeyword) {
        const args = argumentsOf(n);
        if (args.length < 1 || args.length > 2 || !isStringLiteral(args[0]!)) s.report(n, "dynamicImport");
      }
      return regExpConstruction(s, n);
    case K_MetaProperty: return metaKeyword(n) === K_ImportKeyword ? importMeta(s, n) : undefined; // else new.target
    case K_StringLiteral: return jsonImport(s, n);
    case K_PropertyAccessExpression:
      libraryWrite(s, n, text(nodeName(n)));
      staticMember(s, n);
      return brandRead(s, n, typeAt(c, expression(n)), nodeName(n), true);
    case K_ElementAccessExpression:
      if (isStringLiteral(argumentExpression(n))) libraryWrite(s, n, text(argumentExpression(n)));
      staticMember(s, n);
      return brandRead(s, n, typeAt(c, expression(n)), argumentExpression(n), false);
    case K_BindingElement:
      if (kind(parent(n)) === K_ObjectBindingPattern && !bindingRest(n)) brandPattern(s, n, typeAt(c, parent(n)), bindingKey(n) || nodeName(n));
      return;
    case K_PropertyAssignment:
      if (propertyName(n) === "__proto__" && !isAssignmentPattern(parent(n))) s.report(nodeName(n), "protoKey");
      return brandPattern(s, n, s.patternSource(parent(n)), nodeName(n));
    case K_ShorthandPropertyAssignment: return brandPattern(s, n, s.patternSource(parent(n)), nodeName(n));
    case K_InterfaceDeclaration: case K_EnumDeclaration: return merging(s, n);
    case K_FunctionDeclaration:
      switch (kind(parent(n))) {
        case K_IfStatement: case K_LabeledStatement: case K_ForStatement: case K_ForInStatement: case K_ForOfStatement: case K_DoStatement: case K_WhileStatement: s.report(n, "strictFunction");
      }
      if (nodeName(n) && body(n)) merging(s, n);
      return;
    case K_ArrayLiteralExpression:
      if (!isAssignmentPattern(n)) for (const e of elements(n)) if (kind(e) === K_OmittedExpression) s.report(e, "arrayHole");
      return;
    case K_VariableStatement:
      if (hasModifier(n, MF_Export) && (nodeFlags(declarationList(n)) & NF_BlockScoped) === NF_Let) s.report(n, "exportLet");
      return;
    case K_ExportSpecifier: return exportSpecifier(s, n);
    case K_RegularExpressionLiteral: {
      const all = text(n), slash = all.lastIndexOf("/"), wrong = slash > 0 ? regExpSyntax(all.slice(1, slash), all.slice(slash + 1)) : "";
      if (wrong !== "") s.report(n, "regexSyntax", wrong);
      return;
    }
    case K_NewExpression:
      if (!s.inRuntime && isWorkerClass(c, n, s.params) && !workerUrl(n)) s.report(n, "workerURL");
      return regExpConstruction(s, n);
    case K_ExpressionWithTypeArguments: {
      const p = parent(n);
      if (kind(p) === K_HeritageClause && heritageToken(p) === K_ExtendsKeyword && isLibRegExp(s, expression(n))) s.report(n, "dynamicRegExp", "subclassing RegExp is not supported");
      return;
    }
    case K_SwitchStatement:
      for (const clause of clauses(caseBlock(n))) for (const st of statements(clause)) if (isUsing(st)) s.unsupported(st, "'using' declaration directly in a switch case (wrap the case body in a block)");
      return;
    case K_Constructor: return usingBeforeSuper(s, n);
  }
}

/** An assignment to `Date.now`, `Math["max"]`, … An object of the program that has the type of an interface of the library is its own. */
function libraryWrite(s: Subset, n: Node, key: string): void {
  if (s.inRuntime || !isWriteTarget(n)) return;
  let of = skipParens(expression(n));
  for (let i = 0; i < 8 && kind(of) === K_Identifier; i++) { // `const M = Math`
    const init = constInitializer(unalias(s.c, s.sym(of)));
    if (!init) break;
    of = skipParens(init);
  }
  if (!isStaticSide(s.c, of, true, (sym) => s.isLibSymbol(sym))) return;
  const sym = propertyOf(s.c, nonNullable(s.c, typeAt(s.c, expression(n))), key);
  if (isMethod(sym) && s.isLibSymbol(sym)) s.report(n, "libraryWrite");
}
/**
 * The specifier of an import or export that loads a module; one of types only loads nothing. A JSON file is imported as Node does it: with the
 * attribute that says so, and by its default.
 */
function jsonImport(s: Subset, n: Node): void {
  const p = parent(n), k = kind(p);
  if (k === K_ImportDeclaration ? importClause(p) !== 0 && isTypeOnlyImport(importClause(p)) : k === K_ExportDeclaration ? exportTypeOnly(p) : k !== K_CallExpression || kind(expression(p)) !== K_ImportKeyword) return;
  const sym = symbolAt(s.c, n), file = sym ? valueDeclaration(sym) : 0 as Node;
  if (!file || kind(file) !== K_SourceFile) return;
  const json = (nodeFlags(file) & NF_JsonFile) !== 0;
  const type = k === K_CallExpression ? optionsType(s.c, argumentsOf(p)[1]) : attributeType(s.c, p);
  if (type !== (json ? "json" : undefined)) return s.report(n, "jsonAttribute");
  if (!json || k === K_CallExpression) return;
  const clause = k === K_ExportDeclaration ? exportClause(p) : importClause(p) ? namedBindings(importClause(p)) : 0 as Node;
  if (!clause) return;
  if (kind(clause) === K_NamespaceImport || kind(clause) === K_NamespaceExport) return s.report(clause, "jsonMember");
  for (const e of elements(clause)) if (text(specifierKey(e)) !== "default") s.report(specifierKey(e), "jsonMember");
}
/** `type` of `with { type: "…" }`: undefined without attributes, "" for any other ones. */
function attributeType(c: Checker, declaration: Node): string | undefined {
  const clause = children(c, declaration).find((x) => kind(x) === K_ImportAttributes);
  const all = clause === undefined ? [] : children(c, clause);
  if (all.length === 0) return undefined;
  const [name, value] = children(c, all[0]!);
  return all.length === 1 && text(name!) === "type" && isStringLiteral(value!) ? text(value!) : "";
}
/** The same of the second argument of `import()`, which is `{ with: { type: "…" } }`. */
function optionsType(c: Checker, options: Node | undefined): string | undefined {
  if (options === undefined) return undefined;
  let value = options;
  for (const key of ["with", "type"]) {
    if (kind(value) !== K_ObjectLiteralExpression) return "";
    const [member, ...more] = properties(value);
    if (more.length > 0 || member === undefined || kind(member) !== K_PropertyAssignment || propertyName(member) !== key) return "";
    value = initializer(member);
  }
  return isStringLiteral(value) ? text(value) : "";
}

function awaits(s: Subset, n: Node): void {
  const scope = functionScope(n);
  if (!scope || kind(scope) === K_SourceFile && !s.params.allowTopLevelAwait) s.report(n, "async");
}
const isUsing = (st: Node): boolean => kind(st) === K_VariableStatement && (nodeFlags(declarationList(st)) & NF_Using) !== 0;

/** A `using` declaration before `super(…)` in a derived constructor. */
function usingBeforeSuper(s: Subset, ctor: Node): void {
  if (!body(ctor) || !extendsExpression(parent(ctor))) return;
  for (const st of statements(body(ctor))) {
    if (kind(st) === K_ExpressionStatement) {
      const x = skipParens(expression(st));
      if (kind(x) === K_CallExpression && kind(expression(x)) === K_SuperKeyword) return;
    }
    if (isUsing(st)) s.unsupported(st, "'using' declaration before 'super(...)'");
  }
}

// ---- identifiers

function identifier(s: Subset, id: Node): void {
  const p = parent(id), name = text(id), k = kind(p);
  switch (k) {
    case K_PropertyAccessExpression: case K_PropertyAssignment: case K_PropertyDeclaration: case K_PropertySignature: case K_MethodDeclaration: case K_MethodSignature:
      if (nodeName(p) === id) return;
      break;
    case K_QualifiedName: return;
  }
  // The binder checks simple assignments and the bindings of variables, functions and parameters.
  if ((name === "eval" || name === "arguments") && !(nodeFlags(id) & NF_Ambient)) {
    switch (k) {
      case K_ClassDeclaration: case K_ClassExpression: case K_ImportClause: case K_NamespaceImport: case K_ImportSpecifier: case K_ImportEqualsDeclaration:
        if (nodeName(p) === id && !isTypeOnlyImport(p)) s.report(id, "strictTarget");
        break;
      default: {
        const target = assignmentTarget(id);
        if (target && (target !== p || isForInOrOf(p))) s.report(id, "strictTarget");
      }
    }
  }
  switch (name) {
    case "arguments": {
      const sym = s.sym(id);
      if (!sym || declarations(sym).every((d) => isDeclarationFile(fileOf(d)))) s.report(id, "arguments");
      return;
    }
    case "eval": case "Function": {
      if (k !== K_CallExpression && k !== K_NewExpression) return;
      const sym = s.sym(id);
      if (!sym || s.isLibSymbol(sym) || declarations(sym).length === 0) s.report(id, "eval");
      return;
    }
    case "globalThis": return s.report(id, "globalThis");
    case "Symbol": {
      if (k === K_PropertyAccessExpression && expression(p) === id && WELL_KNOWN_SYMBOLS.has(text(nodeName(p))) && isMemberKey(p)) return;
      const sym = s.sym(id);
      if (!sym || s.isLibSymbol(sym)) s.report(id, "symbol");
    }
  }
}
/** `Symbol.x` as the name of a member (`[Symbol.x]() {}`) or its key (`o[Symbol.x]`). */
function isMemberKey(n: Node): boolean {
  const top = outermost(n), p = parent(top);
  return kind(p) === K_ComputedPropertyName || kind(p) === K_ElementAccessExpression && argumentExpression(p) === top;
}
const isWellKnownSymbol = (e: Node): boolean =>
  kind(e) === K_PropertyAccessExpression && kind(expression(e)) === K_Identifier && text(expression(e)) === "Symbol" && WELL_KNOWN_SYMBOLS.has(text(nodeName(e)));

// ---- `==`

function looseEquality(s: Subset, n: Node): void {
  const op = operator(n);
  if (op !== K_EqualsEqualsToken && op !== K_ExclamationEqualsToken) return;
  if (kind(skipParens(left(n))) === K_NullKeyword || kind(skipParens(right(n))) === K_NullKeyword) return;
  const l = equalityKind(s, typeAt(s.c, left(n)));
  if (l === 0 || l !== equalityKind(s, typeAt(s.c, right(n)))) s.report(operatorToken(n), "looseEq");
}
/** The one kind of values of `t` at run time, as a type flag; 0 when there may be several: `{ length: number }` admits a string. */
function equalityKind(s: Subset, t: Type): number {
  const c = s.c, f = typeFlags(t);
  if (f & (TF_Any | TF_Unknown | TF_Never)) return 0;
  if (f & TF_Union) {
    const [first, ...rest] = typeMembers(t).map((m) => equalityKind(s, m));
    return first !== undefined && rest.every((k) => k === first) ? first : 0;
  }
  if (f & TF_TypeParameter) { const base = baseConstraint(c, t); return base ? equalityKind(s, base) : 0; }
  if (isAssignable(c, t, numberType(c))) return TF_Number;
  if (isAssignable(c, t, stringType(c))) return TF_String;
  if (isAssignable(c, t, booleanType(c))) return TF_Boolean;
  if (isAssignable(c, t, bigintType(c))) return TF_BigInt;
  return f & (TF_NonPrimitive | TF_Object | TF_Intersection) && primitiveAdmissions(c, t) === 0 ? TF_Object : 0;
}

// ---- declarations

function merging(s: Subset, n: Node): void {
  const sym = nodeName(n) ? s.sym(nodeName(n)) : 0 as Sym;
  if (!sym || s.merged.has(sym)) return;
  s.merged.add(sym);
  // A type beside a value of the same name is fine; the overloads of a function are one declaration.
  let values = 0, types = 0, functions = 0;
  for (const d of declarations(sym)) {
    switch (kind(d)) {
      case K_FunctionDeclaration: functions = 1; break;
      case K_ClassDeclaration: case K_EnumDeclaration: case K_ModuleDeclaration: values++; types++; break;
      case K_InterfaceDeclaration: case K_TypeAliasDeclaration: types++; break;
      default: values++;
    }
  }
  if (values + functions > 1 || types > 1) s.report(n, "declarationMerging", symbolName(sym));
}

/** The first identifier in the class that refers to a local or a parameter of an enclosing function; "" without one. */
function capturedLocal(s: Subset, cls: Node): string {
  let found = "";
  const captures = (n: Node): boolean => {
    if (n === cls || kind(n) !== K_Identifier || isPartOfTypeNode(n)) return false;
    const sym = s.sym(n), d = sym && symbolFlags(sym) & (SF_Variable | SF_Function) ? valueDeclaration(sym) : 0 as Node;
    if (!d) return false;
    const file = fileOf(d), inside = file === s.file && pos(d) >= pos(cls) && end(d) <= end(cls);
    const alias = aliasedClass(d);
    // Its own name, and a const class alias of the module, which is a class declaration.
    if (alias && (alias === cls || kind(functionScope(d)) === K_SourceFile)) return false;
    if (inside || isDeclarationFile(file) || !isLocalTo(d, n, cls)) return false;
    found = text(n);
    return true;
  };
  someNode(s.c, cls, captures, () => true);
  return found;
}

/** An `extends` operand that names a class, directly or through const aliases. */
function namesClass(s: Subset, e: Node): boolean {
  let n = skipParens(e);
  for (let i = 0; i < 8 && n; i++) {
    if (kind(n) === K_ClassExpression) return true;
    if (kind(n) !== K_Identifier && kind(n) !== K_PropertyAccessExpression) return false;
    const sym = unalias(s.c, s.sym(n));
    if (!sym) return false;
    if (symbolFlags(sym) & SF_Class) return true;
    const init = constInitializer(sym);
    if (!init) return false;
    n = skipParens(init);
  }
  return false;
}
function constInitializer(sym: Sym): Node {
  const d = sym ? valueDeclaration(sym) : 0 as Node;
  return d && kind(d) === K_VariableDeclaration && kind(parent(d)) === K_VariableDeclarationList && nodeFlags(parent(d)) & NF_Constant ? initializer(d) : 0 as Node;
}

/** The polymorphic `this` type as the whole type (or a member of a union) of a field, a parameter, a result, a local or an `as` target in a class or interface. */
function isThisTypeAllowed(of: Node): boolean {
  let n = of;
  while (kind(parent(n)) === K_UnionType || kind(parent(n)) === K_ParenthesizedType) n = parent(n);
  const p = parent(n);
  if (typeNode(p) !== n) return false;
  switch (kind(p)) {
    case K_PropertyDeclaration: case K_MethodDeclaration: case K_GetAccessor: return isClassLike(parent(p));
    case K_PropertySignature: case K_MethodSignature: return kind(parent(p)) === K_InterfaceDeclaration;
    case K_Parameter: {
      const f = parent(p);
      switch (kind(f)) {
        case K_MethodDeclaration: case K_SetAccessor: return isClassLike(parent(f));
        case K_MethodSignature: return kind(parent(f)) === K_InterfaceDeclaration;
        case K_ArrowFunction: case K_FunctionExpression: return true;
        default: return false;
      }
    }
    case K_VariableDeclaration: case K_AsExpression: case K_SatisfiesExpression: return true;
    default: return false;
  }
}

/** `namespace N { interface …; type … }`, with or without `declare`: only types, nothing to evaluate. */
function isTypeNamespace(d: Node): boolean {
  if (kind(nodeName(d)) !== K_Identifier) return false;
  return body(d) !== 0 && kind(body(d)) === K_ModuleBlock && statements(body(d)).every((st) => {
    const k = kind(st);
    return k === K_InterfaceDeclaration || k === K_TypeAliasDeclaration || k === K_ModuleDeclaration && isTypeNamespace(st);
  });
}

/** `let x; export { x }` is a mutable export too. */
function exportSpecifier(s: Subset, n: Node): void {
  const d = parent(parent(n)); // through the list of named exports
  if (kind(d) !== K_ExportDeclaration || exportModule(d) || exportTypeOnly(d) || exportSpecifierTypeOnly(n)) return;
  const local = exportLocalTarget(s.c, n), of = local ? valueDeclaration(local) : 0 as Node;
  if (of && fileOf(of) === s.file && (combinedNodeFlags(of) & NF_BlockScoped) === NF_Let) s.report(n, "exportLet", `'${symbolName(local)}' is declared with 'let'`);
}

// ---- decorators

function decorator(s: Subset, d: Node): void {
  const m = parent(d), member = kind(m) === K_PropertyDeclaration || kind(m) === K_MethodDeclaration || kind(m) === K_GetAccessor || kind(m) === K_SetAccessor;
  const why = (text: string): void => { if (text !== "") s.report(d, "decorator", text); };
  if (decoratorTargets(s.c, d, s.params).some((key) => s.params.macroDecorators.has(key))) {
    if (!member) return why("a macro decorator goes on a class field, accessor or method");
    if (kind(parent(m)) !== K_ClassDeclaration) return why("a macro decorator goes on a member of a class declaration");
    switch (kind(nodeName(m))) { case K_Identifier: case K_StringLiteral: case K_NumericLiteral: return; }
    return why("a macro decorator goes on a member with a plain name");
  }
  const hides = isLibraryMark(s.c, d, "nonEnumerable");
  if (hides || isLibraryMark(s.c, d, "internal")) {
    if (kind(m) !== K_ClassDeclaration && (hides ? kind(m) !== K_PropertyDeclaration && kind(m) !== K_GetAccessor : !member) || !isStdKey(s.keyOf(d))) s.report(d, "decorator");
    return;
  }
  const e = expression(d), name = kind(e) === K_Identifier ? e : kind(e) === K_PropertyAccessExpression ? nodeName(e) : 0 as Node;
  const sym = name ? unalias(s.c, s.sym(name)) : 0 as Sym, of = sym ? declarations(sym)[0] : undefined;
  if (of === undefined || symbolName(sym) !== "reflect" || s.keyOf(of) !== "lith:reflect") return s.report(d, "decorator");
  if (!member) return why("@reflect goes on a class field, accessor or method");
  if (!isClassLike(parent(m))) return why("@reflect goes on a class member");
  switch (kind(nodeName(m))) {
    case K_PrivateIdentifier: return why("@reflect on a private member (#name is not a property)");
    case K_Identifier: case K_StringLiteral: case K_NumericLiteral: return;
    // The key of a literal type names the member as its spelling without brackets does; computedName checks the effects.
    case K_ComputedPropertyName: if (typeFlags(typeAt(s.c, expression(nodeName(m)))) & LITERAL) return;
  }
  why("@reflect on a member with a computed name");
}

// ---- keys that are resolved at compile time

function computedName(s: Subset, n: Node): void {
  const c = s.c, e = skipParens(expression(n)), type = typeAt(c, expression(n)), member = parent(n), holder = parent(member);
  let context = 0 as Type;
  if (kind(holder) === K_ObjectBindingPattern) context = typeAt(c, holder);
  else if (kind(holder) === K_ObjectLiteralExpression) {
    context = s.patternSource(holder);
    if (!context && isComputedDataKey(c, holder, member)) return;
    context ||= contextualType(c, holder);
  }
  // `[K]` of a property signature with a `unique symbol` is the key of a brand member: it never exists at run time.
  if (isWellKnownSymbol(e) || typeFlags(type) & TF_UniqueESSymbol && kind(member) === K_PropertySignature) return;
  const literal = (typeFlags(type) & LITERAL) !== 0;
  const dictionary = unionMembers(context).some((m) => s.dictionaryValue(m) !== 0);
  if (dictionary && (!literal || isEffectFree(s, e) || kind(member) !== K_MethodDeclaration && isStringDictKey(c, holder, n))) return;
  if (!literal) s.report(n, "computedName");
  else if (!isEffectFree(s, e)) s.report(n, "computedNameEffect");
}

/** The object literal that a name, or a member of such a literal, is bound to for good (`const K = { … }`, also `as const`). */
function constLiteral(s: Subset, e: Node): Node {
  const n = stripTypeOnly(e);
  let init = 0 as Node;
  if (kind(n) === K_Identifier) {
    const sym = unalias(s.c, s.sym(n));
    if (sym) init = constInitializer(sym);
  } else if (kind(n) === K_PropertyAccessExpression) {
    const literal = constLiteral(s, expression(n));
    if (literal && !hasSpread(literal)) for (const p of properties(literal)) if (kind(p) === K_PropertyAssignment && propertyName(p) === text(nodeName(n))) init = initializer(p);
  }
  const v = init ? stripTypeOnly(init) : init;
  return v && kind(v) === K_ObjectLiteralExpression ? v : 0 as Node;
}
const hasSpread = (literal: Node): boolean => properties(literal).some((p) => kind(p) === K_SpreadAssignment);
/** The name of a member of an object literal that is written as an identifier or a string. */
function propertyName(p: Node): string | undefined {
  const n = nodeName(p);
  return n && (kind(n) === K_Identifier || kind(n) === K_StringLiteral) ? text(n) : undefined;
}

/** Reading `e` runs no code of the user: a literal, a name, an enum member, a static field, a data member of a const object literal, and `+`, templates and signs of those. */
function isEffectFree(s: Subset, e: Node): boolean {
  const n = stripTypeOnly(e);
  switch (kind(n)) {
    case K_Identifier: case K_StringLiteral: case K_NumericLiteral: case K_NoSubstitutionTemplateLiteral: return true;
    case K_PropertyAccessExpression: {
      const sym = s.sym(nodeName(n));
      if (!sym) return false;
      const all = declarations(sym);
      if (symbolFlags(sym) & SF_EnumMember || all.length > 0 && all.every((d) => kind(d) === K_PropertyDeclaration && hasStaticModifier(d))) return true;
      const literal = constLiteral(s, expression(n));
      return literal !== 0 && !hasSpread(literal)
        && properties(literal).some((p) => (kind(p) === K_PropertyAssignment || kind(p) === K_ShorthandPropertyAssignment) && propertyName(p) === text(nodeName(n)));
    }
    case K_PrefixUnaryExpression: return (prefixOperator(n) === K_MinusToken || prefixOperator(n) === K_PlusToken) && kind(skipParens(prefixOperand(n))) === K_NumericLiteral;
    case K_TemplateExpression: return templateSpans(n).every((p) => isEffectFree(s, expression(p)));
    case K_BinaryExpression: return operator(n) === K_PlusToken && isEffectFree(s, left(n)) && isEffectFree(s, right(n));
    default: return false;
  }
}

/** The expressions whose value `e` can have. */
function tails(e: Node): Node[] {
  const n = stripTypeOnly(e);
  if (kind(n) === K_ConditionalExpression) return [...tails(whenTrue(n)), ...tails(whenFalse(n))];
  if (kind(n) === K_BinaryExpression) {
    switch (operator(n)) {
      case K_CommaToken: case K_EqualsToken: return tails(right(n));
      case K_BarBarToken: case K_AmpersandAmpersandToken: case K_QuestionQuestionToken: return [...tails(left(n)), ...tails(right(n))];
    }
  }
  return [n];
}
/** `(g(), Math).PI`, `C[key()]`: the receiver or the key would be dropped without being evaluated. */
function staticMember(s: Subset, n: Node): void {
  const receiver = stripTypeOnly(expression(n)), all = tails(receiver);
  if (all.length !== 1 || all[0] !== receiver) {
    if (all.some((t) => isStatic(s, t))) s.report(expression(n), "staticMemberEffect");
  } else if (kind(n) === K_ElementAccessExpression && isStatic(s, receiver) && !isEffectFree(s, argumentExpression(n))) s.report(argumentExpression(n), "staticMemberEffect");
}

/** Reading a brand member, which does not exist at run time (TSS1080). */
function brandRead(s: Subset, n: Node, receiver: Type, key: Node, named: boolean): void {
  const c = s.c;
  for (const m of unionMembers(receiver)) {
    const primitive = brandPrimitive(c, m);
    if (!primitive) continue;
    const missing = (name: string): boolean => !primitiveMember(c, primitive, name);
    if (named ? missing(text(key)) : !isWellKnownSymbol(skipParens(key)) && unionMembers(typeAt(c, skipParens(key))).some((k) => {
      const name = literalKey(k);
      return name !== undefined && missing(name) || (typeFlags(k) & TF_UniqueESSymbol) !== 0;
    })) return s.report(n, "brandRead");
  }
}
function brandPattern(s: Subset, n: Node, receiver: Type, key: Node): void {
  if (!receiver || !key) return;
  if (kind(key) === K_ComputedPropertyName) brandRead(s, n, receiver, expression(key), false);
  else brandRead(s, n, receiver, key, true);
}

/** import.meta is only the base of a static Worker URL. */
function importMeta(s: Subset, n: Node): void {
  for (let p = parent(n); p && kind(p) !== K_SourceFile; p = parent(p)) {
    if (kind(p) !== K_NewExpression || !workerUrl(p) || !isWorkerClass(s.c, p, s.params)) continue;
    if (expression(argumentsOf(argumentsOf(p)[0]!)[1]!) === n) return;
  }
  s.report(n, "importMeta");
}

// ---- regular expressions: constant patterns are checked here, others when std compiles them

function isLibRegExp(s: Subset, e: Node): boolean {
  const n = skipParens(e);
  if (kind(n) !== K_Identifier || text(n) !== "RegExp") return false;
  const sym = s.sym(n), d = sym ? declarations(sym)[0] : undefined;
  return d !== undefined && s.isLibDecl(d);
}
function regExpConstruction(s: Subset, n: Node): void {
  const args = argumentsOf(n);
  if (!isLibRegExp(s, expression(n)) || args.length > 2 || !args.every(isStringLiteral)) return;
  const wrong = regExpSyntax(args[0] === undefined ? "" : text(args[0]), args[1] === undefined ? "" : text(args[1]));
  if (wrong !== "") s.report(n, "regexSyntax", wrong);
}

const LINE_TERMINATORS: ReadonlyMap<string, string> = new Map([["\n", "\\n"], ["\r", "\\r"], ["\u2028", "\\u2028"], ["\u2029", "\\u2029"]]);
/** What is wrong with a constant pattern, by the scanner that checks the literals; "" when it is valid. */
function regExpSyntax(pattern: string, flags: string): string {
  if (/[^\p{L}\p{Nd}]/u.test(flags)) return `invalid regular expression flags '${flags}'`;
  let literal = "", escaped = false, inClass = false, escapedTerminator = false;
  for (const ch of pattern) {
    const after: boolean = escaped;
    escaped = !after && ch === "\\";
    if (!after && ch === "[") inClass = true;
    else if (!after && ch === "]") inClass = false;
    else if (!after && ch === "/" && !inClass) literal += "\\";
    // A line terminator ends a literal: the escape of the same code point stands for it. After a backslash only the rest of it, so the
    // identity escape reads as `\u2028`, which matches the same character.
    const escape = LINE_TERMINATORS.get(ch);
    if (escape !== undefined && after) escapedTerminator = true;
    literal += escape === undefined ? ch : after ? escape.slice(1) : escape;
  }
  // `//` would scan as a comment.
  const wrong = q.regexpError(`/${literal === "" ? "(?:)" : literal}/${flags}`);
  // Only a syntax character or `/` can be escaped as itself in Unicode mode.
  return wrong === "" && escapedTerminator && /[uv]/.test(flags) ? "a line terminator cannot be escaped in a Unicode-mode regular expression" : wrong;
}
