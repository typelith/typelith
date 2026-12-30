// @typelith/compiler/fe lib → std binding of t5-bind: while lowering calls / new / property reads in the same pass, T5Binder asks here and emits
// the node pointing to the std implementation in one step, with arguments packed once by the implementation signature. Only reads StdIndex (`__lib_*` exports) and the segment's own structure.
// Lib path P (libPathOfExpr in stdlib.ts): a lib global X, a static member chain `X.a` rooted at it (`Intl.NumberFormat`), or a read of a const binding
// that aliases a lib path (`const N = Number`, libAliasesOf). How T5Binder uses it:
//   1. `r.m(args)`: r's lib path is P and there is a function implementation of `P.m` (or `P.m call`), or P is a std class with static method m (staticCall)
//      → HK_CALL_DIRECT(impl, args); r is dropped, the alias root stays as a leading item of HK_SEQ (it may be in the temporal dead zone; member chains go to the root too).
//      Otherwise by the type owner of r (every union member has an owner, ownerParts): with one owner O having `O.prototype.m` (ownerMethod)
//      → HK_CALL_DIRECT(impl, [r, ...args]); with several owners each implemented, call them in type-test branches (dispatchUnion).
//   2. `r.m` (read, propRead): same keys; a constant implementation → HK_GLOBAL_GET(impl), a function (accessor) → call it with the same arguments, a static lib method
//      as a value → the static closure of the implementation.
//   3. `P(args)`: `P call` (callImpl) → HK_CALL_DIRECT; `new P(args)`: `P new` (newImpl) → HK_CALL_DIRECT, P a std class
//      → HK_NEW_DIRECT(it); direct call of a function declared in lib (libFuncImpl) → call the implementation.
//   4. After the traversal, imports of lib globals X that themselves have a value / class / function implementation (`X`) are retargeted to it (retargetImports).
// Arguments: T5Binder lowers them flat first (REST_FLAT) and packFlat packs rest arguments once by the implementation signature; with a dynamic spread (the last argument is an array to flatten)
// fixed parameters take elements one by one (checked by parameter type) and the rest parameter slices. Newly imported types come into this segment's table from the program types of the implementation declaration;
// the implementation's type parameters differ from the lib signature's, so rewritten calls carry no type arguments (class construction keeps them: lib class and implementation class are the same type).
// No node:* dependency, no TS enum, no mutable module state.

import { NO_TYPE, splitDefKey, type BindingId, type DefKey, type DefRef, type ExprId, type LocalTypeId, type ModuleKey, type NodeId, type StmtId } from "../../../hir/ids.ts";
import type { HirEditor } from "../../../hir/tree/ops.ts";
import { CONV_CHECK, VAR_CONST } from "../../../hir/schema.ts";
import { BIND_TEMP, IMP_CLASS, IMP_FUNC, IMP_VALUE, defRefIndex, isImportDefRef, makeLocalDefRef, type WorkSeg } from "../../../hir/tree/segment.ts";
import { TY_CLASS, TY_FUNC, TY_OBJECT, TY_POLY_THIS, TY_TPARAM, TY_UNION, TypeTable } from "../../../hir/types/types.ts";
import type { ForeignTypeImporter, ProgramIndex } from "../../assemble/program.ts";
import {
  ADMITTED_OWNERS, StdIndex, admitsOfObjectType, libAliasRootOf, libAliasesOf, libArrayIfaceMemberKey, libMemberName, libOwnersOfType,
  libPathOfExpr, stdLibKey, type StdBindTarget,
} from "../../assemble/stdlib.ts";
import {
  INTR_ARRAY_IS_ARRAY, INTR_IS_BIGINT, INTR_IS_BOOLEAN, INTR_IS_FUNCTION, INTR_IS_NUMBER, INTR_IS_STRING,
} from "./t5-libbind.ts";
import { extractExpandedSigPlan } from "../../shared/typemodel.ts";
import { langConcat, langSlice, type LangCall } from "./t5-lang.ts";
import { resolveStaticClassMethodDeclInProgram } from "./t5-members.ts";
import { packRestArgs } from "./t5-rest.ts";

