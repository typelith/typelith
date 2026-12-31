// How the checker's side knows a macro: by the attribute of the import, and by the form of the functions that stand for one (fe/passes/t2/t2-forward.ts).
import * as q from "lith:native:checker";
import { argumentsOf, body, declarations, expression, fileName, fileOf, functionFlags, hasStaticModifier, immediateAliased, importModule, initializer, kind, members, nodeName, parameters, parent, resolvedSignature, restToken, statements, symbolAt, symbolFlags, symbolName, text, thenStatement, typeArguments, typeParameters, typeSymbol, type Checker, type Node, type Sym, type Type } from "./checker.gen.ts";
import { K_AsExpression, K_Block, K_CallExpression, K_ClassDeclaration, K_Constructor, K_ExportSpecifier, K_FunctionDeclaration, K_Identifier, K_IfStatement, K_ImportSpecifier, K_MethodDeclaration, K_PropertyAccessExpression, K_ReturnStatement, K_SpreadElement, K_ThisKeyword, SF_Alias, UF_Async, UF_Generator } from "./flags.gen.ts";
import { attributeType, fileKey, unalias, type ModuleParams } from "./nodes.ts";

/**
 * Whether a decorator is a macro: one of a macro file, or a function that is another name of one, which begins with
 * `if (atCaller) return` (lith:macro).
 */
export function isMacroDecorator(c: Checker, d: Node, params: ModuleParams): boolean {
  let x = expression(d);
  if (kind(x) === K_CallExpression) x = expression(x);
  if (kind(x) === K_PropertyAccessExpression) x = nodeName(x);
  if (kind(x) !== K_Identifier) return false;
  const of = behind(c, symbolAt(c, x));
  return of === "macro" || of !== undefined && declarations(of).some((d) => kind(d) === K_FunctionDeclaration && body(d) !== 0 && isAtCaller(c, statements(body(d))[0], params));
}

/** What a name stands for behind its imports and exports; "macro" when one of them has the attribute. */
function behind(c: Checker, sym: Sym): Sym | "macro" | undefined {
  for (let i = 0; sym && i < 64; i++) {
    const first = declarations(sym)[0];
    if (first === undefined) return undefined;
    if (!(symbolFlags(sym) & SF_Alias)) return sym;
    const from = kind(first) === K_ImportSpecifier ? parent(parent(parent(first))) : kind(first) === K_ExportSpecifier ? parent(parent(first)) : 0 as Node;
    if (from && importModule(from) && attributeType(c, from) === "macro") return "macro";
    sym = immediateAliased(c, sym);
  }
  return undefined;
}
/** What a caller's expansion depends on in the body of a function: the call of a macro that it stands for. */
export function forwardingStatement(c: Checker, fn: Node, params: ModuleParams): Node {
  const [first, more] = kind(body(fn)) === K_Block ? statements(body(fn)) : [];
  return isAtCaller(c, first, params) || more === undefined && first !== undefined && kind(first) === K_ReturnStatement && callsMacro(c, expression(first)) ? first! : 0 as Node;
}
/**
 * Whether a function is another name of the macro that its forwarding statement calls: the call has every parameter, as it came and in
 * order, and the type parameters in order. Then the macro can be given the call of the function as it is written. A method hands on `this` before
 * them, and is only a macro: with an implementation it could be overridden or replaced, which the compiler does not see at the call.
 */
export function isMacroName(c: Checker, fn: Node, params: ModuleParams): boolean {
  const statement = forwardingStatement(c, fn, params);
  if (statement === 0 || (functionFlags(fn) & (UF_Async | UF_Generator)) !== 0) return false;
  let returned = kind(statement) === K_IfStatement ? thenStatement(statement) : statement;
  if (kind(returned) === K_Block && statements(returned).length === 1) returned = statements(returned)[0]!;
  if (kind(returned) !== K_ReturnStatement || !callsMacro(c, expression(returned))) return false;
  let call = expression(returned);
  while (kind(call) === K_AsExpression) call = expression(call);
  let args = argumentsOf(call);
  if (kind(fn) === K_MethodDeclaration) {
    if (hasStaticModifier(fn) || kind(statement) === K_IfStatement || args.length === 0 || kind(args[0]!) !== K_ThisKeyword) return false;
    args = args.slice(1);
  }
  const own = parameters(fn), generic = typeParameters(fn);
  const names = (x: Node, declared: Node): boolean => kind(x) === K_Identifier && kind(declared) === K_Identifier && text(x) === text(declared);
  q.instantiation(c, call, resolvedSignature(c, call));
  // The written ones, or those that are inferred
  const typeArgs = Array.from({ length: typeArguments(call).length || q.outAt(c, 1) }, (_, i) => q.outAt(c, i + 2) as Type);
  return args.length === own.length && own.every((p, i) => initializer(p) === 0 && (restToken(p) === 0 ? names(args[i]!, nodeName(p))
      : kind(args[i]!) === K_SpreadElement && names(expression(args[i]!), nodeName(p))))
    && typeArgs.every((t, i) => generic[i] !== undefined && declarations(typeSymbol(t))[0] === generic[i]);
}
function isAtCaller(c: Checker, statement: Node | undefined, params: ModuleParams): boolean {
  if (statement === undefined || kind(statement) !== K_IfStatement || kind(expression(statement)) !== K_Identifier) return false;
  const sym = unalias(c, symbolAt(c, expression(statement))), of = sym ? declarations(sym)[0] : undefined;
  return of !== undefined && symbolName(sym) === "atCaller" && fileKey(params, fileName(fileOf(of))) === "lith:macro";
}

/** Whether `x` is a call of a macro of a macro file; `as` around it changes nothing. */
export function callsMacro(c: Checker, x: Node): boolean {
  while (x !== 0 && kind(x) === K_AsExpression) x = expression(x);
  return x !== 0 && kind(x) === K_CallExpression && kind(expression(x)) === K_Identifier && behind(c, symbolAt(c, expression(x))) === "macro";
}
/** Whether a function or class works only where the compiler sees its call: all it does, or the default value of a parameter of its constructor, is a macro. */
export function isOnlyMacro(c: Checker, sym: Sym, params: ModuleParams): boolean {
  return declarations(sym).some((d) => {
    if ((kind(d) === K_FunctionDeclaration || kind(d) === K_MethodDeclaration) && body(d) !== 0) return kind(forwardingStatement(c, d, params) || d) === K_ReturnStatement && isMacroName(c, d, params);
    return kind(d) === K_ClassDeclaration && members(d).some((m) => kind(m) === K_Constructor && parameters(m).some((p) => callsMacro(c, initializer(p))));
  });
}
