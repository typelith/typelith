// The types of the checker in the type model of the compiler. What is outside the model (`any`, higher-rank functions, conditional or mapped
// types that wait for a type parameter, …) is a diagnostic, never silently `unknown`.
//
// - An object type is written member by member; a type with call signatures only is a function type. Classes and interfaces are references by
//   their DefKey; `typeof C` is an object with the construct signatures of C.
// - An object type with a string index signature is an object with an index, also beside named members and for an interface of a program.
//   Any other index signature is rejected. A mapped type is written as its resolved members.
// - A brand is its primitive (brand.ts). An intersection of object types is one merged object type, by the checker's own resolution of its
//   members. An intersection of one type parameter with tag domains (`T & null` after `x === null`, `T & {}` from `x!`) or with one object
//   type stays an intersection; so does one of tag domains (`string & unknown[]`).
// - `T & {}` with a T that admits both null and undefined is written as T. The checker gives it for `x !== null` too, where x can still be
//   undefined, so it proves neither. Only `x!` asserts both (`ofNonNull`).
// - An interface of the library that extends Array (TemplateStringsArray, RegExpExecArray) is the array type with the key of the interface.
// - The machine types are recognized by their brand property, which only declaration files of std declare.
import {
  accessKey, accessObject, aliased, awaitedOperand, baseConstraint, constraintOf, declarations, declaredType, defaultOf, deferredOfThis, fileOf, hasRestParameter, hasSignatures, indexInfosOf, indexIsReadonly,
  indexKeyType, indexValueType, inheritedTypes, initializer, isArrayType, isDeclarationFile, isGenericMapped, isReadonlySymbol, isReadonlyTuple, isThisType, isTuple, hasModifier, kind, literalText, members, noInferOperand, nodeName,
  objectFlags, ownerTypeParameters, parent, pos, propertiesOf, propertyOf, questionToken, reducedType, signatureDeclaration, signatureParameters, signatureTypeParameters, signaturesOf, symbolFlags, symbolName, symbolOfDeclaration, symbolParent, text,
  thisParameter, tupleElementCount, tupleElementFlags, tupleLabel, typeArgumentsOf, typeFlags, typeMembers, typeNode, typeOfSymbol, typeParameters, typeSymbol, typeTarget, typeText, valueDeclaration, type Node, type Sig,
  type Sym, type Type,
} from "../checker.gen.ts";
import {
  EF_Optional, EF_Rest, EF_Variadic, K_CallSignature, K_ConstructSignature, K_Constructor, K_ConstructorType, K_EnumDeclaration, K_FunctionDeclaration, K_FunctionType, K_Identifier, K_MethodDeclaration, K_MethodSignature,
  K_Parameter, K_PrivateIdentifier, K_StringLiteral, MF_Readonly, OF_Anonymous, OF_Class, OF_ClassOrInterface, OF_Interface, OF_Mapped, OF_ObjectLiteral, OF_Reference, SF_Alias, SF_Class, SF_Enum, SF_EnumMember, SF_Method,
  SF_Optional, SF_ValueModule, TF_Any, TF_BigInt, TF_BigIntLiteral, TF_Boolean, TF_BooleanLiteral, TF_Conditional, TF_ESSymbol, TF_EnumLike, TF_Index, TF_IndexedAccess, TF_Intersection, TF_Never, TF_NonPrimitive, TF_Null,
  TF_Number, TF_NumberLiteral, TF_Object, TF_String, TF_StringLiteral, TF_StringMapping, TF_Substitution, TF_TemplateLiteral, TF_TypeParameter, TF_Undefined, TF_Union, TF_UniqueESSymbol, TF_Unknown, TF_Void,
} from "../flags.gen.ts";
import * as q from "lith:native:checker";
import {
  DELAYED_AWAITED, DELAYED_INDEX_ACCESS, MACH_F32, MACH_I32, MACH_I64, MACH_U32, WIDE_INTEGERS, MEM_METHOD, MEM_OPTIONAL, MEM_READONLY, OBJ_ADMITS_SHIFT, OBJ_FLAG_CLASS_CTOR, TUP_OPT, TUP_REQ, TUP_REST, TY_ARRAY, TY_BIGINT, TY_BOOLEAN, TY_CLASS,
  TY_FUNC, TY_IFACE, TY_LIT, TY_NEVER, TY_NULL, TY_NUMBER, TY_OBJECT, TY_OBJECT_KW, TY_STRING, TY_TPARAM, TY_TUPLE, TY_UNDEFINED, TY_UNKNOWN, TY_VOID,
} from "../../../hir/types/type-tags.ts";
import { brandParts, brandPrimitive, primitiveAdmissions } from "../brand.ts";
import { isStdInternalKey, memberText, refTarget, wholeEnums } from "../nodes.ts";
import { RULES } from "../subset/rules.ts";
import type { Names } from "./names.ts";
import type { Stored } from "./stored.ts";
import type { EnumMember, Member, Param, Signature, TupleElement, TypeParam } from "./type-words.ts";
import { declarationSite, type Unit } from "./unit.ts";