export interface StdBindEnv {
  /** Module keys of lib files (`ProjectSpec.libFileSet`) */
  readonly libModules: ReadonlySet<ModuleKey>;
  readonly index: StdIndex;
}

/** Reference to a std implementation declaration in this segment and its type (of this segment) */
export interface StdImpl {
  readonly ref: DefRef;
  readonly type: LocalTypeId;
  readonly def: DefKey;
}

/** Binding of a lib member read (`r.m`): constant / static method as a value / instance accessor (with receiver) / static accessor */
export interface StdPropRead {
  readonly kind: "global" | "closure" | "method" | "getter" | "static-getter";
  readonly impl: StdImpl;
  /** Bound by the owner of the receiver type (`O.prototype.m`), not a static member on a lib path */
  readonly withRecv: boolean;
}

/** Binding of `new P(…)`: the `P new` function, or a std class (ctorType: signature of the first explicit constructor up the chain, NO_TYPE for no parameters) */
export type StdNew =
  | { readonly kind: "function"; readonly impl: StdImpl }
  | { readonly kind: "class"; readonly impl: StdImpl; readonly ctorType: LocalTypeId };

function importKindOf(t: StdBindTarget): number {
  return t.kind === "class" ? IMP_CLASS : t.kind === "function" || t.kind === "method" ? IMP_FUNC : IMP_VALUE;
}

/** Type test of an owner (for union receiver dispatch): primitives by typeof, arrays by Array.isArray; other owners have no test (only the final else) */
function ownerTestOf(owner: string): number | undefined {
  switch (owner) {
    case "String": return INTR_IS_STRING;
    case "Number": return INTR_IS_NUMBER;
    case "Boolean": return INTR_IS_BOOLEAN;
    case "Function": return INTR_IS_FUNCTION;
    case "BigInt": return INTR_IS_BIGINT;
    case "Array": return INTR_ARRAY_IS_ARRAY;
    default: return undefined;
  }
}

/**
 * The members of primitives, arrays and functions that std implements as a function computing the value (`O.prototype.m` in lib is a property). Every other function under `O.prototype` is a
 * method: reading it gives the function. The type of the read does not tell: with a key of a union type it covers several members.
 */
const LIB_ACCESSORS: ReadonlySet<string> = new Set(["length", "name", "raw"]);

/** Primitive owners (primitiveTypeOf yields their primitive type) */
function isPrimitiveOwner(owner: string): boolean {
  return owner === "String" || owner === "Number" || owner === "Boolean" || owner === "BigInt";
}

/**
 * The "not primitive" part of an owner grouping: when the receiver type is an object type with a primitive admission mask, primitives dispatch by their own owners and
 * other values take the ordinary member access given by the caller (dispatch / shape table). It has no type test and is the else.
 */
export const OBJECT_PART = "";

export class StdBinder {
  private readonly work: WorkSeg;
  private readonly types: TypeTable;
  private readonly program: ProgramIndex;
  private readonly ed: HirEditor;
  private readonly lang: LangCall;
  private readonly importer: ForeignTypeImporter;
  private readonly index: StdIndex;
  private readonly libModules: ReadonlySet<ModuleKey>;
  /** const aliases (libAliasesOf): taken once from TIR before lowering (same copy as T5Base) */
  private readonly aliases: Map<number, string>;
  private tempSeq = 0;

  constructor(
    work: WorkSeg,
    types: TypeTable,
    program: ProgramIndex,
    env: StdBindEnv,
    ed: HirEditor,
    lang: LangCall,
    importer: ForeignTypeImporter,
    aliases?: Map<number, string>,
  ) {
    this.work = work;
    this.types = types;
    this.program = program;
    this.ed = ed;
    this.lang = lang;
    this.importer = importer;
    this.index = env.index;
    this.libModules = env.libModules;
    this.aliases = aliases ?? libAliasesOf(work, env.libModules);
  }

  /** Lib path of an expression (unlowered TIR) */
  pathOf(id: NodeId): string | undefined {
    return libPathOfExpr(this.work, id, this.libModules, this.aliases);
  }

