// Stable names: the names of members, and the paths of declarations.
//
// The path of a declaration below the top level of a module comes from one walk of its file in source order, so that it depends on the text
// of the file alone, never on who asks first. It is the path of the enclosing declaration, a dot and the name ("outer.inner", "C.m.helper",
// "outer.Local.m"), or "$local.<name>" when the nearest function around is a value (an arrow function, a function expression, a method of an
// object literal) or for a class expression at module level. A class expression has its own name, else that of the variable of the const
// alias that it initializes, else "$class"; a function value is "$fn"; an object literal that is a class (literal-class.ts) is "$obj", and its
// accessors and `this` methods are named as members of a class. "$<n>" keeps paths unique in the file.
import {
  baseTypesOf, body, declarations, declaredType, end, expression, fileOf, hasModifier, heritageClause, initializer, kind, left, members, modifierFlags, modifiers, nodeFlags, nodeName, operator, parent, pos,
  prefixOperand, properties, propertiesOf, propertyOf, right, shorthandDefault, symbolAt, symbolFlags, symbolName, symbolParent, templateSpans, text, typeAt, typeNode, typeOfSymbol, typeSymbol, valueDeclaration, type Node, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_AmpersandAmpersandEqualsToken, K_ArrowFunction, K_AsExpression, K_BarBarEqualsToken, K_BinaryExpression, K_BindingElement, K_Block, K_ClassDeclaration, K_ClassExpression, K_ClassStaticBlockDeclaration, K_ComputedPropertyName,
  K_Constructor, K_Decorator, K_EnumDeclaration, K_EqualsToken, K_ExportAssignment, K_ExtendsKeyword, K_FalseKeyword, K_FunctionDeclaration, K_FunctionExpression, K_GetAccessor, K_Identifier, K_InterfaceDeclaration, K_MethodDeclaration,
  K_MethodSignature, K_ModuleBlock, K_ModuleDeclaration, K_NoSubstitutionTemplateLiteral, K_NonNullExpression, K_NullKeyword, K_NumericLiteral, K_ObjectLiteralExpression, K_Parameter, K_ParenthesizedExpression,
  K_PrefixUnaryExpression, K_PrivateIdentifier, K_PropertyAccessExpression, K_PropertyAssignment, K_PropertyDeclaration, K_PropertySignature, K_QuestionQuestionEqualsToken, K_SatisfiesExpression, K_SetAccessor,
  K_ShorthandPropertyAssignment, K_SourceFile, K_StringLiteral, K_TemplateExpression, K_TrueKeyword, K_TypeAliasDeclaration, K_TypeAssertionExpression, K_TypeLiteral, K_VariableDeclaration, K_VariableDeclarationList,
  K_VariableStatement, MF_Abstract, MF_Ambient, MF_Static, NF_Ambient, NF_Const, SF_EnumMember,
} from "../flags.gen.ts";
import { SYM_ASYNC_DISPOSE, SYM_ASYNC_ITERATOR, SYM_DISPOSE, SYM_ITERATOR, SYM_TO_PRIMITIVE, SYM_TO_STRING_TAG } from "../../../hir/types/type-tags.ts";
import { brandFieldName } from "../../../hir/tree/segment.ts";
import { INTERNAL_KEY_PREFIX, isReservedKey } from "../../../hir/ids.ts";
import { isLibraryMark } from "../decorators.ts";
import { INTERNAL_PREFIX, Tree, WELL_KNOWN_SYMBOLS, aliasedClass, isAmbientModule, isClassLike, isStdKey, literalKey, skipParens } from "../nodes.ts";
import { functionScope, outermost, stripTypeOnly } from "../subset/context.ts";
import { bodyUsesThis } from "../this.ts";
import type { Unit } from "./unit.ts";

/** A member with a well-known symbol as its key is named "@", this character and the name of the symbol. */
const SYMBOL_KEY = "@\x01";
const SYMBOL_CODES: ReadonlyMap<string, number> = new Map<string, number>([
  ["iterator", SYM_ITERATOR], ["asyncIterator", SYM_ASYNC_ITERATOR], ["dispose", SYM_DISPOSE], ["asyncDispose", SYM_ASYNC_DISPOSE], ["toPrimitive", SYM_TO_PRIMITIVE], ["toStringTag", SYM_TO_STRING_TAG],
]);
/** The name of a member and the code of the symbol that is its key, 0 for a string */
export interface MemberKey { readonly name: string; readonly symbol: number }

