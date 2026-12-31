// What the subset rules and the TIR writer both ask about syntax and types.
import * as q from "lith:native:checker";
import {
  aliased, argumentExpression, argumentsOf, combinedNodeFlags, contextualType, declarations, declaredType, end, expression,
  fileName, fileOf, hasModifier, hasSignatures, hasStaticModifier, indexInfosOf, indexKeyType, initializer, isFunctionLike, kind, literalText, metaKeyword, nodeFlags,
  nodeName, objectFlags, parent, pos, shorthandValue, symbolAt, symbolFlags, symbolParent, text, typeAt, typeFlags, typeMembers, typeSymbol, typeTarget,
  type Checker, type Node, type Sym, type Type,
} from "./checker.gen.ts";
import {
  K_Block, K_CaseBlock, K_CatchClause, K_ClassDeclaration, K_ClassExpression, K_ClassStaticBlockDeclaration, K_ComputedPropertyName, K_ElementAccessExpression, K_ForInStatement,
  K_ForOfStatement, K_ForStatement, K_HeritageClause, K_Identifier, K_ImportAttributes, K_ImportKeyword, K_MetaProperty, K_MethodDeclaration, K_ModuleDeclaration, K_NewExpression, K_NoSubstitutionTemplateLiteral, K_NonNullExpression,
  K_ParenthesizedExpression, K_PropertyAccessExpression, K_PropertyAssignment, K_PropertyDeclaration, K_SatisfiesExpression, K_ShorthandPropertyAssignment,
  K_SourceFile, K_StringLiteral, K_VariableDeclaration, K_VariableStatement, MF_Accessor, NF_BlockScoped, NF_Const, NF_Using, OF_Class, OF_Reference, SF_Alias, TF_EnumLiteral, TF_NumberLike, TF_NumberLiteral, TF_Object, TF_String,
  TF_StringLike, TF_StringLiteral, TF_Undefined, TF_Union, TF_Null, TF_Void,
} from "./flags.gen.ts";

export const NULLISH = TF_Null | TF_Undefined | TF_Void;

/** The module of one request, and how the files of the program are named. */
export interface ModuleParams {
  readonly file: string;
  readonly moduleKey: string;
  readonly role: string;
  readonly allowTopLevelAwait: boolean;
  readonly assets: ReadonlyMap<string, string>;
  readonly moduleKeys: ReadonlyMap<string, string>;
  readonly stdRoot: string;
}

/**
 * The module key of a file. The files outside the graph (the lib files, std's declaration files) are named by where they are: below
 * the std root `std:<path>`, anything else `app:ext/<path>`.
 */
export function fileKey(p: ModuleParams, file: string): string {
  if (file === p.file) return p.moduleKey;
  const key = p.moduleKeys.get(file);
  if (key !== undefined) return key;
  const std = p.stdRoot.endsWith("/") ? p.stdRoot.slice(0, -1) : p.stdRoot;
  if (std !== "" && file.startsWith(std + "/")) return "std:" + file.slice(std.length + 1);
  const path = file.startsWith("/") ? file.slice(1) : file;
  return "app:ext/" + (path.endsWith("/") ? path.slice(0, -1) : path);
}
export const isStdKey = (key: string): boolean => key.startsWith("std:");
/** A std file outside lib/ (its internal declarations); the lib files are the public globals. */
export const isStdInternalKey = (key: string): boolean => isStdKey(key) && !key.startsWith("std:lib/");

export type { RawDiag } from "./protocol.ts";

// ---- syntax