  /** The read still to be evaluated in a lib path expression discarded by rebinding: the read of an alias const root (may be in the temporal dead zone) */
  aliasRoot(id: NodeId): NodeId | undefined {
    return libAliasRootOf(this.work, id, this.aliases);
  }

  /** Reference in this segment to the implementation declaration in the program (undefined when the std module is not in the module graph, i.e. no program closure; no rewrite) */
  private implOfDef(def: DefKey, kind: number): StdImpl | undefined {
    const decl = this.program.decls.resolveAndGet(def);
    if (decl === undefined) return undefined;
    const type = this.importer.importType(decl.moduleKey, decl.localTypeId);
    const { moduleKey, declPath } = splitDefKey(def);
    if (moduleKey === this.work.moduleKey) {
      return { ref: makeLocalDefRef(decl.declIndex), type, def };
    }
    return { ref: this.work.addImport(moduleKey, declPath, kind, type), type, def };
  }

  private implOf(t: StdBindTarget | undefined): StdImpl | undefined {
    return t !== undefined ? this.implOfDef(t.def, importKindOf(t)) : undefined;
  }

  private fnTarget(key: string): StdBindTarget | undefined {
    const t = this.index.lib.get(key);
    return t !== undefined && (t.kind === "function" || t.kind === "method") ? t : undefined;
  }

  /** Constructor signature of a std class (type of this segment): the first explicit constructor up the chain; NO_TYPE if none (no parameters) */
  private ctorTypeOf(classDef: DefKey): LocalTypeId {
    for (let def: DefKey | undefined = classDef, depth = 0; def !== undefined && depth < 64; depth++) {
      const cls = this.program.classes.getClass(def);
      if (cls === undefined) return NO_TYPE;
      if (cls.ctorDeclId !== undefined) {
        const d = this.program.decls.getDecl(cls.ctorDeclId);
        return d !== undefined ? this.importer.importType(d.moduleKey, d.localTypeId) : NO_TYPE;
      }
      def = cls.superDef;
    }
    return NO_TYPE;
  }

  /** Implementation of a static call `P.m(…)` on lib path P: the function `P.m` / `P.m call`, or static method m when P is a std class */
  staticCall(path: string, name: string): StdImpl | undefined {
    const key = libMemberName(name);
    if (key === undefined) return undefined;
    const member = `${path}.${key}`;
    const fn = this.fnTarget(member) ?? this.fnTarget(stdLibKey(member, "call"));
    if (fn !== undefined) return this.implOf(fn);
    const cls = this.index.lib.get(path);
    if (cls === undefined || cls.kind !== "class") return undefined;
    const d = resolveStaticClassMethodDeclInProgram(this.program, cls.def, name);
    return d !== undefined ? this.implOfDef(d.defKey, IMP_FUNC) : undefined;
  }

  /** `P(…)`: the `P call` function implementation */
  callImpl(path: string): StdImpl | undefined {
    return this.implOf(this.fnTarget(stdLibKey(path, "call")));
  }

  /** `new P(…)`: the `P new` function implementation, or a std class */
  newImpl(path: string): StdNew | undefined {
    const fn = this.fnTarget(stdLibKey(path, "new"));
    if (fn !== undefined) {
      const impl = this.implOf(fn);
      return impl !== undefined ? { kind: "function", impl } : undefined;
    }
    const cls = this.index.lib.get(path);
    if (cls === undefined || cls.kind !== "class") return undefined;
    const impl = this.implOf(cls);
    return impl !== undefined ? { kind: "class", impl, ctorType: this.ctorTypeOf(cls.def) } : undefined;
  }

  /** The direct call target is a function declared (imported) from a lib module and std implements it */
  libFuncImpl(target: DefRef): StdImpl | undefined {
    if (!isImportDefRef(target)) return undefined;
    const imp = this.work.getImport(defRefIndex(target));
    if (!this.libModules.has(imp.moduleKey)) return undefined;
    return this.implOf(this.fnTarget(imp.declPath));
  }