/** The declaration that a class expression initializes as a const alias; 0 without one */
export function aliasOf(cls: Node): Node {
  const d = kind(cls) === K_ClassExpression ? parent(outermost(cls)) : 0 as Node;
  return d && kind(d) === K_VariableDeclaration && aliasedClass(d) === cls ? d : 0 as Node;
}
/** A member of an object literal that needs the object as its receiver: an accessor, or a method that uses `this` */
export function needsObject(u: Unit, m: Node): boolean {
  switch (kind(m)) {
    case K_GetAccessor: case K_SetAccessor: return kind(parent(m)) === K_ObjectLiteralExpression;
    case K_MethodDeclaration: return kind(parent(m)) === K_ObjectLiteralExpression && bodyUsesThis(u.c, m);
    default: return false;
  }
}
/** The object literal is an instance of a class of its own. */
export const isLiteralClass = (u: Unit, literal: Node): boolean => properties(literal).some((p) => needsObject(u, p));

/**
 * The path of a member below that of its class. Static members are below "@static.", so that a static and an instance member of one name are
 * two declarations; a member whose name would read as the path of another kind ("constructor" as a computed key, "get$x") is below "@key.".
 */
export function memberPath(owner: string, name: string, isStatic: boolean): string {
  const clash = name === "constructor" && !isStatic || PREFIXES.some((p) => name.startsWith(p));
  return join(owner, clash ? "@key." + name : name, isStatic);
}
const PREFIXES: readonly string[] = ["get$", "set$", "@key.", "@static."];
export const getterPath = (owner: string, name: string, isStatic: boolean): string => join(owner, "get$" + name, isStatic);
export const setterPath = (owner: string, name: string, isStatic: boolean): string => join(owner, "set$" + name, isStatic);
export const superPath = (owner: string): string => owner + ".@super";
const join = (owner: string, name: string, isStatic: boolean): string => (owner === "" ? "" : owner + ".") + (isStatic ? "@static." : "") + name;

/** An object type that is the declared type of something with a name: its members are named through it (`declare const a: { set<T>(…) }`). */
function isNamedAnnotation(literal: Node): boolean {
  const p = parent(literal);
  if (typeNode(p) !== literal) return false;
  switch (kind(p)) {
    case K_VariableDeclaration: case K_PropertySignature: case K_PropertyDeclaration: case K_TypeAliasDeclaration: return nodeName(p) !== 0;
    default: return false;
  }
}
/** A statement of a file, or of the body of a namespace or an ambient module that only modules enclose */
function isAtModuleTop(n: Node): boolean {
  let p = parent(n);
  if (kind(p) !== K_SourceFile && kind(p) !== K_ModuleBlock) return false;
  while (p && (kind(p) === K_ModuleBlock || kind(p) === K_ModuleDeclaration)) p = parent(p);
  return p !== 0 && kind(p) === K_SourceFile;
}

export class Names {
  private readonly u: Unit;
  private readonly tables = new Map<Node, ReadonlyMap<Node, string>>();
  private readonly late = new Map<Node, ReadonlySet<Node>>();
  private readonly internal = new Map<Node, boolean>();

  constructor(u: Unit) { this.u = u; }

  // ---- members

