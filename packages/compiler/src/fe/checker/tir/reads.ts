// Identifiers. A read of a binding has the checker's flow type, except where the narrowing is a collapse of structure and no nominal fact:
// where control flow merges, subtype reduction picks one of several types with the same members, as `A | B | Shape` becomes the class A, while
// the value may be a B. There the declared type is written, which is assignable both ways. A narrowing to a class is kept only when the flow
// graph proves it: a positive `instanceof` or an assignment of an instance dominates the read. The back end checks every narrowed read, so a
// wrong flow fact throws a TypeError and never misreads.
import {
  declarations, declaredType, exportSymbol, fileOf, flowAntecedent, flowFlags, flowNode, flowOf, initializer, isAssignable, isDeclarationFile, isUndefinedSymbol, isWriteOnly, kind, left, nodeName, nonNullable,
  operator, parent, prefixOperand, prefixOperator, right, shorthandValue, symbolAt, symbolFlags, symbolName, symbolOfDeclaration, text, typeAt, typeFlags, typeOfSymbol, typeSymbol, valueDeclaration, type Flow, type Node,
  type Sym, type Type,
} from "../checker.gen.ts";
import {
  FF_ArrayMutation, FF_Assignment, FF_BranchLabel, FF_Call, FF_Condition, FF_TrueCondition, K_BinaryExpression, K_BindingElement, K_EqualsToken, K_ExclamationToken, K_ForInStatement, K_Identifier, K_InstanceOfKeyword, K_Parameter,
  K_PrefixUnaryExpression, K_VariableDeclaration, K_VariableDeclarationList, SF_Alias, SF_Class, TF_Any, TF_Never,
} from "../flags.gen.ts";
import { HK_LIT_STR, HK_LIT_UNDEF, TK_IDENT } from "../../../hir/schema.ts";
import { BIND_IMPORT, BIND_LET } from "../../../hir/shared/bind-kinds.ts";
import { IMP_TYPE } from "../../../hir/tree/segment.ts";
import { TY_STRING, TY_UNDEFINED, TY_UNKNOWN } from "../../../hir/types/type-tags.ts";
import { isClassType, isStdInternalKey, nonNullish, refTarget, skipParens, unalias } from "../nodes.ts";
import { outermost } from "../subset/context.ts";
import { derivesFrom } from "../subset/receivers.ts";
import { isAllUnits } from "./stored.ts";
import { kindText } from "./unit.ts";
import type { Writer } from "./writer.ts";

/** More flow nodes than any function has: the walk back over them ends. */
const FLOW_STEPS = 100_000;

/** A read, or an assignment that passes one on, narrowed to single values is written without them: the back end would check for them. */
export function widen(w: Writer, n: Node): void {
  const t = typeAt(w.u.c, n);
  if (!t || w.override.has(n) || !isAllUnits(t)) return;
  const stored = w.stored.typeOf(n);
  if (stored !== t) w.override.set(n, w.types.of(w.stored.sameKind(t, stored)));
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
  if ((typeFlags(flow) | typeFlags(declared)) & TF_Any) return w.typeAt(n);
  for (const t of [declared, nonNullable(c, declared)]) {
    if (t !== flow && isAssignable(c, t, flow) && isAssignable(c, flow, t) && (isCollapsed(w, flow, t) || !isProven(w, n, sym, typeSymbol(refTarget(nonNullish(flow)[0]!))))) return w.u.within(n, () => w.types.of(t));
  }
  return w.typeAt(n);
}
/** The flow type singles out no class within the declared type: unless it is one class, related to each class that the declared type names. */
function isCollapsed(w: Writer, flow: Type, declared: Type): boolean {
  const [only, ...more] = nonNullish(flow);
  if (only === undefined || more.length > 0 || !isClassType(only)) return true;
  return nonNullish(declared).some((d) => !isClassType(d) || !derivesFrom(w.u.c, only, typeSymbol(refTarget(d))) && !derivesFrom(w.u.c, d, typeSymbol(refTarget(only))));
}
/** Back along single predecessors of the read, the first fact about `sym` says that it is an instance of `cls`. */
function isProven(w: Writer, n: Node, sym: Sym, cls: Sym): boolean {
  const c = w.u.c;
  let f: Flow = flowOf(n);
  for (let steps = 0; f && steps < FLOW_STEPS; steps++) {
    const flags = flowFlags(f);
    if (flags & FF_Assignment) {
      const value = assignedTo(w, flowNode(f), sym);
      if (value !== undefined) {
        const all = value ? nonNullish(typeAt(c, value)) : [];
        return all.length > 0 && all.every((m) => isClassType(m) && derivesFrom(c, m, cls));
      }
    } else if (flags & FF_Condition) {
      if (isInstanceTest(w, flowNode(f), sym, (flags & FF_TrueCondition) !== 0, cls)) return true;
    } else if (!(flags & (FF_BranchLabel | FF_Call | FF_ArrayMutation))) return false;
    f = flowAntecedent(f); // none where several branches meet
  }
  return false;
}
/** What an assignment writes to `sym`: 0 when it is not one expression; undefined when it writes something else */
function assignedTo(w: Writer, target: Node, sym: Sym): Node | undefined {
  const c = w.u.c, none = 0 as Node;
  if (!target) return undefined;
  if (kind(target) === K_VariableDeclaration) {
    if (symbolOfDeclaration(c, target) !== sym) return undefined;
    return kind(nodeName(target)) === K_Identifier && kind(parent(target)) === K_VariableDeclarationList ? initializer(target) : none;
  }
  if (symbolAt(c, target) !== sym) return undefined;
  const p = kind(target) === K_Identifier ? parent(outermost(target)) : none;
  return p && kind(p) === K_BinaryExpression && operator(p) === K_EqualsToken && skipParens(left(p)) === target ? right(p) : none;
}
function isInstanceTest(w: Writer, test: Node, sym: Sym, holds: boolean, cls: Sym): boolean {
  const c = w.u.c;
  let e = skipParens(test), positive = holds;
  for (; kind(e) === K_PrefixUnaryExpression && prefixOperator(e) === K_ExclamationToken; e = skipParens(prefixOperand(e))) positive = !positive;
  if (!positive || kind(e) !== K_BinaryExpression || operator(e) !== K_InstanceOfKeyword) return false;
  const value = skipParens(left(e));
  if (kind(value) !== K_Identifier || symbolAt(c, value) !== sym) return false;
  const of = unalias(c, symbolAt(c, skipParens(right(e))));
  return of !== 0 && (symbolFlags(of) & SF_Class) !== 0 && derivesFrom(c, declaredType(c, of), cls);
}