  /**
   * Groups the receiver type by owner (member by member for unions): owner → member types under it. Beside an owner with a type test, the objects without a library function of their own
   * (user classes, structural types, library classes) are the object part. undefined when binding by owner is impossible: null / undefined, or no member belongs to an owner.
   */
  ownerParts(typeId: LocalTypeId, method?: string): Map<string, LocalTypeId[]> | undefined {
    const e = this.types.getType(typeId);
    const members = e !== undefined && e.tag === TY_UNION ? e.members : [typeId];
    const out = new Map<string, LocalTypeId[]>();
    const owners = new Set<string>();
    const objects: LocalTypeId[] = [];
    const add = (o: string, t: LocalTypeId): void => {
      const list = out.get(o);
      if (list === undefined) out.set(o, [t]);
      else list.push(t);
    };
    for (let i = 0; i < members.length; i++) {
      owners.clear();
      libOwnersOfType(this.types, members[i]!, this.libModules, owners);
      if (owners.size === 1) {
        const [o] = owners;
        add(o!, members[i]!);
        continue;
      }
      // Members whose values span several primitive owners (mixed number/string enum): split by primitive type, as for a union; with a non-primitive owner, binding by owner is impossible.
      if (owners.size > 1) {
        for (const o of owners) if (!isPrimitiveOwner(o)) return undefined;
        for (const o of owners) add(o, this.primitiveTypeOf(o));
        continue;
      }
      const me = this.types.getType(TypeTable.unwrapLocalType(this.types, members[i]!));
      // Type parameter: its values belong to the constraint; group by the constraint (`.length` on `T extends string | readonly unknown[]`).
      if (me?.tag === TY_TPARAM) {
        const sub = me.constraint !== NO_TYPE ? this.ownerParts(me.constraint, method) : undefined;
        if (sub === undefined) return undefined;
        for (const [o, ts] of sub) for (const t of ts) add(o, o === OBJECT_PART ? members[i]! : t);
        continue;
      }
      if (me?.tag === TY_CLASS || me?.tag === TY_POLY_THIS) { objects.push(members[i]!); continue; }
      // Object type that admits primitives: primitives in the mask go to their own owners, the rest is the object part.
      const admits = admitsOfObjectType(this.types, TypeTable.unwrapLocalType(this.types, members[i]!), this.libModules);
      if (admits === undefined) return undefined;
      if (method !== undefined && this.ownerMethod("Array", method) !== undefined) {
        add("Array", this.types.internArray(this.types.internUnknown(), false));
      } else if (admits === 0) { objects.push(members[i]!); continue; }
      for (const [bit, owner] of ADMITTED_OWNERS) if ((admits & bit) !== 0) add(owner, this.primitiveTypeOf(owner));
      add(OBJECT_PART, members[i]!);
    }
    const untested = [...out.keys()].filter(o => o !== OBJECT_PART && ownerTestOf(o) === undefined);
    if (untested.length === out.size) return objects.length > 0 ? undefined : out;
    for (const o of untested) { objects.push(...out.get(o)!); out.delete(o); }
    for (const t of objects) add(OBJECT_PART, t);
    return out;
  }

  /** Primitive type of a primitive owner (narrowed type of its dispatch arm) */
  private primitiveTypeOf(owner: string): LocalTypeId {
    const t = this.types;
    return owner === "String" ? t.internString() : owner === "Number" ? t.internNumber() : owner === "Boolean" ? t.internBoolean() : t.internBigInt();
  }

  /** Implementation of instance method `O.prototype.m` of owner O */
  ownerMethod(owner: string, name: string): StdImpl | undefined {
    const key = libMemberName(name);
    return key === undefined ? undefined : this.implOf(this.fnTarget(`${owner}.prototype.${key}`));
  }