const CALL = 0, CONSTRUCT = 1;
/** The depth at which a type is taken to expand without end */
const DEPTH = 500;

/** A type that the model cannot express */
export class TypeRejected extends Error {
  readonly code: string;
  /** For `any`: the declaration that it comes from, "" when it is not known */
  readonly origin: string;
  constructor(code: string, message: string, origin = "") {
    super(message);
    this.code = code;
    this.origin = origin;
  }
}
const outside = (message: string): TypeRejected => new TypeRejected("TSS8001", message);
const NAMELESS = "it is declared in a place the compiler cannot refer to; move the declaration to the top level of the module";

/** Why a type that is no type of a value is rejected */
function reason(flags: number): string {
  if (flags & (TF_Conditional | TF_Substitution)) return "a conditional type that still depends on a type parameter; write the resulting type, or one overload for each case";
  if (flags & TF_IndexedAccess) return "a member type `T[K]` that still depends on a type parameter; write the member's type";
  if (flags & TF_Index) return "`keyof` of a type parameter; write the union of the keys";
  if (flags & (TF_TemplateLiteral | TF_StringMapping)) return "a template literal type; use `string` or a union of string literals";
  if (flags & (TF_UniqueESSymbol | TF_ESSymbol)) return "a symbol is not supported as a value";
  return "there is no representation for values of this kind of type";
}

// The brand properties of the machine types: std's own, declared in its internal declaration files, and those of lith:scalar
const INTERNAL_BRANDS: ReadonlyMap<string, readonly [number, string]> = new Map<string, readonly [number, string]>([
  ["__lith_i32", [MACH_I32, "i32"]], ["__lith_i64", [MACH_I64, "i64"]], ["__lith_f32", [MACH_F32, "f32"]],
]);
const SCALAR_BRANDS: ReadonlyMap<string, number> = new Map<string, number>([["scalarBrand_i32", MACH_I32], ["scalarBrand_f32", MACH_F32], ["scalarBrand_u32", MACH_U32]]);

export class Types {
  private readonly u: Unit;
  private readonly names: Names;
  private readonly stored: Stored;
  /** The members of an enum with its key */
  private readonly enums = new Map<Sym, { readonly def: string; readonly members: readonly EnumMember[] }>();

  constructor(u: Unit, names: Names, stored: Stored) {
    this.u = u;
    this.names = names;
    this.stored = stored;
  }

  /** The entry of a type; a type outside the model is reported where the writer stands and written as `unknown`. */
  of(t: Type): number {
    if (t === 0) return 0;
    const id = this.attempt(t);
    if (typeof id === "number") return id;
    let message = id.message;
    if (id.code === "TSS1001") {
      if (id.origin !== "") message += `: ${id.origin}`;
      if (!(typeFlags(t) & TF_Any)) message += ` (in \`${typeText(this.u.c, t)}\`)`; // mostly the default of a type parameter of the library
    }
    this.u.report(this.u.at, id.code, message);
    return this.u.types.prim(TY_UNKNOWN);
  }
  /** The type that `x!` asserts: here `T & {}` excludes null and undefined. */
  ofNonNull(t: Type): number {
    const param = this.unproven(t);
    return param === 0 ? this.of(t) : this.u.types.intersection([this.of(param), this.nonNullish()]);
  }
  /** The T of `T & {}` when T admits both null and undefined; 0 for any other type */
  unproven(t: Type): Type {
    const parts = typeFlags(t) & TF_Intersection ? typeMembers(t) : [];
    return parts.length === 2 && parts.some((m) => this.isTop(m)) ? parts.find((m) => this.admitsBothNullish(m)) ?? 0 as Type : 0 as Type;
  }
  attempt(t: Type): number | TypeRejected { return this.guard(() => this.map(t)); }
  /** The structural body of an interface */
  attemptMembers(t: Type): number | TypeRejected { return this.guard(() => this.members(t)); }
  attemptSignature(s: Sig, result = 0): Signature | TypeRejected { return this.guard(() => this.signature(s, result)); }
  private guard<T>(f: () => T): T | TypeRejected {
    try {
      return f();
    } catch (e) {
      if (e instanceof TypeRejected) return e;
      throw e;
    }
  }
  reject(e: TypeRejected): void { this.u.report(this.u.at, e.code, e.message); }
  /** The function type of one signature; 0 after a diagnostic. `result` replaces the return type. */
  ofSignature(s: Sig, result = 0): number {
    const mapped = this.attemptSignature(s, result);
    if (!(mapped instanceof TypeRejected)) return this.u.types.func([mapped]);
    this.reject(mapped);
    return 0;
  }

