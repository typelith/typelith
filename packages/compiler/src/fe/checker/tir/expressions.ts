// Expressions. Every node has the checker's type at that place, in the type table of the module.
import {
  argumentExpression, argumentsOf, asteriskOfYield, baseConstraint, baseOfLiteral, condition, declarations, elements, expression, heritageClause, heritageTypes, inheritedTypes,
  isOptionalChain, isOutermostChain, isThisType, isWriteAccess, kind, left, nodeName, objectFlags, operator, operatorToken, parent, prefixOperand, prefixOperator, propertyOf, questionDot, rawText, resolvedSignature,
  returnType, right, signatureDeclaration, signatureOf, signatureParameters, spanLiteral, symbolAt, symbolFlags, symbolName, symbolOfDeclaration, tag, templateHead, templateOf, templateSpans, text, thisContainer, typeArgumentsOf,
  typeAt, typeFlags, typeOfSymbol, typeSymbol, typeTarget, valueDeclaration, whenFalse, whenTrue, containingClass, isInvalidEscape, type Node, type Sym, type Type,
} from "../checker.gen.ts";
import * as q from "lith:native:checker";
import {
  K_AmpersandAmpersandToken, K_AmpersandEqualsToken, K_AmpersandToken, K_ArrayLiteralExpression, K_ArrowFunction, K_AsExpression, K_AsteriskAsteriskEqualsToken, K_AsteriskAsteriskToken, K_AsteriskEqualsToken, K_AsteriskToken,
  K_AwaitExpression, K_BarBarToken, K_BarEqualsToken, K_BarToken, K_BigIntLiteral, K_BinaryExpression, K_CallExpression, K_CaretEqualsToken, K_CaretToken, K_ClassExpression, K_CommaToken, K_ConditionalExpression,
  K_DeleteExpression, K_ElementAccessExpression, K_EqualsEqualsEqualsToken, K_EqualsEqualsToken, K_EqualsToken, K_ExclamationEqualsEqualsToken, K_ExclamationEqualsToken, K_ExclamationToken, K_ExtendsKeyword, K_FalseKeyword,
  K_FunctionDeclaration, K_Constructor, K_MetaProperty, K_FunctionExpression, K_GetAccessor, K_GreaterThanEqualsToken, K_GreaterThanGreaterThanEqualsToken, K_GreaterThanGreaterThanGreaterThanEqualsToken, K_GreaterThanGreaterThanGreaterThanToken,
  K_GreaterThanGreaterThanToken, K_GreaterThanToken, K_Identifier, K_ImportKeyword, K_InKeyword, K_InstanceOfKeyword, K_JsxElement, K_JsxFragment, K_JsxSelfClosingElement, K_LessThanEqualsToken, K_LessThanLessThanEqualsToken,
  K_LessThanLessThanToken, K_LessThanToken, K_MethodDeclaration, K_MinusEqualsToken, K_MinusMinusToken, K_MinusToken, K_NewExpression, K_NoSubstitutionTemplateLiteral, K_NonNullExpression, K_NullKeyword, K_NumericLiteral,
  K_ObjectLiteralExpression, K_OmittedExpression, K_ParenthesizedExpression, K_PercentEqualsToken, K_PercentToken, K_PlusEqualsToken, K_PlusPlusToken, K_PlusToken, K_PostfixUnaryExpression, K_PrefixUnaryExpression,
  K_PrivateIdentifier, K_PropertyAccessExpression, K_QuestionQuestionToken, K_RegularExpressionLiteral, K_SatisfiesExpression, K_SlashEqualsToken, K_SlashToken, K_SpreadElement, K_StringLiteral, K_SuperKeyword,
  K_TaggedTemplateExpression, K_TemplateExpression, K_ThisKeyword, K_TildeToken, K_TrueKeyword, K_TypeAssertionExpression, K_TypeOfExpression, K_VoidExpression, K_YieldExpression, OF_ClassOrInterface, OF_Reference,
  SF_Enum, SF_EnumMember, SF_GetAccessor, SF_Method, TF_Any, TF_BigIntLiteral, TF_BooleanLiteral, TF_Never, TF_Null, TF_NumberLiteral, TF_Object, TF_StringLiteral, TF_TypeParameter, TF_Undefined, 
} from "../flags.gen.ts";
import {
  AOP_ADD, AOP_ASSIGN, AOP_BIT_AND, AOP_BIT_OR, AOP_BIT_XOR, AOP_DIV, AOP_EXP, AOP_MOD, AOP_MUL, AOP_SHL, AOP_SHR, AOP_SUB, AOP_USHR, ASSERT_ANGLE, ASSERT_AS, ASSERT_NON_NULL, ASSERT_SATISFIES, BOP_ADD, BOP_BIT_AND, BOP_BIT_OR,
  BOP_BIT_XOR, BOP_DIV, BOP_EQ, BOP_EXP, BOP_GE, BOP_GT, BOP_IN, BOP_INSTANCEOF, BOP_LE, BOP_LT, BOP_MOD, BOP_MUL, BOP_NE, BOP_SHL, BOP_SHR, BOP_SUB, BOP_USHR, FLAG_BIGINT_STR, FLAG_PROP_SET_STATIC_DATA, FLAG_PROP_SET_SUPER,
  FLAG_PURE_CALL, FLAG_THIS_CLASS, FLAG_UPD_PREFIX, FLAG_YIELD_DELEGATE, HK_ARRAY_LIT, HK_AWAIT, HK_BINARY, HK_COND, HK_ELEM, HK_LIT_BIGINT, HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR, HK_LIT_UNDEF, HK_LOGICAL, HK_PROP, HK_SEQ,
  HK_SUPER_CTOR, HK_THIS, HK_UNARY, HK_YIELD, LOP_AND, LOP_NULLISH, LOP_OR, TK_ASSIGN, TK_ASSIGN_LOGICAL, TK_CALL, TK_DELETE, TK_DYNAMIC_IMPORT, TK_NEW, TK_NO_SUB_TEMPLATE, TK_OPT_CALL, TK_OPT_CHAIN, TK_OPT_ELEM, TK_OPT_PROP,
  TK_PRIVATE_NAME, TK_REGEX, TK_SPREAD, TK_SUPER_PROP, TK_TAGGED_TEMPLATE, TK_TEMPLATE, TK_TYPE_ASSERT, TK_UPDATE, UOP_BIT_NOT, UOP_IS_NULLISH, UOP_NEG, UOP_NOT, UOP_POS, UOP_TYPEOF, UOP_VOID, UPD_DEC, UPD_INC,
} from "../../../hir/schema.ts";
import { FLAG_WORKER_ENTRY } from "../../../hir/ids.ts";
import { IMP_NAMESPACE } from "../../../hir/tree/segment.ts";
import { TY_BIGINT, TY_BOOLEAN, TY_NULL, TY_STRING, TY_UNDEFINED, TY_UNKNOWN } from "../../../hir/types/type-tags.ts";
import { dataDescriptor, isClassLike, isStdKey, isStringLiteral, isWorkerClass, literalKey, memberName, nonNullish, refTarget, skipParens, unalias, unionMembers, workerUrl } from "../nodes.ts";
import { isWriteTarget } from "../subset/context.ts";
import { baseClassRef, classExpression } from "./classes.ts";
import { functionValue } from "./functions.ts";
import { jsxElement, jsxFragment } from "./jsx.ts";
import { objectLiteral } from "./objects.ts";
import { assignPattern } from "./patterns.ts";
import { identifier, widen, widenLiteral } from "./reads.ts";
import { isAllLiterals, logicalOperator } from "./stored.ts";
import { TypeRejected } from "./types.ts";
import { doubleWords } from "./type-words.ts";
import { kindText } from "./unit.ts";
import type { Writer } from "./writer.ts";