  /**
   * Member read `r.m` (r not lowered; rPath is its lib path): the implementation of `P.m`, or `O.prototype.m` of the only owner of r's type (recvTy);
   * classes are not bound. resTy is the result type of the read (a function type for a static lib method as a value).
   */
  propRead(
    rPath: string | undefined,
    recvTy: LocalTypeId,
    name: string,
    resTy: LocalTypeId,
    getParts?: () => Map<string, LocalTypeId[]> | undefined,
  ): StdPropRead | undefined {
    const key = libMemberName(name);
    if (key === undefined) return undefined;
    let cachedParts: Map<string, LocalTypeId[]> | undefined;
    let partsLoaded = false;
    const partsOf = (): Map<string, LocalTypeId[]> | undefined => {
      if (getParts !== undefined) return getParts();
      if (!partsLoaded) {
        partsLoaded = true;
        cachedParts = this.ownerParts(recvTy);
      }
      return cachedParts;
    };
    let t = rPath !== undefined ? this.index.lib.get(`${rPath}.${key}`) : undefined;
    let withRecv = false;
    // Members declared by lib interfaces that extend Array (`s.raw`, `m.index`) come before the Array owner.
    const own = t === undefined ? libArrayIfaceMemberKey(this.types, recvTy, this.libModules, key) : undefined;
    if (own !== undefined && this.index.lib.has(own)) {
      t = this.index.lib.get(own);
      withRecv = true;
    }
    if (t === undefined) {
      const parts = partsOf();
      const owner = parts !== undefined && parts.size === 1 ? parts.keys().next().value : undefined;
      const memberKey = owner !== undefined ? `${owner}.prototype.${key}` : undefined;
      t = memberKey === undefined ? undefined : this.index.methodValueLang.get(memberKey) ?? this.index.lib.get(memberKey);
      withRecv = true;
    }
    if (t === undefined || t.kind === "class") return undefined;
    const impl = this.implOf(t);
    if (impl === undefined) return undefined;
    // An instance member constant does not depend on the receiver.
    if (t.kind === "const" || t.kind === "let") return { kind: "global", impl, withRecv };
    // Static lib method as a value (`indirect(Math.min)`, `[…].map(Math.sqrt)`): the implementation's static closure, not a call.
    if (!withRecv && t.kind === "function" && this.isFunctionType(resTy)) return { kind: "closure", impl, withRecv };
    if (withRecv && !LIB_ACCESSORS.has(key)) return { kind: "method", impl, withRecv };
    return { kind: withRecv ? "getter" : "static-getter", impl, withRecv };
  }

  /** Function type (TY_FUNC, an object type with call signatures, or a union of them): a lib member reading a function value */
  private isFunctionType(t: LocalTypeId): boolean {
    const e = this.types.getType(TypeTable.unwrapLocalType(this.types, t));
    if (e?.tag === TY_UNION) return e.members.every(m => this.isFunctionType(m));
    return e?.tag === TY_FUNC || (e?.tag === TY_OBJECT && e.callSignatures.length > 0);
  }

  /**
   * Packs flat arguments (once) by the implementation signature, then hands them to mk to build the call. With spreadTail (the last argument is an array to flatten) the argument count is only known at run time:
   * all arguments are concatenated into a temporary array, fixed parameters take elements one by one (checked by parameter type) and the rest parameter slices, as t5-calls does for dynamic spread of direct calls.
   */
  packFlat(resTy: LocalTypeId, args: readonly ExprId[], spreadTail: boolean, implType: LocalTypeId, mk: (a: readonly ExprId[]) => ExprId): ExprId {
    const ed = this.ed, types = this.types;
    if (!spreadTail) return mk(packRestArgs(ed, types, args, implType));
    const unknownTy = types.internUnknown();
    const arrTy = types.internArray(unknownTy, false);
    const numTy = types.internNumber();
    const elemTy = types.internUnion([unknownTy, types.internUndefined()]);
    const fixed = args.slice(0, -1);
    const tail = args[args.length - 1]!;
    const combined = fixed.length === 0 ? tail : langConcat(this.lang, ed, types, arrTy, [ed.arrayLit(arrTy, fixed) as ExprId, tail]);
    const bind = this.work.addBind(`$t5_std${this.tempSeq++}`, arrTy, BIND_TEMP);
    const stmts: StmtId[] = [ed.letStmt(bind, combined, VAR_CONST) as StmtId];
    const plan = extractExpandedSigPlan(types, implType);
    const out: ExprId[] = [];
    for (let i = 0; i < (plan?.fixedParamTypes.length ?? 0); i++) {
      const p = plan!.fixedParamTypes[i]!;
      out.push(ed.convert(p !== NO_TYPE ? p : unknownTy, CONV_CHECK, ed.elem(elemTy, ed.localGet(arrTy, bind) as ExprId, ed.litNum(numTy, i) as ExprId) as ExprId) as ExprId);
    }
    if (plan === undefined || plan.hasRest) {
      const at = plan?.fixedParamTypes.length ?? 0;
      out.push(langSlice(this.lang, ed, types, plan?.hasRest === true ? plan.restArrayType : arrTy, ed.localGet(arrTy, bind) as ExprId, at));
    }
    return ed.blockExpr(resTy, stmts, mk(out)) as ExprId;
  }