  private unsupported(t: Type, why: string): TypeRejected { return outside(`type \`${typeText(this.u.c, t)}\` is not supported: ${why}`); }
  private broken(rule: "primitiveIntersection" | "neverIntersection" | "classIntersection", what: string): TypeRejected { return new TypeRejected(RULES[rule].code, `${RULES[rule].message} (${what})`); }

  map(t: Type): number {
    const w = this.u.types, outermost = w.active.size === 0, known = w.memo.get(t);
    if (known !== undefined) {
      if (outermost) this.checkRank(t, known, false);
      return known;
    }
    if (w.active.has(t)) return w.reserve(t);
    if (w.active.size === DEPTH) throw outside("a type that expands without end (`type D<T> = { next: D<T[]> }`) is not supported");
    w.active.add(t);
    let id: number;
    try {
      id = this.structure(t);
    } catch (e) {
      w.active.delete(t);
      w.abandon(t);
      throw e;
    }
    w.active.delete(t);
    id = w.settle(t, id);
    if (outermost) this.checkRank(t, id, false);
    return id;
  }
  private checkRank(t: Type, id: number, inside: boolean): void {
    const bad = this.u.types.higherRank(id, inside);
    if (bad !== undefined) {
      throw this.unsupported(t, `the generic function ${bad} stands inside a parameter, a result, an element or a type argument; only a function that is itself declared or stored may be generic`);
    }
  }

  private structure(t: Type): number {
    const c = this.u.c, w = this.u.types, settled = deferredOfThis(c, t), f = typeFlags(t);
    if (settled !== t) return this.map(settled); // a view such as `Readonly<this>`
    if (f & (TF_Intersection | TF_Object)) {
      const machine = this.machine(t);
      if (machine !== 0) return w.machine(machine);
    }
    const awaited = awaitedOperand(c, t);
    if (awaited) return w.delayed(DELAYED_AWAITED, this.map(awaited));
    const operand = noInferOperand(c, t);
    if (operand) return this.map(operand);
    if (f & TF_Any) throw new TypeRejected("TSS1001", "the type `any` is not allowed (use unknown and narrow before use)");
    if (f & TF_Unknown) return w.prim(TY_UNKNOWN);
    if (f & TF_Never) return w.prim(TY_NEVER);
    if (f & TF_Void) return w.prim(TY_VOID);
    if (f & TF_Undefined) return w.prim(TY_UNDEFINED);
    if (f & TF_Null) return w.prim(TY_NULL);
    if (f & TF_Boolean) return w.prim(TY_BOOLEAN);
    if (f & TF_EnumLike) return this.enumeration(t);
    if (f & TF_String) return w.prim(TY_STRING);
    if (f & TF_Number) return w.prim(TY_NUMBER);
    if (f & TF_BigInt) return w.prim(TY_BIGINT);
    if (f & TF_NonPrimitive) return w.prim(TY_OBJECT_KW);
    if (f & TF_StringLiteral) return w.string(literalText(t));
    if (f & TF_NumberLiteral) return w.number(q.literalNumber(t));
    if (f & TF_BooleanLiteral) return w.boolean(literalText(t) === "true");
    if (f & TF_BigIntLiteral) return w.bigint(literalText(t));
    if (f & TF_Union) {
      const all = typeMembers(t), whole = wholeEnums(c, all);
      return w.union([...all.filter((m) => !whole.some((e) => typeMembers(e).includes(m))), ...whole].map((m) => this.map(m)), t);
    }
    if (f & TF_IndexedAccess) {
      const id = this.memberAccess(t);
      if (id !== 0) return id;
    }
    if (f & TF_TypeParameter) return isThisType(t) ? this.map(declaredType(c, typeSymbol(t))) : this.typeParameter(t);
    if (f & TF_Object) return this.object(t);
    if (f & TF_Intersection) return this.intersection(t);
    throw this.unsupported(t, reason(f));
  }

  /** `Row[K]` with K a type parameter whose keys are known members of an object type; 0 for any other */
  private memberAccess(t: Type): number {
    const c = this.u.c, row = accessObject(t), key = accessKey(t);
    if (!(typeFlags(row) & TF_Object) || !(typeFlags(key) & TF_TypeParameter) || objectFlags(row) & (OF_Class | OF_Mapped) || hasSignatures(c, row) || indexInfosOf(c, row).length > 0) return 0;
    const bound = baseConstraint(c, key), keys = bound === 0 ? [] : typeFlags(bound) & TF_Union ? typeMembers(bound) : [bound];
    if (keys.length === 0 || !keys.every((k) => (typeFlags(k) & TF_StringLiteral) !== 0 && propertyOf(c, row, literalText(k)) !== 0)) return 0;
    return this.u.types.delayed(DELAYED_INDEX_ACCESS, this.members(row), this.map(key));
  }

  // ---- type parameters