export function children(c: Checker, n: Node): Node[] {
  const out: Node[] = [];
  for (let i = 0, count = q.children(c, n); i < count; i++) out.push(q.outAt(c, i) as Node);
  return out;
}
/** A node and everything below it, parents before their children, read in one call. A node is named by its place in that order. */
export class Tree {
  readonly count: number;
  private readonly words: Uint32Array;
  constructor(root: Node) {
    const table = q.tree(root);
    this.words = new Uint32Array(table.buffer, table.byteOffset, table.byteLength >>> 2);
    this.count = this.words.length >>> 2;
  }
  node(i: number): Node { return this.words[i * 4]! as Node; }
  kind(i: number): number { return this.words[i * 4 + 1]!; }
  /** The place after everything below `i`: its next sibling, when it has one. The first child is at `i + 1`. */
  after(i: number): number { return this.words[i * 4 + 3]!; }
}
/** Whether `f` holds for `n` or a node below it for which `into` holds. */
export function someNode(c: Checker, n: Node, f: (n: Node) => boolean, into: (n: Node) => boolean): boolean {
  if (f(n)) return true;
  if (!into(n)) return false;
  for (const k of children(c, n)) if (someNode(c, k, f, into)) return true;
  return false;
}
export const isClassLike = (n: Node): boolean => kind(n) === K_ClassDeclaration || kind(n) === K_ClassExpression;
export const isForInOrOf = (n: Node): boolean => kind(n) === K_ForInStatement || kind(n) === K_ForOfStatement;
export const isStringLiteral = (n: Node): boolean => n !== 0 && (kind(n) === K_StringLiteral || kind(n) === K_NoSubstitutionTemplateLiteral);
/** `n` gives the value of its operand and keeps what that needs as a receiver: `(e)`, `e!`, `e satisfies T`. */
export const isSameValue = (n: Node): boolean => kind(n) === K_ParenthesizedExpression || kind(n) === K_NonNullExpression || kind(n) === K_SatisfiesExpression;
export function skipParens(n: Node): Node {
  while (n && kind(n) === K_ParenthesizedExpression) n = expression(n);
  return n;
}
/** The name node of `r.m` / `r["m"]`. */
export function memberName(access: Node): Node {
  if (kind(access) === K_PropertyAccessExpression) {
    const n = nodeName(access);
    if (kind(n) === K_Identifier) return n;
  } else if (kind(access) === K_ElementAccessExpression && isStringLiteral(argumentExpression(access))) return argumentExpression(access);
  return 0 as Node;
}
/** The text of a declaration's name; "" without one. */
export const declaredName = (n: Node): string => nodeName(n) ? text(nodeName(n)) : "";
export const isAmbientModule = (n: Node): boolean => kind(n) === K_ModuleDeclaration && kind(nodeName(n)) === K_StringLiteral;
export function snippet(n: Node): string {
  const s = q.sourceSlice(fileOf(n), pos(n), end(n)).trim();
  return s.length > 60 ? s.slice(0, 57) + "..." : s;
}

/**
 * The specifier of `new Worker(new URL("…", import.meta.url), …)`, the only supported form of import.meta. The checker resolves it
 * like an import.
 */
export function workerUrl(n: Node): Node {
  const none = 0 as Node;
  const named = (e: Node, name: string): boolean => kind(e) === K_Identifier && text(e) === name;
  if (kind(n) !== K_NewExpression || !named(expression(n), "Worker")) return none;
  const url = argumentsOf(n)[0];
  if (url === undefined || kind(url) !== K_NewExpression || !named(expression(url), "URL")) return none;
  const args = argumentsOf(url);
  if (args.length !== 2 || !isStringLiteral(args[0]!)) return none;
  const base = args[1]!;
  if (kind(base) !== K_PropertyAccessExpression || text(nodeName(base)) !== "url") return none;
  const meta = expression(base);
  return kind(meta) === K_MetaProperty && metaKeyword(meta) === K_ImportKeyword && text(nodeName(meta)) === "meta" ? args[0]! : none;
}
export function isWorkerClass(c: Checker, n: Node, p: ModuleParams): boolean {
  const sym = unalias(c, symbolAt(c, expression(n)));
  return sym !== 0 && declarations(sym).some((d) => kind(d) === K_ClassDeclaration && fileKey(p, fileName(fileOf(d))) === "lith:worker");
}