  /**
   * `r.m(args)` on a union receiver (`string | number[]`) (args flat, no dynamic spread): when every owner O has an implementation of `O.prototype.m`,
   * store receiver and arguments in temporaries and call each implementation in type-test branches (`is.string(r) ? String$m(r, …) : Array$m(r, …)`). At most one owner may lack a type test
   * and it is the else. undefined when dispatch is impossible (left to method dispatch).
   */
  dispatchUnion(
    resTy: LocalTypeId, recv: ExprId, args: readonly ExprId[], name: string, parts: Map<string, LocalTypeId[]>,
    objectPart?: (recv: ExprId, args: readonly ExprId[]) => ExprId, spreadTail = false,
  ): ExprId | undefined {
    return this.dispatchByOwner(resTy, () => recv, args, parts, (owner) => this.ownerMethod(owner, name), objectPart, spreadTail);
  }

  /** Snapshot a structural callee before arguments, only on the object arm. The other arms call their std
   * implementations directly: reading an immediate number/boolean as a heap object's property is invalid.
   * recv builds reads of an already evaluated receiver; undefined in a std arm is never called. */
  objectMethodRead(
    resTy: LocalTypeId, recv: () => ExprId, name: string, parts: Map<string, LocalTypeId[]>, objectPart: () => ExprId,
  ): ExprId | undefined {
    const tests: number[] = [];
    for (const owner of parts.keys()) {
      if (owner === OBJECT_PART) continue;
      const test = ownerTestOf(owner);
      if (test === undefined || this.ownerMethod(owner, name) === undefined) return undefined;
      tests.push(test);
    }
    if (tests.length === 0) return undefined;
    let out = objectPart();
    for (let i = tests.length - 1; i >= 0; i--) {
      out = this.ed.cond(resTy, this.ed.intrinsic(this.types.internBoolean(), tests[i]!, [recv()]),
        this.ed.litUndef(this.types.internUndefined()), out);
    }
    return out;
  }

  /**
   * Member read `r.m` dispatched by owner (receiver is an object type that admits primitives): primitives call their owner's accessor implementation
   * (`String.prototype.length` → `__lib_String$prototype$length(r)`), the object part takes objectPart (ordinary member read). recv is called (lowering the receiver)
   * only after dispatch is known possible; otherwise undefined and nothing is lowered.
   */
  dispatchPropRead(resTy: LocalTypeId, recv: () => ExprId, name: string, parts: Map<string, LocalTypeId[]>, objectPart: (recv: ExprId) => ExprId): ExprId | undefined {
    if (!parts.has(OBJECT_PART)) return undefined;
    const key = libMemberName(name);
    if (key === undefined || !LIB_ACCESSORS.has(key)) return undefined; // a method as a value is found by the property tables
    const getter = (owner: string): StdImpl | undefined => {
      const t = this.index.lib.get(`${owner}.prototype.${key}`);
      return t === undefined || t.kind !== "function" ? undefined : this.implOf(t);
    };
    return this.dispatchByOwner(resTy, recv, [], parts, getter, (r) => objectPart(r));
  }