  /** `Symbol.<name>` of a supported well-known symbol, `Symbol` being the global of the library */
  wellKnownSymbol(e: Node): string | undefined {
    const n = skipParens(e);
    if (kind(n) !== K_PropertyAccessExpression || kind(expression(n)) !== K_Identifier || text(expression(n)) !== "Symbol" || !WELL_KNOWN_SYMBOLS.has(text(nodeName(n)))) return undefined;
    const sym = symbolAt(this.u.c, expression(n)), d = sym ? declarations(sym)[0] : undefined;
    return d !== undefined && this.u.isDeclared(d) ? text(nodeName(n)) : undefined;
  }
  /** The files of std and of the platform write a well-known symbol as the string "@@<name>". */
  stringKey(name: string, at: Node = this.u.at): MemberKey {
    if (this.u.isUser && isReservedKey(name)) this.u.unsupported(at, `the property key ${JSON.stringify(name)}, whose first two characters mark keys of the compiler,`);
    const symbol = this.u.isUser || !name.startsWith("@@") ? undefined : SYMBOL_CODES.get(name.slice(2));
    return symbol === undefined ? { name, symbol: 0 } : { name: SYMBOL_KEY + name.slice(2), symbol };
  }
  /**
   * The member of a class is internal to the library: it has the mark `@internal`, is a field of a class that has it, or implements an
   * internal member of a base class. The class of a program that has a member of the same name declares another one.
   */
  isInternal(d: Node): boolean {
    const cls = parent(d);
    if (!cls || kind(cls) !== K_ClassDeclaration || !nodeName(d) || kind(nodeName(d)) !== K_Identifier || kind(d) !== K_PropertyDeclaration && kind(d) !== K_MethodDeclaration && kind(d) !== K_GetAccessor && kind(d) !== K_SetAccessor) return false;
    let known = this.internal.get(d);
    if (known === undefined) this.internal.set(d, known = isStdKey(this.u.keyOf(d)) && (this.isMarked(d) || kind(d) === K_PropertyDeclaration && this.isMarked(cls) || this.implementsInternal(d, cls)));
    return known;
  }
  private isMarked(n: Node): boolean { return modifiers(n).some((m) => kind(m) === K_Decorator && isLibraryMark(this.u.c, m, "internal")); }
  private implementsInternal(d: Node, cls: Node): boolean {
    const { c } = this.u, sym = this.u.symbolOf(cls);
    if (sym === 0) return false;
    const isStatic = (modifierFlags(d) & MF_Static) !== 0, name = text(nodeName(d));
    return baseTypesOf(c, declaredType(c, sym)).some((b) => {
      const base = typeSymbol(b), of = isStatic && base ? typeOfSymbol(c, base) : b, p = propertyOf(c, of, name);
      return p !== 0 && declarations(p).some((o) => o !== d && this.isInternal(o));
    });
  }
  /** The key of the property `sym` that is written `name`. `at` is where it is used: all of its declarations have to agree on what it is. */
  keyOf(sym: Sym, name: string, at: Node): string {
    const all = sym ? declarations(sym) : [], internal = all.filter((d) => this.isInternal(d)).length;
    if (internal === 0) return name;
    if (internal < all.length) this.u.unsupported(at, `the member ${name}, which is @internal in one type of the union and not in another`);
    return INTERNAL_KEY_PREFIX + name;
  }
  /** An assertion of the library must not turn an internal member into a public one of that name, which the object does not have. */
  checkAssertion(from: Type, to: Type, at: Node): void {
    if (this.u.isUser || !from || !to) return;
    for (const p of propertiesOf(this.u.c, to)) {
      const of = declarations(p).some((d) => this.isInternal(d)) ? 0 as Sym : propertyOf(this.u.c, from, symbolName(p));
      if (of && declarations(of).some((d) => this.isInternal(d))) this.u.unsupported(at, `an assertion to a type whose member ${symbolName(p)} is not @internal as it is in the value`);
    }
  }
  /** The name of a property of a type; undefined for another unique symbol as the key */
  propertyKey(p: Sym): MemberKey | undefined {
    const name = symbolName(p);
    if (declarations(p).some((d) => this.isInternal(d))) return { name: INTERNAL_KEY_PREFIX + name, symbol: 0 };
    if (!name.startsWith(INTERNAL_PREFIX + "@")) return this.stringKey(name);
    const symbol = name.slice(2).split("@", 1)[0]!, code = SYMBOL_CODES.get(symbol);
    return code === undefined ? undefined : { name: SYMBOL_KEY + symbol, symbol: code };
  }
  /** The name of the member that a declaration's name stands for; undefined for a computed key that is no constant */
  memberName(name: Node): string | undefined {
    if (!name) return undefined;
    switch (kind(name)) {
      case K_StringLiteral: case K_NoSubstitutionTemplateLiteral: return this.stringKey(text(name), name).name;
      case K_PrivateIdentifier: return this.privateName(name);
      case K_Identifier: return this.isInternal(parent(name)) ? INTERNAL_KEY_PREFIX + text(name) : text(name);
      case K_NumericLiteral: return String(Number(text(name)));
      case K_ComputedPropertyName: {
        const symbol = this.wellKnownSymbol(expression(name));
        return symbol !== undefined ? SYMBOL_KEY + symbol : this.constantKey(expression(name));
      }
      default: return undefined;
    }
  }
  /** The name of the member `o[key]` for a constant key; undefined for any other */
  elementKey(key: Node): string | undefined {
    const symbol = this.wellKnownSymbol(key);
    if (symbol !== undefined) return SYMBOL_KEY + symbol;
    return kind(key) === K_StringLiteral || kind(key) === K_NoSubstitutionTemplateLiteral ? this.stringKey(text(key), key).name : undefined;
  }
  /** The name that the literal type of a computed key fixes; undefined without one */
  constantKey(key: Node): string | undefined {
    const name = literalKey(typeAt(this.u.c, key));
    return name === undefined ? undefined : this.stringKey(name, key).name;
  }
  /** The `name` that a property name gives a function or class; "" for a computed key that is no constant */
  functionName(name: Node): string {
    if (kind(name) === K_StringLiteral || kind(name) === K_NoSubstitutionTemplateLiteral) return text(name);
    const symbol = kind(name) === K_ComputedPropertyName ? this.wellKnownSymbol(expression(name)) : undefined;
    return symbol !== undefined ? `[Symbol.${symbol}]` : kind(name) === K_Identifier ? text(name) : this.memberName(name) ?? "";
  }
  /** The `name` of a function or class expression: its own, else the one that its position gives it (NamedEvaluation); "" without one */
  evaluationName(n: Node): string {
    if (nodeName(n)) return this.functionName(nodeName(n));
    let e = n;
    for (let p = parent(e); p; p = parent(e)) {
      switch (kind(p)) {
        case K_ParenthesizedExpression: case K_AsExpression: case K_SatisfiesExpression: case K_NonNullExpression: case K_TypeAssertionExpression:
          e = p;
          continue;
        case K_VariableDeclaration: case K_Parameter: case K_BindingElement: return initializer(p) === e && kind(nodeName(p)) === K_Identifier ? this.functionName(nodeName(p)) : "";
        case K_PropertyAssignment: case K_PropertyDeclaration: return initializer(p) === e ? this.functionName(nodeName(p)) : "";
        case K_ShorthandPropertyAssignment: return shorthandDefault(p) === e ? text(nodeName(p)) : "";
        case K_BinaryExpression:
          if (right(p) !== e || kind(left(p)) !== K_Identifier) return "";
          switch (operator(p)) {
            case K_EqualsToken: case K_AmpersandAmpersandEqualsToken: case K_BarBarEqualsToken: case K_QuestionQuestionEqualsToken: return text(left(p));
            default: return "";
          }
        case K_ExportAssignment: return "default"; // `export =` is rejected
        default: return "";
      }
    }
    return "";
  }

