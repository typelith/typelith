// Rules on types and declarations: Record and mapped types with a type parameter as the key (TSS1041), accessors in dictionary literals
// (TSS1011), `delete` on arrays and functions (TSS1005), definite assignment (TSS1034), spreads of type parameters (TSS1033).
import {
  constraintNode, contextualType, exclamationToken, expression, hasSignatures, isOptionalChain, kind, mappedParameter, nodeName, parent, postfixToken, symbolName, symbolOfDeclaration, text, typeArguments, typeAt, typeFlags,
  typeFromNode, typeMembers, typeName, typeOfSymbol, type Node, type Type,
} from "../checker.gen.ts";
import {
  K_DeleteExpression, K_ElementAccessExpression, K_ExclamationToken, K_GetAccessor, K_Identifier, K_MappedType, K_ObjectLiteralExpression, K_PropertyAccessExpression, K_PropertyDeclaration, K_SetAccessor, K_SourceFile,
  K_SpreadAssignment, K_SuperKeyword, K_TypeReference, K_VariableDeclaration, TF_EnumLike, TF_Intersection, TF_NumberLike, TF_Object, TF_StringLike, TF_TypeParameter, TF_Undefined, TF_Union, TF_Unknown, TF_Void,
} from "../flags.gen.ts";
import { NULLISH, declaredName, isClassLike, nonNullish, skipParens, unionMembers } from "../nodes.ts";
import { functionScope, includesAny, isAssignmentPattern, type Subset } from "./context.ts";

/** A type parameter, or one within the unions (and with `through` the intersections) of `t`. */
const hasTypeParameter = (t: Type, through: number): boolean =>
  (typeFlags(t) & TF_TypeParameter) !== 0 || (typeFlags(t) & through) !== 0 && typeMembers(t).some((m) => hasTypeParameter(m, through));
const isParameterKey = (s: Subset, key: Node): boolean => key !== 0 && hasTypeParameter(typeFromNode(s.c, key), TF_Union);

/** `delete` may remove a property from it: every member is an object that is no array and not callable. */
function isDeletable(s: Subset, t: Type): boolean {
  const members = nonNullish(t);
  return members.length > 0 && members.every((m) => (typeFlags(m) & TF_Object) !== 0 && !s.isArrayOrTuple(m) && !hasSignatures(s.c, m));
}

export function typeRules(s: Subset, n: Node): void {
  switch (kind(n)) {
    case K_TypeReference: {
      const args = typeArguments(n);
      if (args.length !== 2) return;
      const sym = s.sym(typeName(n));
      if (sym && symbolName(sym) === "Record" && s.isLibSymbol(sym) && isParameterKey(s, args[0]!)) s.report(n, "recordTypeParameterKey");
      return;
    }
    case K_MappedType:
      if (isParameterKey(s, constraintNode(mappedParameter(n)))) s.report(n, "recordTypeParameterKey");
      return;
    case K_GetAccessor: case K_SetAccessor: {
      const literal = parent(n);
      if (kind(literal) !== K_ObjectLiteralExpression) return;
      if (unionMembers(s.patternSource(literal) || contextualType(s.c, literal)).some((t) => s.dictionaryValue(t) !== 0)) s.report(n, "accessor");
      return;
    }
    case K_DeleteExpression: return deletion(s, n);
    case K_VariableDeclaration: return definiteVariable(s, n);
    case K_PropertyDeclaration: return definiteField(s, n);
    case K_SpreadAssignment:
      if (hasTypeParameter(typeAt(s.c, expression(n)), TF_Union | TF_Intersection) && !isAssignmentPattern(parent(n))) s.report(n, "typeParamSpread");
  }
}

/**
 * The only place that decides about `delete`: the TIR writer does not check again. Any property of an object may be deleted (tsc limits
 * it to optional ones, ones that admit undefined and index signatures); arrays stay dense and functions keep their members.
 */
function deletion(s: Subset, n: Node): void {
  const target = skipParens(expression(n)), k = kind(target);
  // The binder reports a bare identifier (TS1102), but not one in parentheses.
  if (target !== expression(n) && k === K_Identifier) s.report(target, "strictDelete");
  const access = k === K_ElementAccessExpression || k === K_PropertyAccessExpression;
  if (access && !isOptionalChain(target) && kind(expression(target)) !== K_SuperKeyword && isDeletable(s, typeAt(s.c, expression(target)))) return;
  s.report(n, "delete", k === K_ElementAccessExpression && s.isArrayOrTuple(typeAt(s.c, expression(target))) ? "arrays are dense" : "");
}

function definiteField(s: Subset, n: Node): void {
  const mark = postfixToken(n);
  if (!mark || kind(mark) !== K_ExclamationToken || !isClassLike(parent(n))) return;
  const sym = symbolOfDeclaration(s.c, n);
  if (!sym) return;
  const t = typeOfSymbol(s.c, sym);
  if (typeFlags(t) & TF_Unknown || includesAny(t, TF_Undefined | TF_Void)) return;
  const name = declaredName(n);
  s.reportCode(n, "TSS1034", `definite assignment assertion '${name}!:' on a field whose type does not include undefined is not supported; initialize the field or declare it as '${name}?: T' / 'T | undefined'`);
}

/** `let x!: T`. A local needs a type with undefined; a module-level one a type without null / undefined that is a reference type or number. */
function definiteVariable(s: Subset, d: Node): void {
  if (!exclamationToken(d) || kind(nodeName(d)) !== K_Identifier) return;
  const sym = symbolOfDeclaration(s.c, d);
  if (!sym) return;
  const t = typeOfSymbol(s.c, sym), name = text(nodeName(d));
  if (kind(functionScope(d)) === K_SourceFile) {
    const supported = (m: Type): boolean => { const f = typeFlags(m); return (f & NULLISH) === 0 && (f & (TF_Object | TF_StringLike | TF_NumberLike)) !== 0 && (f & TF_EnumLike) === 0; };
    if (!unionMembers(t).every(supported)) {
      s.reportCode(d, "TSS1034", `definite assignment assertion '${name}!:' on a module-level variable is only supported for a type without null / undefined that is a reference type (class instance, object, array, function, string) or number; initialize it or declare it as 'T | undefined'`);
    }
  } else if (!(typeFlags(t) & TF_Unknown) && !includesAny(t, TF_Undefined | TF_Void)) {
    s.reportCode(d, "TSS1034", `definite assignment assertion '${name}!:' on a variable whose type does not include undefined is not supported; initialize it or declare it as 'T | undefined'`);
  }
}