  private typeParameter(t: Type): number {
    const c = this.u.c, sym = typeSymbol(t), d = sym ? declarations(sym)[0] : undefined;
    if (d === undefined) throw outside("anonymous type parameter");
    const owner = parent(d), key = this.names.defKey(owner);
    if (key === undefined) throw outside(`the type parameter ${symbolName(sym)} is declared in a place the compiler cannot refer to; move the declaration to the top level of the module`);
    const constraint = constraintOf(c, t), fallback = defaultOf(c, t);
    const bound = constraint ? this.map(constraint) : 0;
    return this.u.types.typeParam(this.signatureKey(owner, key), Math.max(0, typeParameters(owner).indexOf(d)), symbolName(sym), bound, fallback ? this.map(fallback) : 0);
  }
  /** The owner of a type parameter: one of several signatures under one key is told apart by its place among them. */
  private signatureKey(owner: Node, key: string): string {
    const c = this.u.c, k = kind(owner);
    switch (k) {
      case K_FunctionDeclaration: case K_MethodDeclaration: case K_MethodSignature: case K_Constructor: {
        const sym = this.u.symbolOf(k === K_Constructor ? parent(owner) : owner);
        const all = sym ? signaturesOf(c, typeOfSymbol(c, sym), k === K_Constructor ? CONSTRUCT : CALL) : [], i = all.findIndex((s) => signatureDeclaration(s) === owner);
        return all.length > 1 && i >= 0 ? `${key}$ov${i}` : key;
      }
      case K_CallSignature: case K_ConstructSignature:
        return `${key}$${k === K_CallSignature ? "call" : "ctor"}${members(parent(owner)).filter((m) => kind(m) === k).indexOf(owner)}`;
      case K_FunctionType: case K_ConstructorType: return typeNode(parent(owner)) === owner ? key : `${key}$fn${pos(owner)}`;
      default: return key;
    }
  }

  // ---- object types

  private object(t: Type): number {
    const c = this.u.c, w = this.u.types, flags = objectFlags(t);
    if (isArrayType(c, t)) return w.array(this.elementOf(t), symbolName(typeSymbol(typeTarget(t))) === "ReadonlyArray");
    if (isTuple(t)) return this.tuple(t);
    const named = refTarget(t);
    if (objectFlags(named) & OF_ClassOrInterface) return this.reference(t, named);
    // Static members are not members of `typeof C`: they are found by name through the class.
    if (typeSymbol(t) && symbolFlags(typeSymbol(t)) & SF_Class) {
      const all = this.signatures(t, CONSTRUCT);
      if (all.length === 0) throw outside(`class constructor type ${typeText(c, t)} without a construct signature`);
      return w.object([], [], all, OBJ_FLAG_CLASS_CTOR);
    }
    const dictionary = this.dictionary(t);
    if (dictionary !== 0) return dictionary;
    if (!(flags & (OF_Anonymous | OF_ObjectLiteral | OF_Mapped))) throw this.unsupported(t, "there is no representation for this kind of object type");
    return this.members(t);
  }
  private elementOf(array: Type): number {
    const element = typeArgumentsOf(this.u.c, array)[0];
    if (element === undefined) throw outside("array type without element type");
    return this.map(element);
  }

  private reference(t: Type, named: Type): number {
    const c = this.u.c, w = this.u.types, sym = typeSymbol(named), isInterface = (objectFlags(named) & OF_Interface) !== 0;
    if (isInterface) {
      const view = this.arrayView(t, sym);
      if (view !== 0) return view;
      // An interface of a program with an index signature is that dictionary; one of the library keeps its name.
      if (sym && declarations(sym).every((d) => !this.u.isDeclared(d))) {
        const dictionary = this.dictionary(t);
        if (dictionary !== 0) return dictionary;
      }
      // The body of a generic interface that is only a function may be outside the model (a mapped rest tuple, a conditional result),
      // where the instantiation at this use is not.
      if (named !== t && signaturesOf(c, t, CALL).length > 0 && signaturesOf(c, t, CONSTRUCT).length === 0 && propertiesOf(c, t).length === 0 && indexInfosOf(c, t).length === 0
        && typeArgumentsOf(c, t).every((a) => !(typeFlags(a) & TF_TypeParameter))) return this.members(t);
    }
    const def = this.names.keyOfSymbol(sym);
    if (def === undefined) throw this.unsupported(t, NAMELESS);
    const own = objectFlags(t) & OF_Reference ? ownerTypeParameters(named) : [];
    const args = (own.length === 0 ? [] : typeArgumentsOf(c, t).slice(0, own.length)).map((a, i) =>
      this.traced(() => this.map(a), () => typeFlags(a) & TF_Any ? `type argument ${symbolName(typeSymbol(own[i]!))} of ${symbolName(sym)} is \`any\`${declarationSite(declarations(sym))}` : ""));
    return isInterface ? w.iface(def, args, primitiveAdmissions(c, t)) : w.classOf(def, args);
  }
  /**
   * `typeof C` as the type of a parameter `this`. The construct signature of a generic class is generic, which no parameter can be: there it
   * makes instances of whatever the constraints allow. Static members do not depend on it, they are found through the class.
   */
  classReceiver(cls: Sym): number {
    const c = this.u.c, declared = declaredType(c, cls), own = ownerTypeParameters(declared), def = this.names.keyOfSymbol(cls);
    if (own.length === 0 || def === undefined) return this.of(typeOfSymbol(c, cls));
    const args = own.map((p) => { const bound = baseConstraint(c, p); return bound ? this.of(bound) : this.u.types.prim(TY_UNKNOWN); });
    return this.u.types.object([], [], [{ typeParams: [], params: [], result: this.u.types.classOf(def, args), receiver: 0 }], OBJ_FLAG_CLASS_CTOR);
  }
  /** Runs `f`; an `any` that it meets and that has no known origin comes from `origin`. */
  private traced<T>(f: () => T, origin: () => string): T {
    try {
      return f();
    } catch (e) {
      const from = e instanceof TypeRejected && e.code === "TSS1001" && e.origin === "" ? origin() : "";
      throw from === "" ? e : new TypeRejected("TSS1001", (e as TypeRejected).message, from);
    }
  }