  // ---- computed keys

  /** Evaluating the computed key does nothing that can be seen, whatever its type says. */
  isPlainKey(name: Node): boolean {
    const e = stripTypeOnly(expression(name));
    return kind(e) === K_TemplateExpression ? templateSpans(e).every((s) => this.isPlainValue(expression(s))) : this.isPlainValue(e);
  }
  isPlainValue(of: Node): boolean {
    const e = stripTypeOnly(of);
    switch (kind(e)) {
      case K_TrueKeyword: case K_FalseKeyword: case K_NullKeyword: case K_StringLiteral: case K_NumericLiteral: case K_NoSubstitutionTemplateLiteral: return true;
      case K_Identifier: return this.isInitializedConst(e);
      case K_PrefixUnaryExpression: return kind(skipParens(prefixOperand(e))) === K_NumericLiteral;
      case K_PropertyAccessExpression: { const sym = symbolAt(this.u.c, nodeName(e)); return sym !== 0 && (symbolFlags(sym) & SF_EnumMember) !== 0; }
      default: return false;
    }
  }
  /** Reading a const can throw before its initialization, also in a function that is declared later and called early. */
  private isInitializedConst(use: Node): boolean {
    const sym = symbolAt(this.u.c, use), all = sym ? declarations(sym) : [], d = all[0];
    if (d === undefined || all.length !== 1 || kind(d) !== K_VariableDeclaration || nodeFlags(d) & NF_Ambient) return false;
    const list = parent(d), statement = parent(list);
    if (kind(list) !== K_VariableDeclarationList || !(nodeFlags(list) & NF_Const) || kind(statement) !== K_VariableStatement || hasModifier(statement, MF_Ambient) || end(statement) > pos(use)) return false;
    const block = parent(statement);
    if (kind(block) !== K_Block && kind(block) !== K_SourceFile || functionScope(use) !== functionScope(d)) return false;
    for (let p = parent(use); p; p = parent(p)) if (p === block) return true;
    return false;
  }

  // ---- private members