const ENUM_VALUE = "an enum object used as a value (only constant member access `E.A` is supported)";

export function expr(w: Writer, n: Node): number { return w.u.within(n, () => write(w, n)); }
export const exprs = (w: Writer, all: readonly Node[]): number[] => all.map((n) => expr(w, n));

/** What has no effect at run time around the target of an assignment: `(x)++`, `a[i]! += 1` */
export function target(n: Node): Node {
  while (kind(n) === K_ParenthesizedExpression || kind(n) === K_NonNullExpression) n = expression(n);
  return n;
}
const isAssignment = (n: Node): boolean => kind(n) === K_BinaryExpression && (operator(n) === K_EqualsToken || logicalOperator(operator(n)) !== 0 && logicalOperator(operator(n)) !== operator(n));

function write(w: Writer, n: Node): number {
  const { u } = w, { c, seg, types } = u, p = u.pos(n);
  const unary = (op: number, of: Node): number => { const type = w.typeAt(n); return seg.node(HK_UNARY, 0, type, expr(w, of), op, p); };
  switch (kind(n)) {
    case K_ClassExpression: return classExpression(w, n);
    case K_ObjectLiteralExpression:
      widenLiteral(w, n);
      return objectLiteral(w, n);
    case K_DeleteExpression: { const type = w.typeAt(n); return seg.node(TK_DELETE, 0, type, expr(w, skipParens(expression(n))), 0, p); }
    case K_RegularExpressionLiteral: {
      const all = text(n), slash = all.lastIndexOf("/");
      if (!all.startsWith("/") || slash <= 0) return w.unsupported(n, "a malformed regular expression literal");
      return seg.node(TK_REGEX, 0, w.typeAt(n), w.str(all.slice(1, slash)), w.str(all.slice(slash + 1)), p);
    }
    case K_BigIntLiteral: return bigintLiteral(w, n);
    case K_ParenthesizedExpression: return expr(w, expression(n));
    case K_NumericLiteral: {
      const t = typeAt(c, n), type = w.typeAt(n);
      return seg.node(HK_LIT_NUM, 0, type, ...doubleWords(t && typeFlags(t) & TF_NumberLiteral ? q.literalNumber(t) : q.numericValue(n)), p);
    }
    case K_StringLiteral: return seg.node(HK_LIT_STR, 0, w.typeAt(n), w.str(text(n)), 0, p);
    case K_NoSubstitutionTemplateLiteral: return seg.node(TK_NO_SUB_TEMPLATE, 0, w.typeAt(n), w.str(text(n)), w.str(rawText(n)), p);
    case K_TemplateExpression: {
      const parts: number[] = [];
      const literal = (l: Node): void => { if (text(l) !== "") parts.push(seg.node(HK_LIT_STR, 0, types.string(text(l)), w.str(text(l)), 0, u.pos(l))); };
      literal(templateHead(n));
      for (const span of templateSpans(n)) {
        parts.push(expr(w, expression(span)));
        literal(spanLiteral(span));
      }
      return seg.slice(TK_TEMPLATE, 0, w.typeAt(n), parts, p);
    }
    case K_TaggedTemplateExpression: return taggedTemplate(w, n);
    case K_JsxElement: case K_JsxSelfClosingElement: return jsxElement(w, n);
    case K_JsxFragment: return jsxFragment(w, n);
    case K_TrueKeyword: case K_FalseKeyword: return seg.node(HK_LIT_BOOL, 0, w.typeAt(n), kind(n) === K_TrueKeyword ? 1 : 0, 0, p);
    case K_NullKeyword: return seg.node(HK_LIT_NULL, 0, types.prim(TY_NULL), 0, 0, p);
    case K_ThisKeyword: {
      const holder = thisContainer(n), literal = holder && kind(parent(holder)) === K_ObjectLiteralExpression ? w.literalClasses.get(parent(holder)) : undefined;
      return seg.node(HK_THIS, 0, literal ?? w.typeAt(n), 0, 0, p);
    }
    case K_Identifier:
      if (isEnum(w, n)) return w.unsupported(n, ENUM_VALUE);
      widen(w, n);
      return identifier(w, n);
    case K_PrefixUnaryExpression: {
      const operand = prefixOperand(n);
      switch (prefixOperator(n)) {
        case K_PlusPlusToken: case K_MinusMinusToken: return update(w, n, operand, prefixOperator(n), FLAG_UPD_PREFIX);
        case K_PlusToken: return unary(UOP_POS, operand);
        case K_MinusToken: return unary(UOP_NEG, operand);
        case K_ExclamationToken: return unary(UOP_NOT, operand);
        case K_TildeToken: return unary(UOP_BIT_NOT, operand);
        default: return w.unsupported(n, "expression of the form " + kindText(n));
      }
    }
    case K_PostfixUnaryExpression: return update(w, n, q.postfixOperand(n) as Node, q.postfixOperator(n), 0);
    case K_TypeOfExpression: {
      // `typeof` looks only at the tag: the overloads of a method of the library, which may be outside the model, are not written.
      const operand = skipParens(expression(n)), name = memberName(operand), sym = name && !isOptionalChain(operand) ? symbolAt(c, name) : 0 as Sym;
      if (sym && symbolFlags(sym) & SF_Method && u.isLibrary(sym)) w.override.set(operand, types.func([]));
      return unary(UOP_TYPEOF, expression(n));
    }
    case K_VoidExpression: return unary(UOP_VOID, expression(n));
    case K_BinaryExpression: return binary(w, n);
    case K_ConditionalExpression: {
      widenLiteral(w, n);
      const test = expr(w, condition(n)), type = w.typeAt(n), yes = expr(w, whenTrue(n));
      return seg.struct(HK_COND, 0, type, test, [yes, expr(w, whenFalse(n))], p);
    }
    case K_CallExpression: return call(w, n);
    case K_NewExpression: return construction(w, n);
    case K_PropertyAccessExpression: case K_ElementAccessExpression: return access(w, n);
    case K_ArrayLiteralExpression: {
      widenLiteral(w, n);
      const items: number[] = [];
      for (const e of elements(n)) {
        if (kind(e) === K_OmittedExpression) u.report(e, "TSS1044", "array holes are not allowed (dense arrays)");
        else items.push(expr(w, e));
      }
      return seg.slice(HK_ARRAY_LIT, 0, w.typeAt(n), items, p);
    }
    case K_SpreadElement: { const type = w.typeAt(n); return seg.node(TK_SPREAD, 0, type, expr(w, expression(n)), 0, p); }
    case K_ArrowFunction: case K_FunctionExpression: return functionValue(w, n, w.functionValueType(n));
    case K_NonNullExpression: {
      if (isOptionalChain(n)) return chain(w, n);
      // `!` is checked against the type that it leaves; one literal, or never, is not what it asserts.
      const t = typeAt(c, n);
      if (t && (typeFlags(t) & TF_Never || isAllLiterals(t))) settle(w, n);
      if (t && !w.override.has(n)) w.override.set(n, u.within(n, () => w.types.ofNonNull(t)));
      return assertion(w, n, ASSERT_NON_NULL);
    }
    case K_MetaProperty: return newTarget(w, n); // the rules let no other one come here
    case K_AsExpression: return assertion(w, n, ASSERT_AS);
    case K_TypeAssertionExpression: return assertion(w, n, ASSERT_ANGLE);
    case K_SatisfiesExpression: return assertion(w, n, ASSERT_SATISFIES);
    case K_AwaitExpression: { widenCall(w, n); const type = w.typeAt(n); return seg.node(HK_AWAIT, 0, type, expr(w, expression(n)), 0, p); }
    case K_YieldExpression: return yields(w, n);
    default: return w.unsupported(n, "expression of the form " + kindText(n));
  }
}