  private arrayView(t: Type, sym: Sym): number {
    const base = this.u.isLibrary(sym) ? this.arrayBase(t, 0) : 0 as Type;
    if (base === 0) return 0;
    const def = this.names.keyOfSymbol(sym);
    if (def === undefined) throw this.unsupported(t, NAMELESS);
    return this.u.types.array(this.elementOf(base), symbolName(typeSymbol(typeTarget(base))) === "ReadonlyArray", def);
  }
  /** The array among the base types, as `t` inherits it; 0 without one */
  private arrayBase(t: Type, depth: number): Type {
    if (depth > 32) return 0 as Type;
    for (const b of inheritedTypes(this.u.c, t)) {
      if (isArrayType(this.u.c, b)) return b;
      const found = objectFlags(refTarget(b)) & OF_Interface ? this.arrayBase(b, depth + 1) : 0 as Type;
      if (found) return found;
    }
    return 0 as Type;
  }

  /** The members, call and construct signatures of an object type */
  members(t: Type): number {
    const calls = this.signatures(t, CALL), constructs = this.signatures(t, CONSTRUCT);
    if (propertiesOf(this.u.c, t).length === 0 && calls.length > 0 && constructs.length === 0) return this.u.types.func(calls);
    return this.u.types.object(this.properties(t), calls, constructs, primitiveAdmissions(this.u.c, t) << OBJ_ADMITS_SHIFT);
  }
  private properties(t: Type): Member[] {
    const c = this.u.c, merged = (typeFlags(t) & TF_Intersection) !== 0, out: Member[] = [];
    for (const p of propertiesOf(c, t)) {
      if (this.isEnumOfNamespace(t, p)) continue;
      const key = this.names.propertyKey(p);
      if (key === undefined) throw this.unsupported(t, `its member ${memberText(symbolName(p))} has a symbol key; only the well-known symbols such as \`Symbol.iterator\` are supported`);
      const type = this.map(typeOfSymbol(c, p)), d = valueDeclaration(p), all = merged ? declarations(p) : [];
      const isMethod = merged ? all.length > 0 && all.every((m) => kind(m) === K_MethodSignature || kind(m) === K_MethodDeclaration) : (symbolFlags(p) & SF_Method) !== 0;
      const isReadonly = merged ? isReadonlySymbol(c, p) : d !== 0 && hasModifier(d, MF_Readonly);
      out.push({ name: key.name, type, symbol: key.symbol, flags: (symbolFlags(p) & SF_Optional ? MEM_OPTIONAL : 0) | (isMethod ? MEM_METHOD : 0) | (isReadonly ? MEM_READONLY : 0) });
    }
    return out;
  }
  /** An enum that a module exports is no member of its namespace object: `ns.E.A` is a constant, and there is no object E. */
  private isEnumOfNamespace(t: Type, p: Sym): boolean {
    const ns = typeSymbol(t);
    if (!ns || !(symbolFlags(ns) & SF_ValueModule)) return false;
    const of = symbolFlags(p) & SF_Alias ? aliased(this.u.c, p) : p;
    return of !== 0 && (symbolFlags(of) & SF_Enum) !== 0;
  }