  /**
   * The private members that some `#x in o` asks for and that can be observed before their definition: a field from a base constructor or an
   * initializer up to its own, a method or accessor from a base constructor. Only these get a hidden bit: a slot in every object and a
   * test at every access is too much for a read that is too early.
   */
  lateBrands(cls: Node): ReadonlySet<Node> {
    const known = this.late.get(cls);
    if (known !== undefined) return known;
    const late = new Set<Node>(), candidates = new Set<Node>();
    this.late.set(cls, late);
    const derived = heritageClause(cls, K_ExtendsKeyword) !== 0;
    let early = derived;
    for (const m of members(cls)) {
      if (modifierFlags(m) & (MF_Static | MF_Ambient | MF_Abstract)) continue;
      const k = kind(m), isPrivate = nodeName(m) !== 0 && kind(nodeName(m)) === K_PrivateIdentifier;
      if (k === K_MethodDeclaration || k === K_GetAccessor || k === K_SetAccessor) {
        if (derived && isPrivate) candidates.add(m);
      } else if (k === K_PropertyDeclaration) {
        early ||= initializer(m) !== 0 && !this.isPlainValue(initializer(m));
        if (early && isPrivate) candidates.add(m);
      }
    }
    if (candidates.size === 0) return late;
    const all = new Tree(cls);
    for (let i = 0; i < all.count; i++) {
      const n = all.node(i);
      if (all.kind(i) === K_PrivateIdentifier && kind(parent(n)) === K_BinaryExpression) {
        const sym = symbolAt(this.u.c, n), d = sym ? valueDeclaration(sym) : 0 as Node;
        if (candidates.has(d)) late.add(d);
      }
    }
    return late;
  }
  /** `#x` and the string key "#x" are two members: the private one gets another name when the class has both. */
  private privateName(name: Node): string {
    const c = this.u.c, sym = symbolAt(c, name), owner = sym ? symbolParent(sym) : 0 as Sym;
    let key = text(name);
    if (!owner) return key;
    const first = declarations(sym)[0], of: Type = first !== undefined && modifierFlags(first) & MF_Static ? typeOfSymbol(c, owner) : declaredType(c, owner);
    const d = valueDeclaration(sym), marked = d !== 0 && this.lateBrands(parent(d)).has(d);
    while (propertyOf(c, of, key) || marked && propertyOf(c, of, brandFieldName(key))) key += "#";
    return key;
  }

  // ---- paths

  /** The part of a path that a class member adds; undefined for a computed name that is no constant */
  private memberSegment(m: Node): string | undefined {
    if (kind(m) === K_Constructor) return "constructor";
    const name = this.memberName(nodeName(m)), isStatic = isClassLike(parent(m)) && (modifierFlags(m) & MF_Static) !== 0;
    if (name === undefined) return undefined;
    return kind(m) === K_GetAccessor ? getterPath("", name, isStatic) : kind(m) === K_SetAccessor ? setterPath("", name, isStatic) : memberPath("", name, isStatic);
  }
  /** The path of a class member without that of its class, for finding a member that a later one redefines */
  segmentOf(m: Node): string | undefined { return this.memberSegment(m); }

  private table(file: Node): ReadonlyMap<Node, string> {
    const known = this.tables.get(file);
    if (known !== undefined) return known;
    const paths = new Map<Node, string>(), used = new Set<string>(), all = this.u.tree(file);
    this.tables.set(file, paths);
    const assign = (n: Node, around: string, name: string): string => {
      const base = `${around === "" ? "$local" : around}.${name}`;
      let path = base;
      for (let i = 2; used.has(path); i++) path = `${base}$${i}`;
      used.add(path);
      paths.set(n, path);
      return path;
    };
    const below = (at: number, around: string): void => { for (let i = at + 1, end = all.after(at); i < end; i = all.after(i)) walk(i, around); };
    const walk = (at: number, around: string): void => {
      const n = all.node(at), p = parent(n), top = kind(p) === K_SourceFile || around === "" && kind(p) === K_ModuleBlock && kind(parent(p)) === K_ModuleDeclaration;
      switch (all.kind(at)) {
        case K_FunctionDeclaration: case K_ClassDeclaration:
          if (!nodeName(n)) return below(at, "");
          if (top) return below(at, text(nodeName(n)));
          if (kind(n) === K_FunctionDeclaration && !body(n)) return; // an overload: the implementation has the path
          return below(at, assign(n, around, text(nodeName(n))));
        case K_InterfaceDeclaration: case K_TypeAliasDeclaration: case K_EnumDeclaration:
          if (!top && nodeName(n) && kind(nodeName(n)) === K_Identifier) assign(n, around, text(nodeName(n)));
          return below(at, "");
        case K_ClassExpression: {
          const alias = aliasOf(n), own = nodeName(n);
          if (alias && kind(parent(parent(parent(alias)))) === K_SourceFile) return below(at, text(nodeName(alias)));
          return below(at, assign(n, around, own && kind(own) === K_Identifier ? text(own) : alias ? text(nodeName(alias)) : "$class"));
        }
        case K_Constructor: case K_MethodDeclaration: case K_GetAccessor: case K_SetAccessor: {
          if (!isClassLike(p)) break; // a function value
          const segment = this.memberSegment(n);
          return below(at, around === "" || segment === undefined ? "" : `${around}.${segment}`);
        }
        case K_ArrowFunction: case K_FunctionExpression: break;
        case K_ClassStaticBlockDeclaration: return below(at, "");
        case K_ObjectLiteralExpression: {
          if (!isLiteralClass(this.u, n)) return below(at, around);
          const path = assign(n, around, "$obj");
          for (let i = at + 1; i < all.after(at); i = all.after(i)) {
            const m = all.node(i), segment = needsObject(this.u, m) ? this.memberSegment(m) : undefined;
            if (!needsObject(this.u, m)) walk(i, around);
            else below(i, segment === undefined ? "" : `${path}.${segment}`);
          }
          return;
        }
        default: return below(at, around);
      }
      assign(n, around, "$fn");
      below(at, "");
    };
    below(0, "");
    return paths;
  }
  /** The path of a declaration below the top level; "" for any other */
  localPath(n: Node): string { return this.table(fileOf(n)).get(n) ?? ""; }