/** TypeScript allows it in a constructor, where it is the class that was called with `new`, and in a function, which nothing calls so. */
function newTarget(w: Writer, n: Node): number {
  const { u } = w, { seg, types } = u, p = u.pos(n);
  let scope = parent(n);
  while (scope && kind(scope) !== K_Constructor && kind(scope) !== K_FunctionDeclaration && kind(scope) !== K_FunctionExpression) scope = parent(scope);
  if (kind(scope) !== K_Constructor) return seg.node(HK_LIT_UNDEF, 0, types.prim(TY_UNDEFINED), 0, 0, p);
  return seg.node(HK_PROP, 0, w.typeAt(n), seg.node(HK_THIS, FLAG_THIS_CLASS, w.constructed, 0, 0, p), w.str("constructor"), p);
}

function assertion(w: Writer, n: Node, as: number): number {
  const operand = expr(w, expression(n));
  if (as === ASSERT_AS || as === ASSERT_ANGLE) w.names.checkAssertion(typeAt(w.u.c, expression(n)), typeAt(w.u.c, n), n);
  return w.u.seg.node(TK_TYPE_ASSERT, 0, w.typeAt(n), operand, as, w.u.pos(n));
}
function update(w: Writer, n: Node, operand: Node, op: number, flags: number): number {
  const type = w.typeAt(n);
  return w.u.seg.node(TK_UPDATE, flags, type, expr(w, target(operand)), op === K_PlusPlusToken ? UPD_INC : UPD_DEC, w.u.pos(n));
}
function bigintLiteral(w: Writer, n: Node): number {
  const { u } = w, value = BigInt(text(n).replaceAll("_", "").replace(/n$/, "")), type = u.types.prim(TY_BIGINT);
  if (BigInt.asIntN(64, value) !== value) return u.seg.node(HK_LIT_BIGINT, FLAG_BIGINT_STR, type, w.str(String(value)), 0, u.pos(n));
  return u.seg.node(HK_LIT_BIGINT, 0, type, Number(BigInt.asIntN(32, value)), Number(BigInt.asIntN(32, value >> 32n)), u.pos(n));
}