/** The class expression that `d`, a declaration of a `const` statement, gives a name: `const C = class {…}`. */
export function aliasedClass(d: Node): Node {
  if (kind(d) !== K_VariableDeclaration || kind(nodeName(d)) !== K_Identifier || !initializer(d)) return 0 as Node;
  const list = parent(d), e = skipParens(initializer(d));
  const statement = (nodeFlags(list) & NF_Const) !== 0 && (nodeFlags(list) & NF_Using) === 0 && parent(list) !== 0 && kind(parent(list)) === K_VariableStatement;
  return statement && kind(e) === K_ClassExpression ? e : 0 as Node;
}

/**
 * Is `d`, read at `use` inside class `cls`, a local that the class would have to capture? A declaration inside a function body (or a
 * class static block) is. So is a `let` / `const` of a module-level block, loop or catch clause (each entry has its own binding),
 * except where the class reads it while it is being defined.
 */
export function isLocalTo(d: Node, use: Node, cls: Node): boolean {
  const scoped = (combinedNodeFlags(d) & NF_BlockScoped) !== 0;
  let block = false;
  for (let p = parent(d); p && kind(p) !== K_SourceFile; p = parent(p)) {
    const k = kind(p);
    if (isFunctionLike(p) || k === K_ClassStaticBlockDeclaration) return true;
    if (k === K_CatchClause || scoped && (k === K_Block || k === K_CaseBlock || k === K_ForStatement || isForInOrOf(p))) block = true;
  }
  for (; block && use && use !== cls; use = parent(use)) {
    if (kind(use) === K_ComputedPropertyName && parent(parent(use)) === cls) return false;
    // So do `extends`, static blocks and the initializers of static fields.
    if (parent(use) === cls) return !(kind(use) === K_HeritageClause || kind(use) === K_ClassStaticBlockDeclaration || kind(use) === K_PropertyDeclaration && hasStaticModifier(use));
  }
  return block;
}

/** A writable data descriptor of a base permits an own property on the receiver. */
export const isSuperData = (d: Node): boolean =>
  parent(d) !== 0 && isClassLike(parent(d)) && (kind(d) === K_MethodDeclaration || kind(d) === K_PropertyDeclaration && hasStaticModifier(d) && !hasModifier(d, MF_Accessor));
export const dataDescriptor = (sym: Sym, staticOnly: boolean): Node =>
  sym === 0 ? 0 as Node : declarations(sym).find((d) => isSuperData(d) && (!staticOnly || hasStaticModifier(d))) ?? 0 as Node;

// ---- symbols

export const unalias = (c: Checker, sym: Sym): Sym => sym && symbolFlags(sym) & SF_Alias ? aliased(c, sym) : sym;
/** The symbol an identifier refers to; that of the variable for `{ x }`, where the node also names a property. */
export function referenced(c: Checker, n: Node): Sym {
  const p = parent(n);
  return p && kind(p) === K_ShorthandPropertyAssignment && nodeName(p) === n ? shorthandValue(c, p) : symbolAt(c, n);
}
export const WELL_KNOWN_SYMBOLS: ReadonlySet<string> = new Set(["iterator", "asyncIterator", "dispose", "asyncDispose", "toPrimitive", "toStringTag"]);
/** The names that stand for something else in the checker begin with this character. */
export const INTERNAL_PREFIX = "\u007f";
/** A member as the source writes it. The checker names one keyed by a symbol "<prefix>@<symbol name>@<id>" and a private one "<prefix>#<id>@#<name>". */
export function memberText(name: string): string {
  if (!name.startsWith(INTERNAL_PREFIX)) return name;
  const rest = name.slice(1), inner = rest.slice(1), at = inner.indexOf("@");
  if (at < 0) return rest;
  if (rest.startsWith("#")) return inner.slice(at + 1);
  const symbol = inner.slice(0, at);
  return WELL_KNOWN_SYMBOLS.has(symbol) ? `[Symbol.${symbol}]` : `[${symbol}]`;
}

// ---- types

