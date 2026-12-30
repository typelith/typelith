// Identifiers. A read of a binding has the checker's flow type. The back end checks every narrowed read, so a wrong flow fact throws a TypeError
// and never misreads.
import {
  declarations, exportSymbol, expression, fileOf, isDeclarationFile, isUndefinedSymbol, isWriteOnly, kind, nodeName, operator, parent, prefixOperator, readSymbol, shorthandValue, symbolAt, symbolFlags, symbolName, text, typeAt, typeFlags, typeOfSymbol, valueDeclaration,
  type Node, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_AmpersandAmpersandEqualsToken, K_AmpersandAmpersandToken, K_BarBarEqualsToken, K_BarBarToken, K_BinaryExpression, K_BindingElement, K_CallExpression, K_CommaToken, K_ElementAccessExpression, K_EqualsEqualsEqualsToken,
  K_EqualsEqualsToken, K_EqualsToken, K_ExclamationEqualsEqualsToken, K_ExclamationEqualsToken, K_ExclamationToken, K_ForInStatement, K_Identifier, K_NewExpression, K_Parameter, K_ParenthesizedExpression,
  K_PostfixUnaryExpression, K_PrefixUnaryExpression, K_PropertyAccessExpression, K_QuestionQuestionEqualsToken, K_QuestionQuestionToken, K_VariableDeclaration, SF_Alias, TF_Never,
} from "../flags.gen.ts";
import { HK_LIT_STR, HK_LIT_UNDEF, TK_IDENT } from "../../../hir/schema.ts";
import { BIND_IMPORT, BIND_LET } from "../../../hir/shared/bind-kinds.ts";
import { IMP_TYPE } from "../../../hir/tree/segment.ts";
import { TY_STRING, TY_UNDEFINED, TY_UNKNOWN } from "../../../hir/types/type-tags.ts";
import { isStdInternalKey } from "../nodes.ts";
import { holdsLiteral, isAllUnits } from "./stored.ts";
import { kindText } from "./unit.ts";
import type { Writer } from "./writer.ts";

/** The value of the read `n` goes on as it is: it is no receiver, callee or operand of arithmetic, which null and undefined do not fit. */
function passesValue(n: Node): boolean {
  if (kind(n) !== K_Identifier && kind(n) !== K_PropertyAccessExpression && kind(n) !== K_ElementAccessExpression) return false;
  let top = n;
  while (kind(parent(top)) === K_ParenthesizedExpression) top = parent(top);
  const p = parent(top);
  switch (kind(p)) {
    case K_PropertyAccessExpression: case K_ElementAccessExpression: case K_CallExpression: case K_NewExpression: return expression(p) !== top;
    case K_PrefixUnaryExpression: return prefixOperator(p) === K_ExclamationToken;
    case K_PostfixUnaryExpression: return false;
    case K_BinaryExpression: return VALUE_OPERATORS.has(operator(p));
    default: return true;
  }
}
const VALUE_OPERATORS: ReadonlySet<number> = new Set([
  K_EqualsToken, K_CommaToken, K_EqualsEqualsToken, K_ExclamationEqualsToken, K_EqualsEqualsEqualsToken, K_ExclamationEqualsEqualsToken, K_AmpersandAmpersandToken, K_BarBarToken, K_QuestionQuestionToken,
  K_AmpersandAmpersandEqualsToken, K_BarBarEqualsToken, K_QuestionQuestionEqualsToken,
]);

/** A read, or an assignment that passes one on, narrowed to single values is written without them: the back end would check for them. */
export function widen(w: Writer, n: Node): void {
  const t = typeAt(w.u.c, n);
  if (!t || w.override.has(n)) return;
  // The checker reads a place of type `T & {}` as the constraint of T without null and undefined, which is no more proved than the `{}`.
  const sym = passesValue(n) ? readSymbol(w.u.c, n) : 0 as Sym, param = sym ? w.types.unproven(typeOfSymbol(w.u.c, sym)) : 0 as Type;
  if (param) {
    w.override.set(n, w.u.within(n, () => w.types.of(param)));
    return;
  }
  if (!isAllUnits(t)) return;
  const stored = w.stored.typeOf(n);
  if (stored !== t) w.override.set(n, w.types.of(w.stored.sameKind(t, stored)));
}

/** So is a literal that holds such a read: its type is made of the types of its parts. */
export function widenLiteral(w: Writer, n: Node): void {
  widen(w, n);
  if (w.override.has(n) || !holdsLiteral(n)) return;
  const stored = w.stored.typeOf(n);
  if (stored !== typeAt(w.u.c, n)) w.override.set(n, w.u.within(n, () => w.types.of(stored)));
}