  private dispatchByOwner(
    resTy: LocalTypeId, recv: () => ExprId, args: readonly ExprId[], parts: Map<string, LocalTypeId[]>,
    implOf: (owner: string) => StdImpl | undefined, objectPart: ((recv: ExprId, args: readonly ExprId[]) => ExprId) | undefined, spreadTail = false,
  ): ExprId | undefined {
    const ed = this.ed, types = this.types, work = this.work;
    type Arm = { readonly test: number | undefined; readonly impl: StdImpl | undefined; readonly narrow: LocalTypeId };
    const arms: Arm[] = [];
    let untested = 0;
    for (const [owner, members] of parts) {
      const test = owner === OBJECT_PART ? undefined : ownerTestOf(owner);
      if (test === undefined && ++untested > 1) return undefined;
      const impl = owner === OBJECT_PART ? undefined : implOf(owner);
      if (owner === OBJECT_PART ? objectPart === undefined : impl === undefined) return undefined;
      arms.push({ test, impl, narrow: members.length === 1 ? members[0]! : types.internUnion(members) });
    }
    arms.sort((a, b) => (a.test === undefined ? 1 : 0) - (b.test === undefined ? 1 : 0)); // the one without a test is the else
    const stmts: StmtId[] = [];
    const temp = (e: ExprId): { readonly bind: BindingId; readonly type: LocalTypeId } => {
      const type = work.typeOf(e as NodeId);
      const bind = work.addBind(`$t5_std${this.tempSeq++}`, type, BIND_TEMP);
      stmts.push(ed.letStmt(bind, e, VAR_CONST) as StmtId);
      return { bind, type };
    };
    const r = temp(recv()); // the receiver is lowered only once all arms can dispatch (the caller may fall back to an ordinary member read)
    const as = args.map((a) => temp(a));
    let out: ExprId | undefined;
    for (let i = arms.length - 1; i >= 0; i--) {
      const arm = arms[i]!;
      const recvArg = ed.localGet(arm.narrow, r.bind) as ExprId;
      // A structural signature may accept a broader argument than the selected implementation.
      // Check fixed arguments inside its arm, after the receiver test.
      const signature = arm.impl && extractExpandedSigPlan(types, arm.impl.type);
      const plan = spreadTail ? undefined : signature;
      const params = parts.has(OBJECT_PART) ? plan?.fixedParamTypes : undefined;
      // JS ignores arguments past the implementation's parameters (`h.join("a", "b")` on a structural `join` whose value is
      // an array); the temps above have evaluated them already.
      const passed = plan !== undefined && !plan.hasRest ? as.slice(0, Math.max(0, plan.fixedParamTypes.length - 1)) : as;
      const argExprs = passed.map((a, j) => {
        const value = ed.localGet(a.type, a.bind) as ExprId;
        const target = params?.[j + 1];
        return target === undefined || target === NO_TYPE || target === a.type ? value : ed.convert(target, CONV_CHECK, value);
      });
      // A structural method can share a name with a std method but disagree on its
      // result (e.g. map(number): number versus Array.map). Keep the implementation
      // result on the direct call and check it before joining the structural arm.
      const actual = parts.has(OBJECT_PART) && signature && signature.returnType !== NO_TYPE ? signature.returnType : resTy;
      const direct = arm.impl === undefined
        ? objectPart!(recvArg, argExprs)
        : this.packFlat(actual, [recvArg, ...argExprs], spreadTail, arm.impl.type, (packed) => ed.callDirect(actual, arm.impl!.ref, packed));
      const call = actual === resTy ? direct : ed.convert(resTy, CONV_CHECK, direct);
      out = out === undefined
        ? call
        : ed.cond(resTy, ed.intrinsic(types.internBoolean(), arm.test!, [ed.localGet(r.type, r.bind) as ExprId]) as ExprId, call, out) as ExprId;
    }
    return ed.blockExpr(resTy, stmts, out!) as ExprId;
  }

  /** After the traversal: implementations of lib globals themselves; imports are retargeted to the implementation declarations (types keep the lib view) */
  retargetImports(): number {
    let n = 0;
    for (let i = 0; i < this.work.importCount; i++) {
      const imp = this.work.getImport(i);
      if (!this.libModules.has(imp.moduleKey)) continue;
      const t = this.index.lib.get(imp.declPath);
      if (t === undefined || this.program.decls.resolveAndGet(t.def) === undefined) continue;
      const { moduleKey, declPath } = splitDefKey(t.def);
      this.work.retargetImport(i, moduleKey, declPath, importKindOf(t));
      n++;
    }
    return n;
  }
}