  /** A node from the declaration up may have a local path; a declaration at the top of a module needs no walk of its file. */
  private mayBeLocal(d: Node): boolean {
    for (let n = d; n && kind(n) !== K_SourceFile && !isAmbientModule(n); n = parent(n)) {
      switch (kind(n)) {
        case K_ArrowFunction: case K_FunctionExpression: case K_ClassExpression: case K_ObjectLiteralExpression: return true;
        case K_MethodDeclaration: case K_GetAccessor: case K_SetAccessor:
          if (!isClassLike(parent(n))) return true;
          break;
        case K_FunctionDeclaration: case K_ClassDeclaration: case K_InterfaceDeclaration: case K_TypeAliasDeclaration: case K_EnumDeclaration:
          if (!isAtModuleTop(n)) return true;
      }
    }
    return false;
  }
  /** "<module key>#<path>" of a declaration; undefined when it is in a place that cannot be named */
  defKey(d: Node): string | undefined {
    const local = this.mayBeLocal(d) ? this.table(fileOf(d)) : undefined, parts: string[] = [];
    for (let n = d; n && kind(n) !== K_SourceFile && !isAmbientModule(n); n = parent(n)) {
      const path = local?.get(n);
      if (path !== undefined) {
        parts.push(path);
        break;
      }
      let name: string | undefined;
      switch (kind(n)) {
        case K_MethodDeclaration: case K_PropertyDeclaration: name = isClassLike(parent(n)) ? this.memberSegment(n) : this.memberName(nodeName(n)); break;
        case K_GetAccessor: case K_SetAccessor: case K_Constructor: name = this.memberSegment(n); break;
        case K_ClassDeclaration: case K_InterfaceDeclaration: case K_FunctionDeclaration: case K_MethodSignature: case K_PropertySignature: case K_TypeAliasDeclaration: case K_VariableDeclaration: case K_EnumDeclaration:
        case K_ModuleDeclaration: name = this.memberName(nodeName(n)); break;
        case K_TypeLiteral:
          if (!isNamedAnnotation(n)) return undefined;
          continue;
        case K_VariableDeclarationList: case K_VariableStatement: case K_ModuleBlock: case K_ClassExpression: continue; // a const alias at module level is named by its variable
        default:
          if (parts.length > 0 && n !== d) return undefined;
          continue;
      }
      if (name === undefined) return undefined;
      parts.push(name);
    }
    const path = parts.reverse().join(".");
    return path === "" || path.startsWith(".") ? undefined : `${this.u.keyOf(d)}#${path}`;
  }
  /** The key of the declaration that a symbol stands for: the class when it is merged with an interface */
  keyOfSymbol(sym: Sym): string | undefined {
    const d = sym ? valueDeclaration(sym) : 0 as Node, first = sym ? declarations(sym)[0] : undefined;
    return first === undefined ? undefined : this.defKey(d && isClassLike(d) ? d : first);
  }
}
