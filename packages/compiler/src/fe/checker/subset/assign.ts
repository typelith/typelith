// Object.assign in its strongly typed form (TSS1067 / TSS1068): every member that a source copies is a writable member of the target's
// type with a compatible type. A function is a target only in the initializer of a module-level const. An error also takes members
// that its type lacks (`Object.assign(new Error(m), { code })`): it keeps its type, and an interface that extends Error reads them.
import {
  argumentsOf, baseTypesOf, declarations, hasModifier, hasStaticModifier, initializer, isAssignable, isReadonlySymbol, kind, nodeFlags, nodeName, nonNullable, objectFlags, parameters, parent, properties, propertiesOf, propertyOf,
  symbolFlags, symbolName, text, typeAt, typeFlags, typeFromNode, typeNode, typeOfSymbol, typeSymbol, typeText, type Node, type Sym, type Type,
} from "../checker.gen.ts";
import {
  K_GetAccessor, K_InterfaceDeclaration, K_MethodDeclaration, K_ObjectLiteralExpression, K_PrivateIdentifier, K_PropertyDeclaration, K_PropertySignature, K_SetAccessor, K_SourceFile, K_SpreadElement, K_VariableDeclaration,
  K_VariableStatement, MF_Accessor, NF_Const, OF_Class, OF_ClassOrInterface, OF_Interface, SF_Optional, TF_Any, TF_Object, TF_TypeParameter, TF_Union, TF_Unknown,
} from "../flags.gen.ts";
import { NULLISH, isClassLike, memberText, nonNullish, refTarget, skipParens, unionMembers } from "../nodes.ts";
import { spreadOfThisMethods } from "./calls.ts";
import { outermost, type Subset } from "./context.ts";
import type { RuleName } from "./rules.ts";

export const isObjectAssign = (s: Subset, sym: Sym): boolean => {
  if (!sym || symbolName(sym) !== "assign") return false;
  const all = declarations(sym);
  return all.length > 0 && all.every((d) => kind(parent(d)) === K_InterfaceDeclaration && text(nodeName(parent(d))) === "ObjectConstructor" && s.isLibDecl(d));
};

/** What a member on the prototype of a class is: Object.assign neither copies nor assigns it. */
function prototypeMember(d: Node): "method" | "accessor" | undefined {
  if (!parent(d) || !isClassLike(parent(d)) || hasStaticModifier(d)) return undefined;
  switch (kind(d)) {
    case K_MethodDeclaration: return "method";
    case K_GetAccessor: case K_SetAccessor: return "accessor";
    case K_PropertyDeclaration: return hasModifier(d, MF_Accessor) ? "accessor" : undefined;
    default: return undefined;
  }
}
const className = (member: Node): string => nodeName(parent(member)) ? text(nodeName(parent(member))) : "(anonymous class)";

/** `Error` or a class or interface that extends it. */
export function isError(s: Subset, t: Type, depth = 0): boolean {
  const of = refTarget(t), sym = typeSymbol(of);
  if (sym && symbolName(sym) === "Error" && s.isLibSymbol(sym)) return true;
  return depth <= 32 && (objectFlags(of) & OF_ClassOrInterface) !== 0 && baseTypesOf(s.c, of).some((b) => isError(s, b, depth + 1));
}

type Shape = "class" | "object" | "dict" | "function";
/** What `t` is, or why it cannot take part. */
function shapeOf(s: Subset, t: Type): { readonly shape: Shape } | { readonly why: string } {
  const f = typeFlags(t);
  if (f & TF_TypeParameter) return { why: "is a type parameter (its members are only known at run time)" };
  if (f & (TF_Any | TF_Unknown)) return { why: "has no known members" };
  if (f & TF_Union) return { why: "is a union, so the members to copy cannot be decided at compile time" };
  if (!(f & TF_Object)) return { why: "is not an object type" };
  if (s.isArrayOrTuple(t)) return { why: "is an array" };
  if (s.constructible(t)) return { why: "is a function" };
  if (s.callable(t)) return { shape: "function" };
  if (s.dictionaryValue(t)) return { shape: "dict" };
  const of = refTarget(t);
  if (objectFlags(of) & (OF_Class | OF_Interface) && s.isLibSymbol(typeSymbol(of))) return { why: "is a built-in object" };
  if (objectFlags(of) & OF_Class) return { shape: "class" };
  return s.indexType(t) ? { why: "mixes an index signature with named members" } : { shape: "object" };
}