  /** An object type with an index signature; 0 for one without */
  private dictionary(t: Type): number {
    const c = this.u.c;
    if (objectFlags(t) & OF_Mapped && isGenericMapped(c, t)) throw this.unsupported(t, "a mapped type over a type parameter; write the resulting members");
    const [info, ...more] = indexInfosOf(c, t);
    if (info === undefined) return 0;
    if (more.length > 0) throw this.unsupported(t, "it has more than one index signature; only one with `string` keys is supported");
    const key = typeFlags(indexKeyType(info));
    if (key & TF_Number) throw this.unsupported(t, "it has an index signature with `number` keys; use `string` keys, an array or a Map");
    if (!(key & TF_String)) throw this.unsupported(t, "it has an index signature whose keys are not `string`; use `string` keys or a Map");
    if (hasSignatures(c, t)) throw this.unsupported(t, "a function type cannot have an index signature");
    const value = this.map(indexValueType(info));
    return this.u.types.object(this.properties(t), [], [], 0, { value, readonly: indexIsReadonly(info) });
  }

  private tuple(t: Type): number {
    const c = this.u.c, w = this.u.types, args = typeArgumentsOf(c, t), count = tupleElementCount(t), elements: TupleElement[] = [];
    let optional = false;
    for (let i = 0; i < count && i < args.length; i++) {
      const type = this.map(args[i]!), flags = tupleElementFlags(t, i), label = tupleLabel(t, i);
      const element = flags & EF_Optional ? TUP_OPT : flags & (EF_Rest | EF_Variadic) ? TUP_REST : TUP_REQ;
      if (element === TUP_REST) {
        if (i < count - 1) throw this.unsupported(t, "a rest element must be the last one of the tuple");
        if (!(flags & EF_Rest) || w.tag(type) === TY_TPARAM) throw this.unsupported(t, "the rest of the tuple is a type parameter; use an array type (`...T[]`)");
        if (optional) throw this.unsupported(t, "a tuple cannot have both optional and rest elements");
      } else if (element === TUP_OPT) optional = true;
      else if (optional) throw this.unsupported(t, "a required tuple element follows an optional one");
      elements.push({ kind: element, type, label: label && nodeName(label) && kind(nodeName(label)) === K_Identifier ? text(nodeName(label)) : "" });
    }
    return w.tuple(elements, isReadonlyTuple(t));
  }

  // ---- signatures

  /**
   * The signatures of a function type. Of an overloaded one those outside the type model are left out when the last is inside: the value then
   * claims less, and the last is the one TypeScript goes by where it needs a single signature.
   */
  private signatures(t: Type, of: number): Signature[] {
    const all = signaturesOf(this.u.c, t, of).map((s) => this.attemptSignature(s)), last = all.at(-1);
    if (last instanceof TypeRejected) throw all.find((s) => s instanceof TypeRejected)!;
    return all.filter((s): s is Signature => !(s instanceof TypeRejected));
  }
  /** The entry of the type of a parameter, a receiver or a result: nothing generic may stand inside it. */
  private inside(t: Type): number {
    const id = this.map(t);
    this.checkRank(t, id, true);
    return id;
  }
  /** `any`, or an array of it (`...args: any[]`) */
  private isBareAny(t: Type): boolean {
    if (typeFlags(t) & TF_Any) return true;
    const isArray = (objectFlags(t) & OF_Reference) !== 0 && typeSymbol(typeTarget(t)) !== 0 && symbolName(typeSymbol(typeTarget(t))) === "Array";
    return isArray && typeArgumentsOf(this.u.c, t).some((a) => (typeFlags(a) & TF_Any) !== 0);
  }
  private signatureName(s: Sig): string {
    const d = signatureDeclaration(s);
    if (!d) return "a signature";
    const name = nodeName(d), owner = nodeName(parent(d));
    if (!name || kind(name) !== K_Identifier && kind(name) !== K_PrivateIdentifier) return "a signature" + declarationSite([d]);
    return (owner && kind(owner) === K_Identifier ? text(owner) + "." : "") + text(name) + declarationSite([d]);
  }
  private signature(s: Sig, result: number): Signature {
    const c = this.u.c, w = this.u.types;
    const typeParams = signatureTypeParameters(s).map((p): TypeParam => {
      const id = this.map(p), e = w.entries[id]!;
      return { name: symbolName(typeSymbol(p)), id, constraint: e[0] === TY_TPARAM ? e[4]! : 0, fallback: e[0] === TY_TPARAM ? e[5]! : 0 };
    });
    const self = thisParameter(s), selfType = self ? typeOfSymbol(c, self) : 0 as Type;
    const receiver = selfType && !(typeFlags(selfType) & TF_Void) ? this.inside(selfType) : 0; // `this: void` is a plain function
    const all = signatureParameters(s), rest = hasRestParameter(s);
    const params = all.map((p, i): Param => {
      const d = valueDeclaration(p), of = this.stored.callbackParameter(p), t = of && symbolOfDeclaration(c, d) === p ? of : typeOfSymbol(c, p);
      const type = this.traced(() => this.inside(t), () => this.isBareAny(t) ? `parameter ${symbolName(p)} of ${this.signatureName(s)} is \`any\`` : "");
      return { name: symbolName(p), type, optional: d !== 0 && kind(d) === K_Parameter && (questionToken(d) !== 0 || initializer(d) !== 0), rest: rest && i === all.length - 1 };
    });
    if (result !== 0) return { typeParams, params, result, receiver };
    const t = this.stored.resultOf(s);
    const written = this.traced(() => {
      const id = this.map(t);
      this.checkRank(t, id, !w.isFunc(id)); // a result may be a generic function value
      return id;
    }, () => this.isBareAny(t) ? `the return type of ${this.signatureName(s)} is \`any\`` : "");
    return { typeParams, params, result: written, receiver };
  }