// ---- enums: `E.A` and `E["A"]` are constants, and there is no object E

/** `n` names an enum, directly or through an import. */
function isEnum(w: Writer, n: Node): boolean {
  const e = skipParens(n);
  if (kind(e) !== K_Identifier && kind(e) !== K_PropertyAccessExpression) return false;
  const sym = unalias(w.u.c, symbolAt(w.u.c, e));
  return sym !== 0 && (symbolFlags(sym) & SF_Enum) !== 0;
}
function enumMember(w: Writer, n: Node): number {
  const { u } = w, key = kind(n) === K_PropertyAccessExpression ? nodeName(n) : argumentExpression(n);
  const sym = kind(n) === K_PropertyAccessExpression || isStringLiteral(key) ? symbolAt(u.c, key) : 0 as Sym, d = sym && symbolFlags(sym) & SF_EnumMember ? valueDeclaration(sym) : 0 as Node;
  if (!d) return w.unsupported(n, "an enum accessed with a non-constant key (reverse mapping / dynamic member access)");
  const type = w.typeAt(n), value = w.types.constant(d);
  if (value === undefined) return w.unsupported(n, "a computed enum member");
  return typeof value === "number" ? u.seg.node(HK_LIT_NUM, 0, type, ...doubleWords(value), u.pos(n)) : u.seg.node(HK_LIT_STR, 0, type, w.str(value), 0, u.pos(n));
}

// ---- members

function access(w: Writer, n: Node): number {
  const { u } = w, { c, seg } = u, p = u.pos(n), named = kind(n) === K_PropertyAccessExpression, of = expression(n);
  if (isEnum(w, of)) return enumMember(w, n);
  if (named && isEnum(w, n)) return w.unsupported(n, ENUM_VALUE);
  if (!named && !isOptionalChain(n) && kind(of) !== K_SuperKeyword) {
    // `o[Symbol.iterator]`, and in the files of std `o["@@iterator"]`
    const key = argumentExpression(n), literal = isStringLiteral(key) ? w.names.stringKey(text(key), key) : undefined;
    const symbol = literal === undefined ? w.names.elementKey(key) : literal.symbol !== 0 ? literal.name : undefined;
    if (symbol !== undefined) {
      const object = expr(w, of);
      return seg.node(HK_PROP, 0, w.memberValue(n), object, w.str(symbol), p);
    }
  }
  widen(w, n);
  if (isOptionalChain(n)) return chain(w, n);
  if (kind(of) === K_SuperKeyword) return superAccess(w, n);
  const object = expr(w, of);
  if (named) {
    const name = nodeName(n);
    if (kind(name) === K_PrivateIdentifier) return seg.node(TK_PRIVATE_NAME, 0, w.memberValue(n), object, w.str(w.names.memberName(name)!), p);
    return member(w, n, object, w.names.keyOf(symbolAt(c, name), text(name), n), false);
  }
  const key = argumentExpression(n);
  if (isStringLiteral(key)) return member(w, n, object, text(key), false);
  const writesData = isWriteTarget(n) && unionMembers(typeAt(c, key)).some((t) => { const k = literalKey(t); return k !== undefined && dataWrite(w, n, k) !== 0; });
  const type = w.memberValue(n);
  return seg.node(HK_ELEM, writesData ? FLAG_PROP_SET_STATIC_DATA : 0, type, object, expr(w, key), p);
}
/** `o.x` and `o["x"]` */
function member(w: Writer, n: Node, object: number, key: string, optional: boolean): number {
  const flags = dataWrite(w, n, key), type = w.memberValue(n);
  return checkThisResult(w, n, w.u.seg.node(optional ? TK_OPT_PROP : HK_PROP, flags, type, object, w.str(key), w.u.pos(n)));
}
/** The target of a write is a data property of a constructor: the receiver may be a parameter, so the node says it. */
function dataWrite(w: Writer, n: Node, key: string): number {
  return isWriteTarget(n) && dataDescriptor(propertyOf(w.u.c, typeAt(w.u.c, expression(n)), key), true) ? FLAG_PROP_SET_STATIC_DATA : 0;
}

/** `super.x`, `super[k]`: the receiver is the `this` of the class around */
function superAccess(w: Writer, n: Node): number {
  const { u } = w, { c, seg } = u, p = u.pos(n), named = kind(n) === K_PropertyAccessExpression, writes = isWriteTarget(n);
  const arg = named ? 0 as Node : argumentExpression(n), key = named ? w.names.keyOf(symbolAt(c, nodeName(n)), text(nodeName(n)), n) : writes ? w.names.constantKey(arg) : w.names.elementKey(arg);
  if (key === undefined && !writes) return w.unsupported(n, "`super[k]` with a non-constant key");
  const cls = containingClass(n), sym = cls ? u.symbolOf(cls) : 0 as Sym, type = sym ? w.declaredType(sym) : 0;
  if (!cls) u.unsupported(n, "`super.x` outside a class");
  let self = seg.node(HK_THIS, 0, type, 0, 0, p);
  if (key === undefined) {
    const result = w.typeAt(n);
    return seg.node(HK_ELEM, FLAG_PROP_SET_SUPER, result, self, expr(w, arg), p);
  }
  if (writes && !named && !isStringLiteral(arg)) self = seg.node(HK_SEQ, 0, type, expr(w, arg), self, p); // the type fixes the key, but evaluating it may have effects
  return seg.node(TK_SUPER_PROP, 0, w.typeAt(n), self, w.str(key), p);
}

// ---- operators