/** The type that every declaration of an optional member writes, without the undefined that the checker adds. */
function declaredType(s: Subset, sym: Sym, full: Type): Type {
  let found = 0 as Type;
  for (const d of declarations(sym)) {
    const node = kind(d) === K_PropertySignature || kind(d) === K_PropertyDeclaration ? typeNode(d) : 0 as Node;
    if (!node) return full;
    const t = typeFromNode(s.c, node);
    if (found && found !== t) return full;
    found = t;
  }
  return found && isAssignable(s.c, found, full) ? found : full;
}

/** The call is the initializer of a module-level `const`. */
function isModuleConst(call: Node): boolean {
  const top = outermost(call), d = parent(top);
  if (!d || kind(d) !== K_VariableDeclaration || initializer(d) !== top) return false;
  const list = parent(d), statement = parent(list);
  return (nodeFlags(list) & NF_Const) !== 0 && kind(statement) === K_VariableStatement && kind(parent(statement)) === K_SourceFile;
}

export function objectAssign(s: Subset, call: Node): void {
  const c = s.c, [target, ...sources] = argumentsOf(call), str = (t: Type): string => typeText(c, t);
  if (target === undefined || [target, ...sources].some((a) => kind(a) === K_SpreadElement)) return s.report(call, "objectAssign", "the target and the sources must be written out as arguments (no spread argument)");
  const bare = skipParens(target), fresh = kind(bare) === K_ObjectLiteralExpression && properties(bare).length === 0;
  const to = typeAt(c, fresh ? call : target);
  const of = fresh && propertiesOf(c, to).length === 0 && !s.dictionaryValue(to) ? { shape: "object" } as const : isError(s, to) ? { shape: "class" } as const : shapeOf(s, to);
  if ("why" in of) return s.report(target, "objectAssign", `the target's type '${str(to)}' ${of.why}; the target must be a class instance, an object of a fixed shape or a dictionary`);
  if (of.shape === "function") {
    // `const Comp = Object.assign(fn, { Group })` makes a function with static members; anything else would add members dynamically.
    if (!isModuleConst(call)) s.report(target, "functionProperty", "Object.assign onto a function is only allowed as the initializer of a module-level const");
    for (const source of sources) {
      for (const t of nonNullish(typeAt(c, source))) {
        const from = shapeOf(s, t), why = "why" in from ? from.why : from.shape === "dict" ? "dict" : undefined;
        if (why !== undefined) s.report(source, "objectAssign", `the source's type '${str(t)}' ${why}; a source must be an object of a fixed shape`);
      }
      spreadOfThisMethods(s, source, source, true);
    }
    return;
  }
  const copy = new Copy(s, to, of.shape, fresh);
  for (const source of sources) copy.source(source);
  if (!fresh || of.shape === "dict" || copy.failed) return;
  for (const p of propertiesOf(c, to)) {
    if (symbolFlags(p) & SF_Optional || copy.provided.has(symbolName(p))) continue;
    s.report(call, "objectAssign", `the result's member '${memberText(symbolName(p))}' is not copied from any source for certain (its source may be null / undefined); use a spread (\`{ ...a, ...b }\`)`);
  }
}

class Copy {
  private readonly s: Subset;
  private readonly to: Type;
  private readonly shape: Shape;
  private readonly fresh: boolean;
  /** The target is an error */
  private readonly error: boolean;
  /** The type of the values when the target is a dictionary */
  private readonly value: Type;
  readonly provided = new Set<string>();
  failed = false;

  constructor(s: Subset, to: Type, shape: Shape, fresh: boolean) {
    this.s = s;
    this.to = to;
    this.shape = shape;
    this.fresh = fresh;
    this.error = !fresh && isError(s, to);
    this.value = shape === "dict" ? s.dictionaryValue(to) : 0 as Type;
  }

  private fail(n: Node, detail: string, rule: RuleName = "objectAssign"): void {
    this.failed = true;
    this.s.report(n, rule, detail);
  }