  // ---- intersections

  private intersection(t: Type): number {
    const c = this.u.c, w = this.u.types, name = (): string => typeText(c, t);
    const wide = this.scalarName(t);
    if (wide === WIDE_INTEGERS.i64 || wide === WIDE_INTEGERS.u64) {
      const big = w.prim(TY_BIGINT);
      return w.indexed(w.object([{ name: wide, flags: 0, type: big, symbol: 0 }], [], [], 0), w.string(wide), big);
    }
    if (typeFlags(reducedType(c, t)) & TF_Never) throw this.broken("neverIntersection", name());
    if (brandParts(c, t) !== undefined) {
      const primitive = brandPrimitive(c, t);
      if (!primitive) throw this.broken("primitiveIntersection", name());
      return this.map(primitive);
    }
    const parts = typeMembers(t);
    const neither = (): TypeRejected => this.unsupported(t, "this intersection is neither one object type nor a type parameter narrowed by primitive types; write the combined type");
    if (parts.every((m) => (typeFlags(m) & TF_Object) !== 0 && !isArrayType(c, m) && !isTuple(m))) return this.merged(t, parts);
    const unproven = this.unproven(t);
    if (unproven !== 0) return this.map(unproven);
    const ids: number[] = [];
    let params = 0, shapes = 0, domains = 0, tops = 0, others = 0;
    for (const m of parts) {
      if (this.isTop(m)) {
        // The `{}` of `T & {}` stands for everything that is not nullish.
        ids.push(this.nonNullish());
        tops++;
        continue;
      }
      const id = this.map(m);
      ids.push(id);
      switch (w.tag(id)) {
        case TY_TPARAM: params++; break;
        case TY_CLASS: throw this.broken("classIntersection", name());
        case TY_OBJECT: case TY_IFACE: shapes++; break;
        case TY_NULL: case TY_UNDEFINED: case TY_STRING: case TY_NUMBER: case TY_BOOLEAN: case TY_BIGINT: case TY_OBJECT_KW: case TY_LIT: case TY_ARRAY: case TY_TUPLE: domains++; break;
        case TY_FUNC: case 0: throw neither();
        default: others++;
      }
    }
    const narrowed = params === 1 && others === 0 && (shapes === 0 ? tops + domains > 0 : shapes === 1 && tops + domains === 0);
    if (narrowed || params === 0 && tops === 0 && shapes <= 1) return w.intersection(ids);
    throw neither();
  }
  private nonNullish(): number { return this.u.types.union([TY_STRING, TY_NUMBER, TY_BOOLEAN, TY_BIGINT, TY_OBJECT_KW].map((tag) => this.u.types.prim(tag))); }
  /** A type parameter whose constraint names both null and undefined */
  private admitsBothNullish(t: Type): boolean {
    if (!(typeFlags(t) & TF_TypeParameter)) return false;
    const bound = baseConstraint(this.u.c, t), all = bound !== 0 && typeFlags(bound) & TF_Union ? typeMembers(bound) : [];
    return all.some((m) => (typeFlags(m) & TF_Null) !== 0) && all.some((m) => (typeFlags(m) & TF_Undefined) !== 0);
  }
  /** The `{}` of the checker */
  private isTop(t: Type): boolean {
    return (typeFlags(t) & TF_Object) !== 0 && (objectFlags(t) & OF_Anonymous) !== 0 && propertiesOf(this.u.c, t).length === 0 && !hasSignatures(this.u.c, t) && indexInfosOf(this.u.c, t).length === 0;
  }
  private merged(t: Type, parts: readonly Type[]): number {
    const c = this.u.c;
    if (parts.some((m) => (objectFlags(refTarget(m)) & OF_Class) !== 0 || typeSymbol(m) !== 0 && (symbolFlags(typeSymbol(m)) & SF_Class) !== 0)) throw this.broken("classIntersection", typeText(c, t));
    for (const p of propertiesOf(c, t)) {
      if (!(typeFlags(typeOfSymbol(c, p)) & TF_Never)) continue;
      // `k?: never` that a member declares, as in a discriminated union, is meant.
      const declared = parts.some((m) => { const own = propertyOf(c, m, symbolName(p)); return own !== 0 && (typeFlags(typeOfSymbol(c, own)) & TF_Never) !== 0; });
      if (!declared) throw this.broken("neverIntersection", `member ${memberText(symbolName(p))} of ${typeText(c, t)}`);
    }
    return this.dictionary(t) || this.members(t);
  }

