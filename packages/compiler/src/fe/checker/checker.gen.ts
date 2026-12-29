// AUTO-GENERATED from tools/wire/checker-gen.mjs and crates/lith-checker/api.txt; do not edit.
// Handles into the arena of the checker in this process; 0 is none. A handle of one kind is not one of another.
import * as q from "lith:native:checker";

declare const NODE: unique symbol, TYPE: unique symbol, SYM: unique symbol, SIG: unique symbol, INDEX: unique symbol, FLOW: unique symbol, CHECKER: unique symbol;
export type Node = number & { readonly [NODE]: true };
export type Type = number & { readonly [TYPE]: true };
export type Sym = number & { readonly [SYM]: true };
export type Sig = number & { readonly [SIG]: true };
export type Index = number & { readonly [INDEX]: true };
export type Flow = number & { readonly [FLOW]: true };
/** A checker that this thread holds. */
export type Checker = number & { readonly [CHECKER]: true };

export const parent = (n: Node): Node => q.parent(n) as Node;
export const kind = (n: Node): number => q.kind(n);
export const nodeFlags = (n: Node): number => q.nodeFlags(n);
export const pos = (n: Node): number => q.pos(n);
export const end = (n: Node): number => q.end(n);
export const nodeName = (n: Node): Node => q.nodeName(n) as Node;
export const expression = (n: Node): Node => q.expression(n) as Node;
export const initializer = (n: Node): Node => q.initializer(n) as Node;
export const typeNode = (n: Node): Node => q.typeNode(n) as Node;
export const body = (n: Node): Node => q.body(n) as Node;
export const nodeSymbol = (n: Node): Sym => q.nodeSymbol(n) as Sym;
export const left = (n: Node): Node => q.left(n) as Node;
export const right = (n: Node): Node => q.right(n) as Node;
export const operatorToken = (n: Node): Node => q.operatorToken(n) as Node;
export const operator = (n: Node): number => q.operator(n);
export const postfixToken = (n: Node): Node => q.postfixToken(n) as Node;
export const exclamationToken = (n: Node): Node => q.exclamationToken(n) as Node;
export const asteriskOfYield = (n: Node): Node => q.asteriskOfYield(n) as Node;
export const shorthandDefault = (n: Node): Node => q.shorthandDefault(n) as Node;
export const typeName = (n: Node): Node => q.typeName(n) as Node;
export const mappedParameter = (n: Node): Node => q.mappedParameter(n) as Node;
export const constraintNode = (n: Node): Node => q.constraintNode(n) as Node;
export const argumentExpression = (n: Node): Node => q.argumentExpression(n) as Node;
export const condition = (n: Node): Node => q.condition(n) as Node;
export const whenTrue = (n: Node): Node => q.whenTrue(n) as Node;
export const whenFalse = (n: Node): Node => q.whenFalse(n) as Node;
export const awaitModifier = (n: Node): Node => q.awaitModifier(n) as Node;
export const forInitializer = (n: Node): Node => q.forInitializer(n) as Node;
export const exportModule = (n: Node): Node => q.exportModule(n) as Node;
export const exportClause = (n: Node): Node => q.exportClause(n) as Node;
export const exportTypeOnly = (n: Node): boolean => q.exportTypeOnly(n) !== 0;
export const exportSpecifierTypeOnly = (n: Node): boolean => q.exportSpecifierTypeOnly(n) !== 0;
export const bindingKey = (n: Node): Node => q.bindingKey(n) as Node;
export const bindingRest = (n: Node): Node => q.bindingRest(n) as Node;
export const prefixOperator = (n: Node): number => q.prefixOperator(n);
export const prefixOperand = (n: Node): Node => q.prefixOperand(n) as Node;
export const tag = (n: Node): Node => q.tag(n) as Node;
export const heritageToken = (n: Node): number => q.heritageToken(n);
export const caseBlock = (n: Node): Node => q.caseBlock(n) as Node;
export const metaKeyword = (n: Node): number => q.metaKeyword(n);
export const declarationList = (n: Node): Node => q.declarationList(n) as Node;
export function argumentsOf(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.argumentsOfCount(n); i < count; i++) out.push(q.argumentsOfAt(n, i) as Node);
  return out;
}
export function typeArguments(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.typeArgumentsCount(n); i < count; i++) out.push(q.typeArgumentsAt(n, i) as Node);
  return out;
}
export function typeParameters(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.typeParametersCount(n); i < count; i++) out.push(q.typeParametersAt(n, i) as Node);
  return out;
}
export function parameters(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.parametersCount(n); i < count; i++) out.push(q.parametersAt(n, i) as Node);
  return out;
}
export function properties(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.propertiesCount(n); i < count; i++) out.push(q.propertiesAt(n, i) as Node);
  return out;
}
export function elements(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.elementsCount(n); i < count; i++) out.push(q.elementsAt(n, i) as Node);
  return out;
}
export function statements(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.statementsCount(n); i < count; i++) out.push(q.statementsAt(n, i) as Node);
  return out;
}
export function clauses(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.clausesCount(n); i < count; i++) out.push(q.clausesAt(n, i) as Node);
  return out;
}
export function heritageTypes(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.heritageTypesCount(n); i < count; i++) out.push(q.heritageTypesAt(n, i) as Node);
  return out;
}
export function templateSpans(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.templateSpansCount(n); i < count; i++) out.push(q.templateSpansAt(n, i) as Node);
  return out;
}
export function declarationsOf(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.declarationsOfCount(n); i < count; i++) out.push(q.declarationsOfAt(n, i) as Node);
  return out;
}
export const text = (n: Node): string => q.text(n);
export const fileOf = (n: Node): Node => q.fileOf(n) as Node;
export const isExpression = (n: Node): boolean => q.isExpression(n) !== 0;
export const isParameterProperty = (n: Node, parent: Node): boolean => q.isParameterProperty(n, parent) !== 0;
export const hasModifier = (n: Node, flags: number): boolean => q.hasModifier(n, flags) !== 0;
export const hasStaticModifier = (n: Node): boolean => q.hasStaticModifier(n) !== 0;
export const isFunctionLike = (n: Node): boolean => q.isFunctionLike(n) !== 0;
export const heritageClause = (n: Node, token: number): Node => q.heritageClause(n, token) as Node;
export const extendsElement = (n: Node): Node => q.extendsElement(n) as Node;
export const isPartOfTypeNode = (n: Node): boolean => q.isPartOfTypeNode(n) !== 0;
export const isPartOfTypeQuery = (n: Node): boolean => q.isPartOfTypeQuery(n) !== 0;
export const combinedNodeFlags = (n: Node): number => q.combinedNodeFlags(n);
export const isTypeOnlyImport = (n: Node): boolean => q.isTypeOnlyImport(n) !== 0;
export const assignmentTarget = (n: Node): Node => q.assignmentTarget(n) as Node;
export const isAssignmentTarget = (n: Node): boolean => q.isAssignmentTarget(n) !== 0;
export const isWriteAccess = (n: Node): boolean => q.isWriteAccess(n) !== 0;
export const isOptionalChain = (n: Node): boolean => q.isOptionalChain(n) !== 0;
export const thisContainer = (n: Node): Node => q.thisContainer(n) as Node;
export const tokenPos = (n: Node, file: Node): number => q.tokenPos(n, file);
export const fileName = (file: Node): string => q.fileName(file);
export const isDeclarationFile = (file: Node): boolean => q.isDeclarationFile(file) !== 0;
export const symbolName = (s: Sym): string => q.symbolName(s);
export const symbolFlags = (s: Sym): number => q.symbolFlags(s);
export const valueDeclaration = (s: Sym): Node => q.valueDeclaration(s) as Node;
export function declarations(s: Sym): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.declarationsCount(s); i < count; i++) out.push(q.declarationsAt(s, i) as Node);
  return out;
}
export const typeFlags = (t: Type): number => q.typeFlags(t);
export const objectFlags = (t: Type): number => q.objectFlags(t);
export const typeTarget = (t: Type): Type => q.typeTarget(t) as Type;
export const typeSymbol = (t: Type): Sym => q.typeSymbol(t) as Sym;
export function typeMembers(t: Type): Type[] {
  const out: Type[] = [];
  for (let i = 0, count = q.typeMembersCount(t); i < count; i++) out.push(q.typeMembersAt(t, i) as Type);
  return out;
}
export const tupleElementCount = (t: Type): number => q.tupleElementCount(t);
export const tupleElementFlags = (t: Type, i: number): number => q.tupleElementFlags(t, i);
export const isTuple = (t: Type): boolean => q.isTuple(t) !== 0;
export const isThisType = (t: Type): boolean => q.isThisType(t) !== 0;
export const literalText = (t: Type): string => q.literalText(t);
export const indexKeyType = (i: Index): Type => q.indexKeyType(i) as Type;
export const indexValueType = (i: Index): Type => q.indexValueType(i) as Type;
export const indexIsReadonly = (i: Index): boolean => q.indexIsReadonly(i) !== 0;
export function signatureParameters(s: Sig): Sym[] {
  const out: Sym[] = [];
  for (let i = 0, count = q.signatureParametersCount(s); i < count; i++) out.push(q.signatureParametersAt(s, i) as Sym);
  return out;
}
export const hasRestParameter = (s: Sig): boolean => q.hasRestParameter(s) !== 0;
export const minArgumentCount = (s: Sig): number => q.minArgumentCount(s);
export const thisParameter = (s: Sig): Sym => q.thisParameter(s) as Sym;
export const signatureDeclaration = (s: Sig): Node => q.signatureDeclaration(s) as Node;
export const signatureFlags = (s: Sig): number => q.signatureFlags(s);
export const typeAt = (c: Checker, n: Node): Type => q.typeAt(c, n) as Type;
export const typeFromNode = (c: Checker, n: Node): Type => q.typeFromNode(c, n) as Type;
export const contextualType = (c: Checker, n: Node): Type => q.contextualType(c, n) as Type;
export const symbolAt = (c: Checker, n: Node): Sym => q.symbolAt(c, n) as Sym;
export const shorthandValue = (c: Checker, n: Node): Sym => q.shorthandValue(c, n) as Sym;
export const symbolOfDeclaration = (c: Checker, n: Node): Sym => q.symbolOfDeclaration(c, n) as Sym;
export const aliased = (c: Checker, s: Sym): Sym => q.aliased(c, s) as Sym;
export const typeOfSymbol = (c: Checker, s: Sym): Type => q.typeOfSymbol(c, s) as Type;
export const exportLocalTarget = (c: Checker, n: Node): Sym => q.exportLocalTarget(c, n) as Sym;
export const isReadonlySymbol = (c: Checker, s: Sym): boolean => q.isReadonlySymbol(c, s) !== 0;
export const resolvedSignature = (c: Checker, n: Node): Sig => q.resolvedSignature(c, n) as Sig;
export const returnType = (c: Checker, s: Sig): Type => q.returnType(c, s) as Type;
export const signatureCount = (c: Checker, t: Type, kind: number): number => q.signatureCount(c, t, kind);
export function signaturesOf(c: Checker, t: Type, kind: number): Sig[] {
  const out: Sig[] = [];
  for (let i = 0, n = q.signaturesOf(c, t, kind); i < n; i++) out.push(q.outAt(c, i) as Sig);
  return out;
}
export const hasSignatures = (c: Checker, t: Type): boolean => q.hasSignatures(c, t) !== 0;
export function propertiesOf(c: Checker, t: Type): Sym[] {
  const out: Sym[] = [];
  for (let i = 0, n = q.propertiesOf(c, t); i < n; i++) out.push(q.outAt(c, i) as Sym);
  return out;
}
export const propertyOf = (c: Checker, t: Type, name: string): Sym => q.propertyOf(c, t, name) as Sym;
export function indexInfosOf(c: Checker, t: Type): Index[] {
  const out: Index[] = [];
  for (let i = 0, n = q.indexInfosOf(c, t); i < n; i++) out.push(q.outAt(c, i) as Index);
  return out;
}
export const indexTypeOf = (c: Checker, t: Type, key: Type): Type => q.indexTypeOf(c, t, key) as Type;
export function typeArgumentsOf(c: Checker, t: Type): Type[] {
  const out: Type[] = [];
  for (let i = 0, n = q.typeArgumentsOf(c, t); i < n; i++) out.push(q.outAt(c, i) as Type);
  return out;
}
export function baseTypesOf(c: Checker, t: Type): Type[] {
  const out: Type[] = [];
  for (let i = 0, n = q.baseTypesOf(c, t); i < n; i++) out.push(q.outAt(c, i) as Type);
  return out;
}
export function exportsOf(c: Checker, s: Sym): Sym[] {
  const out: Sym[] = [];
  for (let i = 0, n = q.exportsOf(c, s); i < n; i++) out.push(q.outAt(c, i) as Sym);
  return out;
}
export const baseConstraint = (c: Checker, t: Type): Type => q.baseConstraint(c, t) as Type;
export const apparentType = (c: Checker, t: Type): Type => q.apparentType(c, t) as Type;
export const reducedType = (c: Checker, t: Type): Type => q.reducedType(c, t) as Type;
export const nonNullable = (c: Checker, t: Type): Type => q.nonNullable(c, t) as Type;
export const baseOfLiteral = (c: Checker, t: Type): Type => q.baseOfLiteral(c, t) as Type;
export const isAssignable = (c: Checker, source: Type, target: Type): boolean => q.isAssignable(c, source, target) !== 0;
export const isArrayType = (c: Checker, t: Type): boolean => q.isArrayType(c, t) !== 0;
export const stringType = (c: Checker): Type => q.stringType(c) as Type;
export const numberType = (c: Checker): Type => q.numberType(c) as Type;
export const booleanType = (c: Checker): Type => q.booleanType(c) as Type;
export const bigintType = (c: Checker): Type => q.bigintType(c) as Type;
export const undefinedType = (c: Checker): Type => q.undefinedType(c) as Type;
export const typeText = (c: Checker, t: Type): string => q.typeText(c, t);
export const symbolText = (c: Checker, s: Sym): string => q.symbolText(c, s);
export const assignedType = (c: Checker, target: Node): Type => q.assignedType(c, target) as Type;
export const erasedSignature = (c: Checker, s: Sig): Sig => q.erasedSignature(c, s) as Sig;
export const sameClass = (c: Checker, a: Sym, b: Sym): boolean => q.sameClass(c, a, b) !== 0;
export const immediateAliased = (c: Checker, s: Sym): Sym => q.immediateAliased(c, s) as Sym;
export const importModule = (n: Node): Node => q.importModule(n) as Node;
export const specifierKey = (n: Node): Node => q.specifierKey(n) as Node;
export function members(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.membersCount(n); i < count; i++) out.push(q.membersAt(n, i) as Node);
  return out;
}
export function modifiers(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.modifiersCount(n); i < count; i++) out.push(q.modifiersAt(n, i) as Node);
  return out;
}
export const modifierFlags = (n: Node): number => q.modifierFlags(n);
export const questionToken = (n: Node): Node => q.questionToken(n) as Node;
export const isEntityName = (n: Node): boolean => q.isEntityName(n) !== 0;
export const symbolParent = (s: Sym): Sym => q.symbolParent(s) as Sym;
export const tupleLabel = (t: Type, i: number): Node => q.tupleLabel(t, i) as Node;
export const isReadonlyTuple = (t: Type): boolean => q.isReadonlyTuple(t) !== 0;
export const accessObject = (t: Type): Type => q.accessObject(t) as Type;
export const accessKey = (t: Type): Type => q.accessKey(t) as Type;
export function ownerTypeParameters(t: Type): Type[] {
  const out: Type[] = [];
  for (let i = 0, count = q.ownerTypeParametersCount(t); i < count; i++) out.push(q.ownerTypeParametersAt(t, i) as Type);
  return out;
}
export function signatureTypeParameters(s: Sig): Type[] {
  const out: Type[] = [];
  for (let i = 0, count = q.signatureTypeParametersCount(s); i < count; i++) out.push(q.signatureTypeParametersAt(s, i) as Type);
  return out;
}
export const signatureTarget = (s: Sig): Sig => q.signatureTarget(s) as Sig;
export const declaredType = (c: Checker, s: Sym): Type => q.declaredType(c, s) as Type;
export const exportSymbol = (c: Checker, s: Sym): Sym => q.exportSymbol(c, s) as Sym;
export const signatureOf = (c: Checker, n: Node): Sig => q.signatureOf(c, n) as Sig;
export const writtenReturnType = (c: Checker, s: Sig): Type => q.writtenReturnType(c, s) as Type;
export const constraintOf = (c: Checker, t: Type): Type => q.constraintOf(c, t) as Type;
export const defaultOf = (c: Checker, t: Type): Type => q.defaultOf(c, t) as Type;
export const awaitedOperand = (c: Checker, t: Type): Type => q.awaitedOperand(c, t) as Type;
export const noInferOperand = (c: Checker, t: Type): Type => q.noInferOperand(c, t) as Type;
export const deferredOfThis = (c: Checker, t: Type): Type => q.deferredOfThis(c, t) as Type;
export const isGenericMapped = (c: Checker, t: Type): boolean => q.isGenericMapped(c, t) !== 0;
export function inheritedTypes(c: Checker, t: Type): Type[] {
  const out: Type[] = [];
  for (let i = 0, n = q.inheritedTypes(c, t); i < n; i++) out.push(q.outAt(c, i) as Type);
  return out;
}
export const flowStorageType = (c: Checker, s: Sym): Type => q.flowStorageType(c, s) as Type;
export const placeType = (c: Checker, n: Node): Type => q.placeType(c, n) as Type;
export const readSymbol = (c: Checker, n: Node): Sym => q.readSymbol(c, n) as Sym;
export const memberTypeOf = (c: Checker, t: Type, key: string): Type => q.memberTypeOf(c, t, key) as Type;
export const unionOf = (c: Checker, a: Type, b: Type): Type => q.unionOf(c, a, b) as Type;
export const awaitedType = (c: Checker, t: Type): Type => q.awaitedType(c, t) as Type;
export const isUndefinedSymbol = (c: Checker, s: Sym): boolean => q.isUndefinedSymbol(c, s) !== 0;
export const isUnassignedLet = (c: Checker, d: Node): boolean => q.isUnassignedLet(c, d) !== 0;
export const isWriteOnly = (n: Node): boolean => q.isWriteOnly(n) !== 0;
export const isOutermostChain = (n: Node): boolean => q.isOutermostChain(n) !== 0;
export const flowOf = (n: Node): Flow => q.flowOf(n) as Flow;
export const flowFlags = (f: Flow): number => q.flowFlags(f);
export const flowNode = (f: Flow): Node => q.flowNode(f) as Node;
export const flowAntecedent = (f: Flow): Flow => q.flowAntecedent(f) as Flow;
export const questionDot = (n: Node): Node => q.questionDot(n) as Node;
export const templateHead = (n: Node): Node => q.templateHead(n) as Node;
export const spanLiteral = (n: Node): Node => q.spanLiteral(n) as Node;
export const isInvalidEscape = (n: Node): boolean => q.isInvalidEscape(n) !== 0;
export const rawText = (n: Node): string => q.rawText(n);
export const templateOf = (n: Node): Node => q.templateOf(n) as Node;
export const containingClass = (n: Node): Node => q.containingClass(n) as Node;
export const functionFlags = (n: Node): number => q.functionFlags(n);
export const forOfElementType = (c: Checker, n: Node): Type => q.forOfElementType(c, n) as Type;
export const exportExpressionType = (c: Checker, n: Node): Type => q.exportExpressionType(c, n) as Type;
export const restToken = (n: Node): Node => q.restToken(n) as Node;
export const localSymbol = (n: Node, name: string): Sym => q.localSymbol(n, name) as Sym;
export const thenStatement = (n: Node): Node => q.thenStatement(n) as Node;
export const elseStatement = (n: Node): Node => q.elseStatement(n) as Node;
export const statementOf = (n: Node): Node => q.statementOf(n) as Node;
export const forCondition = (n: Node): Node => q.forCondition(n) as Node;
export const forIncrementor = (n: Node): Node => q.forIncrementor(n) as Node;
export const labelOf = (n: Node): Node => q.labelOf(n) as Node;
export const tryBlock = (n: Node): Node => q.tryBlock(n) as Node;
export const catchClause = (n: Node): Node => q.catchClause(n) as Node;
export const finallyBlock = (n: Node): Node => q.finallyBlock(n) as Node;
export const variableOf = (n: Node): Node => q.variableOf(n) as Node;
export const blockOf = (n: Node): Node => q.blockOf(n) as Node;
export const staticBlock = (n: Node): Node => q.staticBlock(n) as Node;
export const isExportEquals = (n: Node): boolean => q.isExportEquals(n) !== 0;
export const importClause = (n: Node): Node => q.importClause(n) as Node;
export const namedBindings = (n: Node): Node => q.namedBindings(n) as Node;
export const isSuperCall = (n: Node): boolean => q.isSuperCall(n) !== 0;
export const jsxOpening = (n: Node): Node => q.jsxOpening(n) as Node;
export const jsxTag = (n: Node): Node => q.jsxTag(n) as Node;
export const jsxAttributes = (n: Node): Node => q.jsxAttributes(n) as Node;
export const restOfJsx = (n: Node): Node => q.restOfJsx(n) as Node;
export function jsxChildren(n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.jsxChildrenCount(n); i < count; i++) out.push(q.jsxChildrenAt(n, i) as Node);
  return out;
}
export const isDeclaration = (n: Node): boolean => q.isDeclaration(n) !== 0;
export const isDeclarationName = (n: Node): boolean => q.isDeclarationName(n) !== 0;
export const isClassElement = (n: Node): boolean => q.isClassElement(n) !== 0;
export const isFunctionDeclarationLike = (n: Node): boolean => q.isFunctionDeclarationLike(n) !== 0;
export const combinedModifierFlags = (n: Node): number => q.combinedModifierFlags(n);
export const importTypeArgument = (n: Node): Node => q.importTypeArgument(n) as Node;
export const aliasSymbol = (t: Type): Sym => q.aliasSymbol(t) as Sym;
export const isInstantiated = (t: Type): boolean => q.isInstantiated(t) !== 0;
export const isTypeOnlyAlias = (c: Checker, s: Sym): boolean => q.isTypeOnlyAlias(c, s) !== 0;
export const withUndefined = (c: Checker, t: Type): Type => q.withUndefined(c, t) as Type;