  source(node: Node): void {
    const s = this.s, c = s.c, str = (t: Type): string => typeText(c, t);
    spreadOfThisMethods(s, node, node, this.fresh);
    const full = typeAt(c, node);
    if (typeFlags(full) & NULLISH) return;
    const nullable = unionMembers(full).some((m) => (typeFlags(m) & NULLISH) !== 0), from = nullable ? nonNullable(c, full) : full;
    const of = shapeOf(s, from);
    if ("why" in of || of.shape === "function") {
      return this.fail(node, `the source's type '${str(from)}' ${"why" in of ? of.why : of.shape}; a source must be a class instance, an object of a fixed shape or a dictionary`);
    }
    if (of.shape === "dict") {
      const value = s.dictionaryValue(from);
      if (!this.value) this.fail(node, `the source is a dictionary ('${str(from)}') and the target has a fixed shape ('${str(this.to)}'): its keys are only known at run time; copy the members you need with explicit writes`);
      else if (!isAssignable(c, value, this.value)) this.fail(node, `the source dictionary's values ('${str(value)}') are not assignable to the target dictionary's ('${str(this.value)}')`);
      return;
    }
    const members = propertiesOf(c, from);
    if (members.length === 0 && kind(skipParens(node)) !== K_ObjectLiteralExpression) return this.fail(node, `the source's type '${str(from)}' has no known members (what it copies is only known at run time)`);
    for (const p of members) if (this.member(node, p, of.shape) && !nullable && !(symbolFlags(p) & SF_Optional && of.shape === "object")) this.provided.add(symbolName(p));
  }

  /** Whether the member is copied. */
  private member(node: Node, p: Sym, from: Shape): boolean {
    const s = this.s, c = s.c, name = symbolName(p), all = declarations(p);
    if (all.some((d) => nodeName(d) !== 0 && kind(nodeName(d)) === K_PrivateIdentifier)) return false;
    const target = this.value ? 0 as Sym : propertyOf(c, this.to, name);
    const proto = all.find((d) => prototypeMember(d) !== undefined);
    if (proto !== undefined) {
      if (!target) return false;
      const method = prototypeMember(proto) === "method", on = declarations(target);
      if (!this.fresh && method && on.length > 0 && on.every((d) => prototypeMember(d) === "method")) return false;
      this.fail(node, `'${name}' of class ${className(proto)} is ${method ? "a method" : "an accessor"} on the prototype, which Object.assign does not copy; write \`t.${name} = s.${name}\` explicitly`, "objectAssignPrototype");
      return false;
    }
    if (from === "class" && all.some((d) => s.isLibDecl(d))) return this.no(node, `'${name}' is a member of a built-in class; copy it with an explicit write`);
    const optional = (symbolFlags(p) & SF_Optional) !== 0, type = typeOfSymbol(c, p);
    let accepts = this.value, setter = 0 as Type;
    if (!this.value) {
      if (!target && this.error) return true;
      if (!target) return this.no(node, `the source has the member '${name}', which the target's type '${typeText(c, this.to)}' lacks (object shapes are fixed: Object.assign cannot add members); use a spread (\`{ ...t, ...s }\`) to make a new object, or write the members you need explicitly`);
      const on = declarations(target), method = on.find((d) => prototypeMember(d) === "method");
      if (method !== undefined) return this.no(node, `'${name}' is a method of class ${className(method)} on the target; methods cannot be assigned`);
      if (!this.fresh && (isReadonlySymbol(c, target) || on.length > 0 && on.every((d) => kind(d) === K_GetAccessor))) return this.no(node, `the member '${name}' of the target's type '${typeText(c, this.to)}' is readonly`);
      if (!this.fresh && !this.error && on.some((d) => s.isLibDecl(d))) return this.no(node, `'${name}' is a member of a built-in class on the target; set it with an explicit write`);
      for (const d of on) {
        const param = kind(d) === K_SetAccessor ? parameters(d)[0] : undefined;
        if (param !== undefined && typeNode(param)) setter = typeFromNode(c, typeNode(param));
      }
      accepts = typeOfSymbol(c, target);
    }
    const value = optional && from === "object" ? declaredType(s, p, type) : type;
    const slot = target && this.shape === "object" && symbolFlags(target) & SF_Optional ? declaredType(s, target, accepts) : accepts;
    if (isAssignable(c, value, slot) || setter && isAssignable(c, value, setter)) return true;
    const exact = slot === accepts ? "" : " when present: an optional member does not take the value undefined unless its type says so";
    return this.no(node, `the member '${name}' of the source ('${typeText(c, value)}') is not assignable to the target's ('${typeText(c, slot)}'${exact})`);
  }

  private no(node: Node, detail: string): false {
    this.fail(node, detail);
    return false;
  }
}
