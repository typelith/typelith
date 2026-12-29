// The module that the subset rules look at, their reports, and the questions that several rule families ask.
import {
  assignedType, declarations, end, expression, extendsElement, fileName, fileOf, heritageClause, heritageTypes, indexTypeOf, initializer, isArrayType, isDeclarationFile, isFunctionLike, isTuple, kind, left,
  nodeName, numberType, operator, parent, propertiesOf, propertyOf, right, sameClass, signatureCount, stringType, symbolFlags, symbolName, text, tokenPos, typeAt, typeFlags, typeOfSymbol, typeSymbol,
  type Checker, type Node, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_ArrayLiteralExpression, K_AsExpression, K_BinaryExpression, K_ClassDeclaration, K_EqualsToken, K_ExtendsKeyword, K_ForInStatement, K_ForOfStatement, K_Identifier, K_InterfaceDeclaration, K_ModuleBlock,
  K_NonNullExpression, K_NumericLiteral, K_ObjectLiteralExpression, K_ParenthesizedExpression, K_PropertyAssignment, K_SatisfiesExpression, K_ShorthandPropertyAssignment, K_SourceFile, K_SpreadAssignment,
  K_SpreadElement, K_StringLiteral, K_TypeAssertionExpression, SF_Method, K_MethodDeclaration, K_MethodSignature, K_DeleteExpression, TF_Object,
} from "../flags.gen.ts";
import { fileKey, isClassLike, isClassType, isStdKey, refTarget, referenced, skipParens, unionMembers, type ModuleParams, type RawDiag } from "../nodes.ts";
import { ThisAnalysis, bodyUsesThis, isVisibleMethod } from "../this.ts";
import { forInitializer, isAssignmentTarget } from "../checker.gen.ts";
import { RULES, type RuleName } from "./rules.ts";

export const CALL = 0, CONSTRUCT = 1;

export class Subset {
  readonly c: Checker;
  readonly file: Node;
  readonly params: ModuleParams;
  /** A module of std or of the platform, or a file that begins with `// @lith-internals` */
  readonly inRuntime: boolean;
  readonly found: RawDiag[] = [];
  readonly receivers: ThisAnalysis;
  readonly merged = new Set<Sym>();
  readonly writers = new Map<Sym, boolean>();
  readonly sunk = new Set<Node>();
  private readonly keys = new Map<Node, string>();

  constructor(c: Checker, file: Node, params: ModuleParams, inRuntime: boolean) {
    this.c = c;
    this.file = file;
    this.params = params;
    this.inRuntime = inRuntime;
    this.receivers = new ThisAnalysis(c);
  }

  report(n: Node, rule: RuleName, extra = ""): void {
    const r = RULES[rule];
    this.reportCode(n, r.code, extra === "" ? r.message : `${r.message} (${extra})`);
  }
  reportCode(n: Node, code: string, message: string): void {
    this.found.push({ pos: tokenPos(n, this.file), end: end(n), code, message });
  }
  unsupported(n: Node, what: string): void {
    this.reportCode(n, "TSS8001", `unsupported construct: ${what}`);
  }

  /** The key of the module that a node is in */
  keyOf(n: Node): string {
    const file = fileOf(n);
    let key = this.keys.get(file);
    if (key === undefined) this.keys.set(file, key = fileKey(this.params, fileName(file)));
    return key;
  }

  /** Declared by the standard library: its lib files and its other declaration files. */
  isLibDecl(d: Node): boolean { return d !== 0 && isDeclarationFile(fileOf(d)) && isStdKey(this.keyOf(d)); }
  isLibSymbol(s: Sym): boolean { return s !== 0 && declarations(s).some((d) => this.isLibDecl(d)); }
  /** The symbol a node refers to; a shorthand `{ x }` names the value x, not the property. */
  sym(n: Node): Sym { return n ? referenced(this.c, n) : 0 as Sym; }

  /** Is `s` a member of one of these lib interfaces, classes or namespaces? */
  isLibMember(s: Sym, ...of: readonly string[]): boolean {
    return s !== 0 && declarations(s).some((d) => {
      const p = parent(d);
      if (!p || !this.isLibDecl(d)) return false;
      const holder = kind(p) === K_ModuleBlock ? parent(p) : kind(p) === K_InterfaceDeclaration || kind(p) === K_ClassDeclaration ? p : 0 as Node;
      return holder !== 0 && nodeName(holder) !== 0 && of.includes(text(nodeName(holder)));
    });
  }

  // ---- types

  isArrayOrTuple(t: Type): boolean { return isArrayType(this.c, t) || isTuple(t); }
  callable(t: Type): boolean { return signatureCount(this.c, t, CALL) > 0; }
  constructible(t: Type): boolean { return signatureCount(this.c, t, CONSTRUCT) > 0; }
  isPlainObject(t: Type): boolean { return (typeFlags(t) & TF_Object) !== 0 && !isClassType(t) && !this.isArrayOrTuple(t) && !this.callable(t) && !this.constructible(t); }
  indexType(t: Type): Type { return indexTypeOf(this.c, t, stringType(this.c)) || indexTypeOf(this.c, t, numberType(this.c)); }
  /** The type of the values of a dictionary, an object type that is only an index signature. */
  dictionaryValue(t: Type): Type {
    if (!t || !(typeFlags(t) & TF_Object) || this.isArrayOrTuple(t) || propertiesOf(this.c, t).length !== 0 || this.callable(t)) return 0 as Type;
    return this.indexType(t);
  }
  classSymbol(t: Type): Sym { return isClassType(t) ? typeSymbol(refTarget(t)) : 0 as Sym; }
  assignableToAny(source: Type, targets: readonly Type[]): boolean { return targets.some((t) => isAssignableTo(this.c, source, t)); }