const BINARY: ReadonlyMap<number, number> = new Map<number, number>([
  [K_PlusToken, BOP_ADD], [K_MinusToken, BOP_SUB], [K_AsteriskToken, BOP_MUL], [K_SlashToken, BOP_DIV], [K_PercentToken, BOP_MOD], [K_AsteriskAsteriskToken, BOP_EXP], [K_BarToken, BOP_BIT_OR], [K_CaretToken, BOP_BIT_XOR],
  [K_AmpersandToken, BOP_BIT_AND], [K_LessThanLessThanToken, BOP_SHL], [K_GreaterThanGreaterThanToken, BOP_SHR], [K_GreaterThanGreaterThanGreaterThanToken, BOP_USHR], [K_EqualsEqualsEqualsToken, BOP_EQ],
  [K_ExclamationEqualsEqualsToken, BOP_NE], [K_LessThanToken, BOP_LT], [K_LessThanEqualsToken, BOP_LE], [K_GreaterThanToken, BOP_GT], [K_GreaterThanEqualsToken, BOP_GE], [K_InKeyword, BOP_IN], [K_InstanceOfKeyword, BOP_INSTANCEOF],
  // The subset rules proved that both operands of a loose comparison have the same kind.
  [K_EqualsEqualsToken, BOP_EQ], [K_ExclamationEqualsToken, BOP_NE],
]);
const ASSIGN: ReadonlyMap<number, number> = new Map<number, number>([
  [K_EqualsToken, AOP_ASSIGN], [K_PlusEqualsToken, AOP_ADD], [K_MinusEqualsToken, AOP_SUB], [K_AsteriskEqualsToken, AOP_MUL], [K_SlashEqualsToken, AOP_DIV], [K_PercentEqualsToken, AOP_MOD], [K_AsteriskAsteriskEqualsToken, AOP_EXP],
  [K_BarEqualsToken, AOP_BIT_OR], [K_CaretEqualsToken, AOP_BIT_XOR], [K_AmpersandEqualsToken, AOP_BIT_AND], [K_LessThanLessThanEqualsToken, AOP_SHL], [K_GreaterThanGreaterThanEqualsToken, AOP_SHR],
  [K_GreaterThanGreaterThanGreaterThanEqualsToken, AOP_USHR],
]);
const LOGICAL: ReadonlyMap<number, number> = new Map<number, number>([[K_AmpersandAmpersandToken, LOP_AND], [K_BarBarToken, LOP_OR], [K_QuestionQuestionToken, LOP_NULLISH]]);

function binary(w: Writer, n: Node): number {
  const { u } = w, { seg } = u, op = operator(n), l = left(n), r = right(n), p = u.pos(n);
  if (isAssignment(n) || op === K_CommaToken) widen(w, n);
  if ((op === K_EqualsEqualsToken || op === K_ExclamationEqualsToken) && (kind(skipParens(l)) === K_NullKeyword || kind(skipParens(r)) === K_NullKeyword)) return nullishTest(w, n);
  const assign = ASSIGN.get(op), logical = LOGICAL.get(logicalOperator(op)), code = BINARY.get(op);
  if (assign !== undefined) {
    if (kind(l) !== K_ObjectLiteralExpression && kind(l) !== K_ArrayLiteralExpression) {
      const to = expr(w, target(l)), type = w.typeAt(n);
      return seg.node(TK_ASSIGN, assign, type, to, expr(w, r), p);
    }
    if (assign !== AOP_ASSIGN) return w.unsupported(n, "a compound assignment to a destructuring pattern");
    widenLiteral(w, r);
    const wider = w.override.get(r);
    if (wider !== undefined) w.override.set(n, wider); // the assignment passes the literal on
    const pattern = assignPattern(w, l, w.typeAt(r)), type = w.typeAt(n);
    return seg.node(TK_ASSIGN, 0, type, pattern, expr(w, r), p);
  }
  if (logical !== undefined) {
    if (logicalOperator(op) === op) return shortCircuit(w, n, logical);
    const to = expr(w, target(l)), type = w.typeAt(n);
    return seg.node(TK_ASSIGN_LOGICAL, logical, type, to, expr(w, r), p);
  }
  if (op === K_InKeyword && kind(l) === K_PrivateIdentifier) {
    // `#x in o`: the name without a receiver; t5-bind finds the class that declares it.
    const unknown = u.types.prim(TY_UNKNOWN), sym = symbolAt(u.c, l), of = sym ? w.typeOfSymbol(sym) : unknown, name = seg.node(TK_PRIVATE_NAME, 0, of, 0, w.str(w.names.memberName(l)!), u.pos(l)), type = w.typeAt(n);
    return seg.node(HK_BINARY, BOP_IN, type, name, expr(w, r), p);
  }
  if (code === undefined && op !== K_CommaToken) return w.unsupported(n, "binary operator " + kindText(operatorToken(n)));
  const first = expr(w, l), type = w.typeAt(n);
  return seg.node(code === undefined ? HK_SEQ : HK_BINARY, code ?? 0, type, first, expr(w, r), p);
}
/** `x == null`, `x != null`: a test for null and undefined, with `x` evaluated once */
function nullishTest(w: Writer, n: Node): number {
  const { u } = w, { seg } = u, p = u.pos(n), of = kind(skipParens(left(n))) === K_NullKeyword ? right(n) : left(n), type = u.types.prim(TY_BOOLEAN);
  const test = seg.node(HK_UNARY, 0, type, expr(w, of), UOP_IS_NULLISH, p);
  if (operator(n) === K_ExclamationEqualsToken) return seg.node(HK_UNARY, 0, w.typeAt(n), test, UOP_NOT, p);
  seg.setType(test, w.typeAt(n));
  return test;
}