  // ---- machine types

  /** The kind of a machine type; 0 for any other type */
  private machine(t: Type): number {
    const brand = this.scalarBrand(t), scalar = SCALAR_BRANDS.get(this.scalarName(t));
    if (scalar !== undefined) return scalar;
    let [kind, name] = brand ? this.internalBrand(brand) : [0, ""] as const;
    if (kind === MACH_I64) kind = 0;
    if (kind === 0 && typeFlags(t) & TF_Object && objectFlags(t) & OF_Class) {
      const all = typeSymbol(t) ? declarations(typeSymbol(t)) : [];
      if (all.length === 1 && this.isInternal(all[0]!)) for (const p of propertiesOf(this.u.c, t)) if (kind === 0 && this.internalBrand(p)[0] === MACH_I64) [kind, name] = this.internalBrand(p);
    }
    if (kind !== 0 && this.u.isUser) throw new TypeRejected("TSS1040", `the machine type ${name} is std-internal; it is only available inside std`);
    return kind;
  }
  private isInternal(d: Node): boolean { return isDeclarationFile(fileOf(d)) && isStdInternalKey(this.u.keyOf(d)); }
  private internalBrand(p: Sym): readonly [number, string] {
    const brand = INTERNAL_BRANDS.get(symbolName(p));
    return brand !== undefined && declarations(p).every((d) => this.isInternal(d)) ? brand : [0, ""];
  }
  /** The brand of a type of lith:scalar, "" for any other type */
  private scalarName(t: Type): string {
    const brand = this.scalarBrand(t);
    return brand && declarations(brand).length === 1 && this.u.keyOf(declarations(brand)[0]!) === "lith:scalar" ? symbolName(brand) : "";
  }
  /** The one property of the object in `number & { … }` or `bigint & { … }`; 0 for any other type */
  private scalarBrand(t: Type): Sym {
    const parts = typeFlags(t) & TF_Intersection ? typeMembers(t) : [];
    const object = parts.length === 2 && parts.some((m) => (typeFlags(m) & (TF_Number | TF_BigInt)) !== 0) ? parts.find((m) => (typeFlags(m) & TF_Object) !== 0) : undefined;
    const all = object === undefined ? [] : propertiesOf(this.u.c, object);
    return all.length === 1 ? all[0]! : 0 as Sym;
  }

  // ---- enums whose members are all constant numbers or strings

  private enumOf(sym: Sym): { readonly def: string; readonly members: readonly EnumMember[] } {
    let known = this.enums.get(sym);
    if (known !== undefined) return known;
    const name = symbolName(sym), all = declarations(sym), d = all[0];
    if (d === undefined || all.length !== 1 || kind(d) !== K_EnumDeclaration) throw new TypeRejected("TSS1018", `enum ${name} is declared more than once (declaration merging is not allowed)`);
    const def = this.names.defKey(d);
    if (def === undefined) throw outside(`enum ${name} is declared in a place the compiler cannot refer to; move it to the top level of the module`);
    const list = members(d).map((m): EnumMember => {
      const n = nodeName(m);
      if (kind(n) !== K_Identifier && kind(n) !== K_StringLiteral) throw outside(`enum ${name} has a member with a computed name`);
      const value = this.constant(m);
      if (value === undefined) throw outside(`enum member ${name}.${text(n)} is not a constant (computed enum members are not supported)`);
      if (typeof value === "number" && !Number.isSafeInteger(value)) throw outside(`enum member ${name}.${text(n)} is ${value}: a numeric enum member must be a whole number between -(2 ** 53 - 1) and 2 ** 53 - 1; use a const for this value`);
      return { name: text(n), value };
    });
    this.enums.set(sym, known = { def, members: list });
    return known;
  }
  /** The value of an enum member; undefined for a computed one */
  constant(member: Node): string | number | undefined {
    switch (q.constantKind(this.u.c, member)) {
      case 1: return q.constantNumber(this.u.c, member);
      case 2: return q.constantText(this.u.c, member);
      default: return undefined;
    }
  }
  private enumeration(t: Type): number {
    const sym = typeSymbol(t), f = typeFlags(t);
    if (!sym) throw outside(`enum type ${typeText(this.u.c, t)} without a symbol`);
    if (f & TF_Union && symbolFlags(sym) & SF_Enum) {
      const e = this.enumOf(sym);
      return this.u.types.enumeration(e.def, "", e.members);
    }
    if (f & (TF_NumberLiteral | TF_StringLiteral) && symbolFlags(sym) & SF_EnumMember && symbolParent(sym)) {
      const e = this.enumOf(symbolParent(sym));
      return this.u.types.enumeration(e.def, symbolName(sym), e.members);
    }
    throw outside(`enum ${typeText(this.u.c, t)} has computed members (only constant number / string members are supported)`);
  }
}