export function identifier(w: Writer, n: Node): number {
  const sym = symbolAt(w.u.c, n);
  return sym && isUndefinedSymbol(w.u.c, sym) ? w.u.seg.node(HK_LIT_UNDEF, 0, w.u.types.prim(TY_UNDEFINED), 0, 0, w.u.pos(n)) : reference(w, n, sym);
}
/** The value of `{ x }` */
export function shorthand(w: Writer, prop: Node): number {
  w.u.within(nodeName(prop), () => widen(w, nodeName(prop)));
  return reference(w, nodeName(prop), shorthandValue(w.u.c, prop));
}

/** A read or write of the binding of `of` */
export function reference(w: Writer, n: Node, of: Sym): number {
  const { u } = w, c = u.c, uri = w.assets.get(of);
  if (uri !== undefined) return u.seg.node(HK_LIT_STR, 0, u.types.prim(TY_STRING), w.str(uri), 0, u.pos(n));
  if (!of) {
    u.report(n, "TSS8001", `unresolved identifier ${JSON.stringify(text(n))}`);
    return w.bad(n);
  }
  const sym = exportSymbol(c, of) || of, known = w.binds.get(sym);
  let type: number;
  if (isWriteOnly(n)) type = w.variableType(sym);
  else if (known !== undefined && isLoopKey(sym) && u.types.tag(u.seg.bindType(known)) === TY_STRING) type = u.types.prim(TY_STRING);
  else type = w.withReceiverOf(sym, known !== undefined ? flowType(w, n, sym) : w.typeAt(n));
  const ident = (bind: number): number => u.seg.node(TK_IDENT, 0, type, bind, w.str(text(n)), u.pos(n));
  if (known !== undefined) return ident(known);
  if (symbolFlags(sym) & SF_Alias) return w.unsupported(n, "a reference to an import that is not a value");
  const d = declarations(sym)[0];
  if (d === undefined) {
    u.report(n, "TSS8001", `identifier ${JSON.stringify(text(n))} has no declaration`);
    return w.bad(n);
  }
  if (fileOf(d) === u.file) return early(w, n, sym, d, ident);
  if (!isDeclarationFile(fileOf(d))) return w.unsupported(n, "a script-global declared in another source file");
  // A global of the library is an import from the module that declares it.
  const [as, importType] = w.importedAs(sym), key = u.keyOf(d);
  if (as === IMP_TYPE) return w.unsupported(n, "a type-only global used as a value");
  if (u.isUser && isStdInternalKey(key)) {
    u.report(n, "TSS1032", `${JSON.stringify(text(n))} is a std-internal primitive (${key}); it is only available inside std`);
    return w.bad(n);
  }
  return ident(w.bind(sym, symbolName(sym), importType, BIND_IMPORT, w.importRef(key, symbolName(sym), as, importType)));
}
/** A local that something, a closure for one, refers to before its declaration was written: it is bound here, and the declaration takes this binding. */
function early(w: Writer, n: Node, sym: Sym, first: Node, ident: (bind: number) => number): number {
  if (w.u.found.length > 0) return w.bad(n); // it follows from a declaration that was rejected
  let d = first;
  while (kind(d) === K_BindingElement) d = parent(parent(d));
  if (kind(d) === K_Parameter) return ident(w.bind(sym, symbolName(sym), w.typeOfSymbol(sym), BIND_LET, 0)); // the argument is no value of the program until the turn of the parameter
  if (kind(d) !== K_VariableDeclaration) return w.unsupported(n, `a reference to local ${JSON.stringify(text(n))} (${kindText(d)}) before its declaration`);
  const type = w.variableType(sym);
  return ident(w.bind(sym, symbolName(sym), type, w.variableKinds(d)[1], 0));
}
/** The variable that the head of a for-in declares */
export function isLoopKey(sym: Sym): boolean {
  const d = valueDeclaration(sym);
  return d !== 0 && kind(d) === K_VariableDeclaration && kind(parent(parent(d))) === K_ForInStatement;
}

function flowType(w: Writer, n: Node, sym: Sym): number {
  const c = w.u.c, flow = typeAt(c, n), declared = typeOfSymbol(c, sym);
  if (w.override.has(n) || !flow || !declared) return w.typeAt(n);
  // The checker thinks that this path is never taken, but an unchecked index or a call between can take it: the value is unknown there.
  if (typeFlags(flow) & TF_Never && !(typeFlags(declared) & TF_Never)) return w.u.types.prim(TY_UNKNOWN);
  return w.typeAt(n);
}