/**
 * `l && r`, `l || r`, `l ?? r`. The type of HK_LOGICAL is that of every value which reaches the result on either edge, so an edge that the
 * facts about the type of `l` rule out is not written: when `l` never short-circuits the node is HK_SEQ, when `r` never runs it is just `l`.
 *
 * A static type does not rule out undefined, though: an element read past the end and `x!` are not checked and yield undefined under any type.
 * So the facts only remove an edge that undefined would not take (the falsy edge of `&&`, the truthy one of `||`, the non-nullish one of `??`), and
 * the opposite edges only when every member of the type of `l` is a literal or boolean: `objs[i] && …` is the usual guard against a missing
 * element. Nor does a flow type rule out what a call or an alias has written since: when an edge would go, the operand counts with the type that
 * its places can hold (stored.ts).
 */
function shortCircuit(w: Writer, n: Node, code: number): number {
  const { u } = w, { c, seg } = u, op = operator(n), l = left(n), r = right(n), p = u.pos(n), lt = typeAt(c, l), rt = typeAt(c, r);
  if (!lt || !rt || (typeFlags(lt) | typeFlags(rt)) & TF_Any) {
    const first = expr(w, l), type = w.typeAt(n);
    return seg.node(HK_LOGICAL, code, type, first, expr(w, r), p);
  }
  const edges = (a: Type, b: Type): { readonly result: Type; readonly left: boolean; readonly right: boolean; readonly widened: boolean } => {
    const facts = q.logicalFacts(c, op, a, b), result = q.outAt(c, 0) as Type, truthy = (facts & 1) !== 0, falsy = (facts & 2) !== 0 || !isAllLiterals(a), widened = (facts & 8) !== 0;
    if (op === K_AmpersandAmpersandToken) return { result, left: falsy, right: truthy, widened };
    return op === K_BarBarToken ? { result, left: truthy, right: falsy, widened } : { result, left: (facts & 4) !== 0, right: true, widened };
  };
  let e = edges(lt, rt);
  const settled = w.override.has(n); // by an operator that this is the left operand of
  if (settled || (!e.left || !e.right) && w.stored.isThroughPlace(l)) {
    settle(w, l);
    e = { ...edges(baseOfLiteral(c, w.stored.typeOf(l)), settled ? w.stored.typeOf(r) : rt), widened: true };
  }
  const first = expr(w, l);
  if (!e.right) return first;
  let type = w.typeAt(n);
  if (e.left && e.widened) type = u.within(n, () => w.types.of(e.result));
  return seg.node(e.left ? HK_LOGICAL : HK_SEQ, e.left ? code : 0, type, first, expr(w, r), p);
}
/** Makes `n`, which is about to be written, have the type that its places can hold, and the parts that its value comes from theirs. */
function settle(w: Writer, n: Node): void {
  const t = w.stored.typeOf(n);
  if (!t || t === typeAt(w.u.c, n)) return;
  switch (kind(n)) {
    case K_ParenthesizedExpression: case K_SatisfiesExpression: case K_NonNullExpression: case K_AwaitExpression: settle(w, expression(n)); break;
    case K_ConditionalExpression:
      settle(w, whenTrue(n));
      settle(w, whenFalse(n));
      break;
    case K_BinaryExpression:
      if (LOGICAL.has(operator(n))) settle(w, left(n));
      if (LOGICAL.has(operator(n)) || operator(n) === K_CommaToken || operator(n) === K_EqualsToken) settle(w, right(n));
  }
  w.override.set(n, w.u.within(n, () => w.types.of(t)));
}

// ---- calls

function call(w: Writer, n: Node): number {
  if (isOptionalChain(n)) return chain(w, n);
  switch (kind(expression(n))) {
    case K_SuperKeyword: return superCall(w, n);
    case K_ImportKeyword: return dynamicImport(w, n);
    default: return resolvedCall(w, n, false);
  }
}
function resolvedCall(w: Writer, n: Node, optional: boolean): number {
  widenCall(w, n);
  calleeType(w, n, skipParens(expression(n)), optional);
  const callee = expr(w, expression(n)), args = exprs(w, argumentsOf(n)), flags = w.hint(n, "__PURE__", FLAG_PURE_CALL), type = w.typeAt(n);
  return checkThisResult(w, n, w.u.seg.call(optional ? TK_OPT_CALL : TK_CALL, flags, type, callee, args, w.typeArguments(n), w.u.pos(n)));
}
/** The value of a call, or of one that is awaited, can be more than the checker says, when the result or a type argument was inferred from a narrowed read. */
function widenCall(w: Writer, n: Node): void {
  const t = w.stored.typeOf(n);
  if (t && t !== typeAt(w.u.c, n) && !w.override.has(n)) w.override.set(n, w.u.within(n, () => w.types.of(t)));
}
function construction(w: Writer, n: Node): number {
  const { u } = w, p = u.pos(n), url = workerUrl(n), args = argumentsOf(n);
  if (url && isWorkerClass(u.c, n, u.params)) {
    const file = q.resolvedFile(u.c, url) as Node;
    if (!file) return w.unsupported(n, "unresolved Worker module");
    const callee = expr(w, expression(n)), module = u.seg.node(HK_LIT_STR, 0, u.types.prim(TY_STRING), w.str(u.keyOf(file)), 0, u.pos(url)), rest = exprs(w, args.slice(1)), type = w.typeAt(n);
    return u.seg.call(TK_NEW, FLAG_WORKER_ENTRY, type, callee, [module, ...rest], w.typeArguments(n), p);
  }
  widenCall(w, n);
  calleeType(w, n, skipParens(expression(n)), false);
  const callee = expr(w, expression(n)), list = exprs(w, args), flags = w.hint(n, "__PURE__", FLAG_PURE_CALL), type = w.typeAt(n);
  return u.seg.call(TK_NEW, flags, type, callee, list, w.typeArguments(n), p);
}