export const unionMembers = (t: Type): Type[] => t === 0 ? [] : typeFlags(t) & TF_Union ? typeMembers(t) : [t];
export const nonNullish = (t: Type): Type[] => t === 0 || typeFlags(t) & NULLISH ? [] : typeFlags(t) & TF_Union ? typeMembers(t).filter((m) => (typeFlags(m) & NULLISH) === 0) : [t];
/** The generic target of a type reference, else the type itself. */
export const refTarget = (t: Type): Type => objectFlags(t) & OF_Reference && typeTarget(t) ? typeTarget(t) : t;
export const isClassType = (t: Type): boolean => t !== 0 && (typeFlags(t) & TF_Object) !== 0 && (objectFlags(refTarget(t)) & OF_Class) !== 0;
/** The property key that a string or number literal type names. */
export const literalKey = (t: Type): string | undefined => t !== 0 && typeFlags(t) & (TF_StringLiteral | TF_NumberLiteral) ? literalText(t) : undefined;

const onlyStringIndex = (c: Checker, t: Type): boolean => {
  if (t === 0 || hasSignatures(c, t)) return false;
  const infos = indexInfosOf(c, t);
  return infos.length === 1 && (typeFlags(indexKeyType(infos[0]!)) & TF_String) !== 0;
};
const allOf = (t: Type, flags: number): boolean => t !== 0 && unionMembers(t).every((m) => (typeFlags(m) & ~flags) === 0);
/**
 * A sequential data property can have any string or number key in a string-indexed literal: by the literal's own type, or (with named
 * members and spreads beside the computed key) by the string dictionary that it initializes.
 */
export function isComputedDataKey(c: Checker, literal: Node, prop: Node): boolean {
  if (kind(prop) !== K_PropertyAssignment || kind(nodeName(prop)) !== K_ComputedPropertyName) return false;
  return (onlyStringIndex(c, typeAt(c, literal)) || onlyStringIndex(c, contextualType(c, literal))) && allOf(typeAt(c, expression(nodeName(prop))), TF_StringLike | TF_NumberLike);
}
/** A destructuring pattern over a pure string dictionary with a string-typed key. */
export const isStringDictKey = (c: Checker, pattern: Node, name: Node): boolean => onlyStringIndex(c, typeAt(c, pattern)) && allOf(typeAt(c, expression(name)), TF_StringLike);

// Which primitives are assignable to an object type: `{ toString(): string }` holds a number at run time.
export const ADMITS_STRING = 1, ADMITS_NUMBER = 2, ADMITS_BOOLEAN = 4, ADMITS_BIGINT = 8;

/** The numeric enums that have all their members among `members`: a union of one with another type (`F | undefined`) lists them singly. */
export function wholeEnums(c: Checker, members: readonly Type[]): Type[] {
  const seen = new Set<Sym>(), out: Type[] = [];
  for (const m of members) {
    const sym = (typeFlags(m) & TF_EnumLiteral) !== 0 && (typeFlags(m) & TF_NumberLiteral) !== 0 ? symbolParent(typeSymbol(m)) : 0 as Sym;
    if (!sym || seen.has(sym)) continue;
    seen.add(sym);
    const whole = declaredType(c, sym), all = typeFlags(whole) & TF_Union ? typeMembers(whole) : [];
    if (all.length > 0 && all.every((e) => (typeFlags(e) & TF_NumberLiteral) !== 0 && members.includes(e))) out.push(whole);
  }
  return out;
}

/** `type` of `with { type: "…" }`: undefined without attributes, "" for any other ones. */
export function attributeType(c: Checker, declaration: Node): string | undefined {
  const clause = children(c, declaration).find((x) => kind(x) === K_ImportAttributes);
  const all = clause === undefined ? [] : children(c, clause);
  if (all.length === 0) return undefined;
  const [name, value] = children(c, all[0]!);
  return all.length === 1 && text(name!) === "type" && isStringLiteral(value!) ? text(value!) : "";
}