  /** Does the class of `source` extend (by declared `extends`, transitively) the class of `target`? */
  isSubclass(source: Type, target: Type): boolean {
    const wanted = this.classSymbol(target), seen = new Set<Sym>();
    const visit = (t: Type): boolean => {
      const s = this.classSymbol(t);
      if (!s) return false;
      if (sameClass(this.c, s, wanted)) return true;
      if (seen.has(s)) return false;
      seen.add(s);
      return declarations(s).some((d) => {
        const ext = isClassLike(d) ? heritageClause(d, K_ExtendsKeyword) : 0 as Node;
        return ext !== 0 && heritageTypes(ext).some((b) => visit(typeAt(this.c, b)));
      });
    };
    return wanted !== 0 && visit(source);
  }

  /** The value that an assignment pattern receives, before its default is applied; 0 when `n` is no pattern. */
  patternSource(n: Node): Type {
    const p = parent(n);
    if (!p) return 0 as Type;
    switch (kind(p)) {
      case K_BinaryExpression: {
        if (left(p) !== n || operator(p) !== K_EqualsToken) return 0 as Type;
        const q = parent(p);
        return q && (kind(q) === K_PropertyAssignment || kind(q) === K_ArrayLiteralExpression) ? this.patternSource(p) : typeAt(this.c, right(p));
      }
      case K_PropertyAssignment: {
        if (initializer(p) !== n || kind(parent(p)) !== K_ObjectLiteralExpression) return 0 as Type;
        const from = this.patternSource(parent(p));
        if (!from) return from;
        const value = this.dictionaryValue(from), name = nodeName(p);
        if (value) return value;
        if (kind(name) !== K_Identifier && kind(name) !== K_StringLiteral && kind(name) !== K_NumericLiteral) return 0 as Type;
        const prop = propertyOf(this.c, from, text(name));
        return prop ? typeOfSymbol(this.c, prop) : 0 as Type;
      }
      case K_ArrayLiteralExpression:
        // The numeric index type would include brands that belong to other elements of a tuple.
        return this.patternSource(p) ? assignedType(this.c, n) : 0 as Type;
      default: return 0 as Type;
    }
  }

  /** A method whose value requires a receiver: its body uses `this` / `super`, or is not visible here. */
  isEscapingMethod(s: Sym): boolean {
    return isMethod(s) && declarations(s).some((d) => !isVisibleMethod(d) || bodyUsesThis(this.c, d));
  }
}
import { isAssignable as isAssignableTo } from "../checker.gen.ts";

export const isMethod = (s: Sym): boolean =>
  s !== 0 && (symbolFlags(s) & SF_Method) !== 0 && declarations(s).some((d) => kind(d) === K_MethodDeclaration || kind(d) === K_MethodSignature);

/** Parentheses and the type-only wrappers (`as`, `!`, `satisfies`, `<T>e`) removed. */
export function stripTypeOnly(of: Node): Node {
  let n = skipParens(of);
  while (n) {
    const k = kind(n);
    if (k !== K_AsExpression && k !== K_NonNullExpression && k !== K_SatisfiesExpression && k !== K_TypeAssertionExpression) break;
    n = skipParens(expression(n));
  }
  return n;
}
/** `n` with the parentheses around it. */
export function outermost(n: Node): Node {
  while (parent(n) && kind(parent(n)) === K_ParenthesizedExpression) n = parent(n);
  return n;
}
/** The nearest enclosing function-like node, or the source file. */
export function functionScope(n: Node): Node {
  let p = parent(n);
  while (p && !isFunctionLike(p) && kind(p) !== K_SourceFile) p = parent(p);
  return p;
}
/** Also a pattern and the head of a `for-in` / `for-of`. */
export function isWriteTarget(e: Node): boolean {
  const top = outermost(e), p = parent(top);
  return p !== 0 && (kind(p) === K_DeleteExpression || isAssignmentTarget(top));
}
/** An array or object literal that is (part of) the target of a destructuring assignment. */
export function isAssignmentPattern(of: Node): boolean {
  for (let n = of; ;) {
    const p = parent(n);
    if (!p) return false;
    switch (kind(p)) {
      case K_ParenthesizedExpression: case K_ArrayLiteralExpression: case K_SpreadElement: case K_SpreadAssignment: case K_ShorthandPropertyAssignment: case K_ObjectLiteralExpression: n = p; continue;
      case K_PropertyAssignment:
        if (initializer(p) !== n) return false;
        n = parent(p);
        continue;
      case K_BinaryExpression: return operator(p) === K_EqualsToken && left(p) === n;
      case K_ForOfStatement: case K_ForInStatement: return forInitializer(p) === n;
      default: return false;
    }
  }
}
export const extendsExpression = (cls: Node): Node => extendsElement(cls) ? expression(extendsElement(cls)) : 0 as Node;
export const includesAny = (t: Type, flags: number): boolean => unionMembers(t).some((m) => (typeFlags(m) & flags) !== 0);
export { symbolName };