const LITERAL_TYPE = TF_StringLiteral | TF_NumberLiteral | TF_BigIntLiteral | TF_BooleanLiteral;
/**
 * The callee has the signature that the call resolved to, instantiated, and not its declared type. For `f?.()` the null and undefined of the
 * declared type stay: t4-desugar tests for them. A constructor of the library can be bound to a factory of std, which needs the literal
 * overload that was chosen; elsewhere `new` keeps the type of the class.
 */
function calleeType(w: Writer, n: Node, callee: Node, optional: boolean): void {
  const { c, types } = w.u, signature = w.stored.callOf(n);
  if (!signature) return;
  if (kind(n) === K_NewExpression) {
    const d = signatureDeclaration(signature);
    if (!d || !w.u.isDeclared(d) || !isStdKey(w.u.keyOf(d)) || !signatureParameters(signature).some((p) => (typeFlags(typeOfSymbol(c, p)) & LITERAL_TYPE) !== 0)) return;
  }
  const mapped = w.types.attemptSignature(signature);
  if (mapped instanceof TypeRejected || mapped.typeParams.length > 0) return;
  let type = types.func([mapped]);
  if (optional) {
    const missing = unionMembers(typeAt(c, callee)).filter((m) => (typeFlags(m) & (TF_Null | TF_Undefined)) !== 0).map((m) => types.prim(typeFlags(m) & TF_Null ? TY_NULL : TY_UNDEFINED));
    type = types.union([type, ...missing]);
  }
  w.override.set(callee, type);
}

function superCall(w: Writer, n: Node): number {
  const { u } = w;
  let cls = parent(n);
  while (cls && !isClassLike(cls)) cls = parent(cls);
  const ext = cls ? heritageClause(cls, K_ExtendsKeyword) : cls, bases = ext ? heritageTypes(ext) : [], base = bases.length === 1 ? baseClassRef(w, bases[0]!) : 0;
  if (base === 0) return w.unsupported(n, "`super(...)` without a statically known base class");
  const ref = w.refs.get(cls), type = ref === undefined ? 0 : u.seg.declType(ref), self = u.seg.node(HK_THIS, 0, type, 0, 0, u.pos(n));
  return u.seg.callOn(HK_SUPER_CTOR, 0, type, self, base, exprs(w, argumentsOf(n)), u.pos(n));
}

/** `import("m")`: the target is a namespace import of the module, as the graph of the program resolved it. */
function dynamicImport(w: Writer, n: Node): number {
  const { u } = w, args = argumentsOf(n), specifier = args[0];
  if (specifier === undefined || !isStringLiteral(specifier)) return w.unsupported(n, "dynamic `import()` without a string literal specifier");
  const file = q.resolvedFile(u.c, specifier) as Node, module = file ? w.needs(file) : w.moduleOf(specifier);
  if (module === "") return w.bad(n);
  const name = u.seg.node(HK_LIT_STR, 0, u.types.prim(TY_STRING), w.str(text(specifier)), 0, u.pos(specifier)), type = w.typeAt(n);
  return u.seg.node(TK_DYNAMIC_IMPORT, 0, type, name, w.importRef(module, "", IMP_NAMESPACE, 0), u.pos(n));
}

/**
 * tag`a${x}b` is a call of the tag with the cooked and the raw parts as two arrays, then the values as they are, without conversion to
 * strings. t5-bind makes the frozen strings array, once per place.
 */
function taggedTemplate(w: Writer, n: Node): number {
  const { u } = w, { seg, types } = u, template = templateOf(n);
  calleeType(w, n, skipParens(tag(n)), false);
  const callee = expr(w, tag(n)), str = types.prim(TY_STRING), cooked: number[] = [], raw: number[] = [], values: number[] = [];
  let element = str;
  const part = (l: Node): void => {
    if (isInvalidEscape(l)) {
      const none = types.prim(TY_UNDEFINED);
      element = types.union([str, none]);
      cooked.push(seg.node(HK_LIT_UNDEF, 0, none, 0, 0, u.pos(l)));
    } else cooked.push(seg.node(HK_LIT_STR, 0, str, w.str(text(l)), 0, u.pos(l)));
    raw.push(seg.node(HK_LIT_STR, 0, str, w.str(q.templateRaw(l, u.file)), 0, u.pos(l)));
  };
  if (kind(template) === K_NoSubstitutionTemplateLiteral) part(template);
  else {
    part(templateHead(template));
    for (const span of templateSpans(template)) {
      values.push(expr(w, expression(span)));
      part(spanLiteral(span));
    }
  }
  const strings = types.array(str, true), p = u.pos(template);
  const first = seg.slice(HK_ARRAY_LIT, 0, types.array(element, true), cooked, p), second = seg.slice(HK_ARRAY_LIT, 0, strings, raw, p), type = w.typeAt(n);
  return seg.call(TK_TAGGED_TEMPLATE, 0, type, callee, [first, second, ...values], w.typeArguments(n), u.pos(n));
}

/**
 * A link of an optional chain: one with `?.` is TK_OPT_*, the others are plain. The outermost one is wrapped in TK_OPT_CHAIN, the range that a
 * short circuit leaves. `!` inside a chain has no effect at run time and is not written.
 */
function chain(w: Writer, n: Node): number {
  const { u } = w, { seg } = u, p = u.pos(n), optional = kind(n) !== K_NonNullExpression && questionDot(n) !== 0;
  let link: number;
  switch (kind(n)) {
    case K_NonNullExpression: link = expr(w, expression(n)); break;
    case K_PropertyAccessExpression:
      if (kind(nodeName(n)) === K_PrivateIdentifier) return w.unsupported(n, "a private name in an optional chain");
      link = member(w, n, expr(w, expression(n)), w.names.keyOf(symbolAt(u.c, nodeName(n)), text(nodeName(n)), n), optional);
      break;
    case K_ElementAccessExpression: {
      const object = expr(w, expression(n)), key = argumentExpression(n);
      if (isStringLiteral(key)) link = member(w, n, object, w.names.stringKey(text(key), key).name, optional);
      else {
        const type = w.typeAt(n);
        link = seg.node(optional ? TK_OPT_ELEM : HK_ELEM, 0, type, object, expr(w, key), p);
      }
      break;
    }
    case K_CallExpression: link = resolvedCall(w, n, optional); break;
    default: return w.unsupported(n, "optional chain link of the form " + kindText(n));
  }
  return isOutermostChain(n) ? seg.node(TK_OPT_CHAIN, 0, w.typeAt(n), link, 0, p) : link;
}

/**
 * A method or getter of class D that is declared to return `this` returns, as it is compiled, an instance of D: its body sees `this` as D, and a
 * lie (`new D() as this`) is possible. On a receiver of a proper subclass R the type of the call is R, which nothing has checked. There the call
 * is written with the type of D as R inherits it, inside an assertion to the type of the node: a result that is no R throws a TypeError.
 */
function checkThisResult(w: Writer, n: Node, id: number): number {
  const { u } = w, { c } = u, access = kind(n) === K_CallExpression ? skipParens(expression(n)) : n;
  if (kind(access) !== K_PropertyAccessExpression && kind(access) !== K_ElementAccessExpression || kind(expression(access)) === K_SuperKeyword) return id;
  const d = kind(n) === K_CallExpression ? calledMethod(w, n) : getterRead(w, n), cls = d ? parent(d) : d, owner = cls && isClassLike(cls) ? symbolOfDeclaration(c, cls) : 0 as Sym;
  if (!owner) return id;
  const result = unionMembers(returnType(c, signatureOf(c, d))), receivers = nonNullish(typeAt(c, expression(access)));
  if (!result.some((m) => isThisType(m)) || !result.every((m) => isThisType(m) || (typeFlags(m) & (TF_Null | TF_Undefined)) !== 0) || receivers.length !== 1) return id;
  const only = receivers[0]!, r = typeFlags(only) & TF_TypeParameter ? baseConstraint(c, only) : only;
  if (!r || !(typeFlags(r) & TF_Object) || typeSymbol(refTarget(r)) === owner) return id;
  const base = inheritedFrom(w, r, owner, 0);
  if (!base) return id;
  const parts = u.within(n, () => result.map((m) => w.types.of(isThisType(m) ? base : m))), outer = u.seg.typeOf(id);
  u.seg.setType(id, parts.length > 1 ? u.types.union(parts) : parts[0]!);
  return u.seg.node(TK_TYPE_ASSERT, 0, outer, id, ASSERT_AS, u.pos(n));
}
function calledMethod(w: Writer, n: Node): Node {
  const s = resolvedSignature(w.u.c, n), d = s ? signatureDeclaration(s) : 0 as Node;
  return d && kind(d) === K_MethodDeclaration ? d : 0 as Node;
}
function getterRead(w: Writer, n: Node): Node {
  const { c } = w.u;
  if (isWriteAccess(n)) return 0 as Node;
  let sym: Sym = 0 as Sym;
  if (kind(n) === K_PropertyAccessExpression) sym = symbolAt(c, nodeName(n));
  else {
    const receivers = nonNullish(typeAt(c, expression(n)));
    if (receivers.length === 1) sym = propertyOf(c, receivers[0]!, text(argumentExpression(n)));
  }
  return sym && symbolFlags(sym) & SF_GetAccessor ? declarations(sym).findLast((d) => kind(d) === K_GetAccessor) ?? 0 as Node : 0 as Node;
}
/** The base type that `owner` declares, as `t` inherits it; 0 when `t` does not derive from it */
function inheritedFrom(w: Writer, t: Type, owner: Sym, depth: number): Type {
  const of = refTarget(t);
  if (typeSymbol(of) === owner) return t;
  if (depth > 32 || !(objectFlags(of) & OF_ClassOrInterface)) return 0 as Type;
  for (const b of inheritedTypes(w.u.c, t)) {
    const found = inheritedFrom(w, b, owner, depth + 1);
    if (found) return found;
  }
  return 0 as Type;
}

// ---- yield

const ITERATORS: ReadonlySet<string> = new Set(["Generator", "AsyncGenerator", "Iterator", "AsyncIterator", "IterableIterator", "AsyncIterableIterator", "IteratorObject", "AsyncIteratorObject"]);
function yields(w: Writer, n: Node): number {
  const { u } = w, delegates = asteriskOfYield(n) !== 0, value = expression(n) ? expr(w, expression(n)) : 0, t = typeAt(u.c, n);
  // The checker gives a `yield` whose result is not used the type `any`; its value is what `next` receives.
  const next = t && typeFlags(t) & TF_Any && !delegates ? nextType(w, n) : 0 as Type;
  return u.seg.node(HK_YIELD, delegates ? FLAG_YIELD_DELEGATE : 0, next ? u.within(n, () => w.types.of(next)) : w.typeAt(n), value, 0, u.pos(n));
}
/** TNext of the generator around `n`: the third argument of its declared result; 0 without one */
function nextType(w: Writer, n: Node): Type {
  const { c } = w.u;
  let fn = parent(n);
  while (fn && kind(fn) !== K_FunctionDeclaration && kind(fn) !== K_FunctionExpression && kind(fn) !== K_MethodDeclaration) fn = parent(fn);
  const t = fn ? returnType(c, signatureOf(c, fn)) : 0 as Type;
  if (!t || !(objectFlags(t) & OF_Reference) || !typeSymbol(typeTarget(t)) || !ITERATORS.has(symbolName(typeSymbol(typeTarget(t))))) return 0 as Type;
  return typeArgumentsOf(c, t)[2] ?? 0 as Type;
}
