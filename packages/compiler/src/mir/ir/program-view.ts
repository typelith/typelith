import { numericSemantics } from "../../util/numeric-semantics.ts";
import type { TargetFacts } from "../../util/target.ts";
// The read-only whole-program view of @typelith/compiler/mir: M1 queries constructors, M3-M5 query whole-program facts.
// It narrows the type pool, declaration table and frozen class hierarchy to the questions the back end asks; unit tests can give a hand-written implementation.

import { mayShadowUnder } from "../../fe/assemble/shadow-writes.ts";
import { CertScratch } from "../verification/cert-scratch.ts";
import { compareLex, INTERNAL_KEY_PREFIX, isInternalKey, WELLKNOWN_KEY_PREFIX, asGlobalDeclId, asLocalTypeId, splitDefKey, type DefKey, type ModuleKey, type ProgramTypeId } from "../../hir/ids.ts";
import { HK_LIT_BOOL, HK_LIT_NULL, HK_LIT_NUM, HK_LIT_STR } from "../../hir/schema.ts";
import { readLitBool, readLitNum, readLitStr } from "../../hir/tree/ops.ts";
import type { TypeEntry } from "../../hir/types/types.ts";
import { BIND_FLAG_HAS_DEFAULT, DECL_CTOR, DECL_FLAG_AMBIENT, DECL_FLAG_ANONYMOUS, DECL_FLAG_ASYNC, DECL_FLAG_DEFINITELY_INIT, DECL_FLAG_STORES_NAME, DECL_GETTER, DECL_GLOBAL, DECL_METHOD, type ReadableSeg, DECL_FIELD, DECL_FLAG_ABSTRACT, DECL_FLAG_FN_PROTOTYPE, DECL_FLAG_GENERATOR, DECL_FLAG_LITERAL, DECL_FLAG_STATIC } from "../../hir/tree/segment.ts";
import type { BindingId } from "../../hir/ids.ts";
import type { TypeContext } from "../../hir/types/template-match.ts";
import type { AssembledProgram } from "../../fe/assemble/program.ts";
import { DECL_SHADOW } from "../../fe/assemble/decls.ts";
import { libMemberName, stdLibKey } from "../../fe/assemble/stdlib.ts";
import { METHOD_OWNERS, stdMembersOf, stdObjectMembersOf, type MethodOwner, type StdBinding } from "../../hir/shared/method-owners.ts";
import { REP_VALUE } from "./ops.ts";
import { fieldDeletable, fieldStorageRep, objectFieldSlot } from "./object-layout.ts";
import { classDefOf, funcSigOf, type TypeLookup } from "./type-class.ts";

/** The first explicit constructor up the parent chain (an implicit constructor forwards its arguments to the parent). */
export function ctorOf(view: ProgramView, cls: ClassView): string | undefined {
  for (let c: ClassView | undefined = cls; c !== undefined; c = c.superDef !== undefined ? view.classInfo(c.superDef) : undefined) {
    if (c.ctorDefKey !== undefined) return c.ctorDefKey;
  }
  return undefined;
}

/** The constructor entry of a native class: its body-less (ambient) DECL_CTOR; Rust allocates and returns the object. */
export function nativeCtorEntry(view: ProgramView, cls: string): string | undefined {
  const def = view.classInfo(cls)?.ctorDefKey;
  return def !== undefined && ((view.decl(def)?.flags ?? 0) & DECL_FLAG_AMBIENT) !== 0 ? def : undefined;
}

export interface DeclView {
  readonly ownerDef?: string | undefined;
  readonly entryExport: boolean;
  readonly defKey: string;
  readonly moduleKey: string;
  readonly kind: number;
  readonly flags: number;
  /** ProgramTypeId. */
  readonly type: number;
}

/** A static member declared by the class itself (ProgramView.staticMembers): property name and declaration. */
export interface StaticMemberView {
  readonly name: string;
  readonly decl: DeclView;
}

/** Built-in Error identities in the standard library index. */
const STD_ERROR_LIBS: readonly string[] = ["Error", "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError", "SuppressedError", "AggregateError"];

export type FieldDefault = string | undefined;

export interface FieldView {
  readonly fieldDefKey?: DefKey;
  readonly name: string;
  /** The class that declares the field (a subclass may declare its own `#x`: two slots, same name, different declaring class). */
  readonly ownerDef: string;
  /** Slot number (including inherited fields). */
  readonly slot: number;
  /** Ordinal in the class field table (including the inherited prefix, ClassFieldSlot.ordinal): subclasses recognize inherited slots by it. */
  readonly ordinal: number;
  /** ProgramTypeId. */
  readonly type: number;
  /**
   * One slot with different types in the class hierarchy (declared by the parent, redeclared by a subclass with `override`): the slot is
   * always Value (the storage representation can take neither narrow one; parent methods write by the parent type, subclasses read by theirs, R1' checks at the read).
   */
  readonly mixed: boolean;
  /** The storage slot can be observed before the constructor writes it. */
  readonly mayBeUninitialized: boolean;
  /**
   * Not a JS-visible own property: `#x` (hash-private) and the hidden capture fields `$cap$x` / `$box$x` of literal classes
   * (DECL_FLAG_PRIVATE fields added by t6-closures). Dynamic read / write / `in` / `Object.keys` do not see them. TS `private` is an
   * ordinary property in JS and does not count.
   */
  readonly hidden: boolean;
  readonly inherited: FieldInherited | undefined;
  /**
   * Narrow storage: every value the slot can hold has the declared type — a compiled write of anything but a
   * pointer of that type is checked (m4-legalize-rep, narrowStoreProven in verify.ts), by-name and reflective writes are (m5-tables),
   * no read precedes the constructor's write (not `mayBeUninitialized`), one type across the hierarchy (not `mixed`), never deleted (not `fieldDeletable`) and no built-in Error default. The certificate
   * takes it as a trusted oracle (verify.ts `narrowFieldOracle`), like `top`.
   */
  readonly narrowStorage: boolean;
  readonly literal?: number | boolean | "" | null | undefined;
}

/** Built-in Error default and enumerability when the field is written. */
export interface FieldInherited {
  readonly value: FieldDefault;
  readonly enumerable: boolean;
}

export interface MethodView {
  readonly name: string;
  readonly defKey: string;
  readonly ownerDef: string;
  readonly isStatic: boolean;
  readonly isPrivate: boolean;
  /** Abstract method: no body, no direct entry, no adapter entry, not in dispatch tables (abstract classes are never instantiated). */
  readonly isAbstract: boolean;
}

/** By-name member index of a class (built once per class: the property tables ask every class for every name, and linear find would cost classes × names × members). */
export interface ClassIndex {
  /** The first visible (non-hidden) field. */
  readonly field: ReadonlyMap<string, FieldView>;
  /** The first non-static method. */
  readonly method: ReadonlyMap<string, MethodView>;
  readonly getter: ReadonlyMap<string, AccessorView>;
  readonly setter: ReadonlyMap<string, AccessorView>;
}

export function classIndexOf(fields: readonly FieldView[], methods: readonly MethodView[], accessors: readonly AccessorView[]): ClassIndex {
  const field = new Map<string, FieldView>();
  for (const f of fields) if (!f.hidden && !field.has(f.name)) field.set(f.name, f);
  const method = new Map<string, MethodView>();
  for (const m of methods) if (!m.isStatic && !method.has(m.name)) method.set(m.name, m);
  const getter = new Map<string, AccessorView>();
  const setter = new Map<string, AccessorView>();
  for (const a of accessors) {
    const into = a.kind === "getter" ? getter : setter;
    if (!into.has(a.name)) into.set(a.name, a);
  }
  return { field, method, getter, setter };
}

export interface ClassView {
  readonly defKey: string;
  readonly moduleKey: string;
  readonly name: string;
  readonly superDef: string | undefined;
  readonly fields: readonly FieldView[];
  readonly ctorDefKey: string | undefined;
  /** Visible instance methods of the class (including inherited, resolved by name to the final implementation). */
  readonly methods: readonly MethodView[];
  /** Visible instance accessors of the class (including inherited; the most derived implementation per (name, kind)). */
  readonly accessors: readonly AccessorView[];
  /**
   * Own enumerable string keys (data properties, closure fields, methods, accessors, in JS own key order) of an object literal class
   * (DECL_FLAG_LITERAL); undefined for ordinary classes (their instances' own keys are the non-hidden fields).
   */
  readonly literalKeys: readonly string[] | undefined;
  /** The static members of the library's object of this class (`Math.max`), which are own members of the object (stdObjectMembersOf). */
  readonly library?: ReadonlyMap<string, StdBinding> | undefined;
  /** The built-in Error or a class that extends it. */
  readonly error: boolean;
  readonly index: ClassIndex;
}

/**
 * The JS-visible name of a class (`K.name`, class name table, console prefix): anonymous classes (DECL_FLAG_ANONYMOUS: class expressions
 * without a name, classes synthesized by t6-classes) give "" (`(class {}).name === ""`); a class really named `$class` in source keeps it (never guess by name).
 */
export function jsName(name: string, flags: number): string {
  if ((flags & DECL_FLAG_ANONYMOUS) !== 0) return "";
  if (isInternalKey(name)) return name.slice(INTERNAL_KEY_PREFIX.length);
  // Members keyed by a well-known symbol (property key encoded as WELLKNOWN_KEY_PREFIX + name): JS names the function `[Symbol.<name>]`
  return name.startsWith(WELLKNOWN_KEY_PREFIX) ? `[Symbol.${name.slice(WELLKNOWN_KEY_PREFIX.length)}]` : name;
}

/**
 * The field named `name` on class `cls` (the slot of `field.get / set`): a hierarchy can hold several fields of one name (the `#x` of parent and subclass;
 * the front end upcasts the `#x` receiver to the declaring class, so the class on the op is the declaring one): the class's own first, then inherited ones.
 */
export function fieldNamed(cls: ClassView, name: string): FieldView | undefined {
  return cls.fields.find((f) => f.name === name && f.ownerDef === cls.defKey) ?? cls.fields.find((f) => f.name === name);
}

/** Accessors of a class, by property name and kind (including inherited, the most derived implementation). */
export function findAccessor(cls: ClassView, kind: "getter" | "setter", prop: string): AccessorView | undefined {
  return (kind === "getter" ? cls.index.getter : cls.index.setter).get(prop);
}

export interface AccessorView {
  /** Property name (getter and setter share it; told apart by kind). */
  readonly name: string;
  readonly kind: "getter" | "setter";
  readonly defKey: string;
}

export interface GlobalView {
  readonly defKey: string;
  readonly moduleKey: string;
  /** ProgramTypeId. */
  readonly type: number;
}

export interface ModuleOverloads {
  readonly calls: Map<number, string>;
  readonly entries: Map<string, Set<string>>;
}

/** A std function found as a member by name. `takesSelf`: the receiver is its first parameter; `constructor` has none. */
export interface StdMemberView {
  readonly name: string;
  readonly defKey: string;
  readonly takesSelf: boolean;
}

export interface ProgramView {
  /** Undefined when the width is unknown: number passes then use binary64, and the MIR certificate rejects i32 boxing as quiet. */
  readonly target?: TargetFacts | undefined;
  readonly projections?: ReadonlyMap<string, import("../../emit/runtime/rt-signature.ts").AbiRecord> | undefined;
  readonly overloads?: ReadonlyMap<string, ModuleOverloads> | undefined;
  /**
   * Whether the program may create an own data property `key` on a class object (fe/assemble/shadow-writes.ts): a shadow probe of
   * any other key reads its fallback. Absent: any key may be.
   */
  readonly mayShadow?: ((key: string) => boolean) | undefined;
  readonly debugInfo?: boolean | undefined;
  readonly inspect?: boolean | undefined;
  readonly inspectConsole?: ReadonlyMap<string, number> | undefined;
  readonly hotLayout?: boolean | undefined;
  /** The layout scratch area of the certificate checker (one per compile; a hand-written view may omit it, the checker then allocates per function). */
  readonly certScratch?: CertScratch | undefined;
  readonly reachableDefs?: ReadonlySet<string> | undefined;
  readonly types: TypeLookup;
  /**
   * The one subtype context of the program: the type pool plus nominal inheritance (`isSubclassOf`, the class table of
   * fe/assemble/classes.ts). m3-specialize-access, m3-inline and m4-legalize-rep all ask through it (`subtypeCtxOf`); hand-written
   * views in tests may omit it (no classes: the pool alone).
   */
  readonly subtypeCtx?: TypeContext<number> | undefined;
  readonly initOrder: readonly string[];
  /** The order each entry (the main one, then the Workers) runs its modules in; every one starts from fresh module state. */
  readonly entryInitOrders: readonly (readonly string[])[];
  toGlobalType(this: void, moduleKey: string, local: number): number;
  decl(this: void, defKey: string): DeclView | undefined;
  /** Initialized global literal, already materialized and checked for signed i32 dispatch. */
  switchKey(this: void, defKey: string): number | string | undefined;
  classInfo(this: void, defKey: string): ClassView | undefined;
  allClasses(this: void, modules?: ReadonlySet<string>): readonly ClassView[];
  /** All module globals (DECL_GLOBAL) and class static fields of the program, by initOrder and declaration order; the index is the global slot number. */
  globals(this: void): readonly GlobalView[];
  /** The canonical DefKey of the declaration table (re-exports resolved). */
  canonical(this: void, defKey: string): string;
  /**
   * A std language item (`@lang` name -> DefKey): set only when the std implementation modules are compiled with the program (stdClosure)
   * and the declaration is in the whole-program table; else undefined (the caller falls back to a dev-local implementation or reports an ICE).
   */
  langItem(this: void, name: string): string | undefined;
  /** Canonical DefKeys of all language items (M4 / M5 insert direct calls to them, so m2-solve-tfa does not narrow their parameters). */
  langDefs(this: void): ReadonlySet<string>;
  /**
   * `name` and `length` of a function value (front-end data): name is the name in the declaration record (t6-synthesized function values
   * get the name inferred from the binding, "" if anonymous); length counts parameters up to the first rest or defaulted one (BIND_FLAG_HAS_DEFAULT).
   * undefined if the declaration is not in the table. `ownPrototype`: the value has its own `prototype` (`function` declaration / expression, DECL_FLAG_FN_PROTOTYPE; arrows and methods do not).
   * `constructorName`: the class of the function value, such as `AsyncFunction`.
   */
  fnInfo(this: void, defKey: string): { readonly name: string; readonly length: number; readonly ownPrototype: boolean; readonly constructorName: string } | undefined;
  /**
   * `defKey` makes an error for its caller: a constructor of an error class, or a function of the module of the built-in Error. As in V8
   * the `stack` of the error leaves such frames out, so the functions are marked in the debug data and never copied into a caller.
   */
  makesErrors(this: void, defKey: string): boolean;
  /** Closed world only: the `void` function `defKey` returns nothing (m2-void-returns.ts). Absent: not known of any function. */
  readonly returnsNothing?: ((this: void, defKey: string) => boolean) | undefined;
  /**
   * Static members declared by class `cls` itself (DECL_FLAG_STATIC): members in the declaration table whose ownerDecl is the class, named by
   * the plain property name (accessors told apart by decl.kind), with no joining or splitting of declaration paths. The reflect table takes those with `@reflect` (DECL_FLAG_REFLECT);
   * native app module bindings take the static methods (m5-native-app.ts).
   */
  staticMembers(this: void, cls: string): readonly StaticMemberView[];
  /**
   * std `@lib` global classes (lib name -> canonical DefKey of the implementing class; StdIndex.lib entries of kind class without call / construct role whose implementation is
   * in the program): lith-core finds them by name through `lithrt_reflect_global` (the MEMBER_STDLIB_GLOBAL members of the Globals row).
   */
  stdGlobalClasses(this: void): ReadonlyMap<string, string>;
  /** Existing std lib binding, without interpreting implementation export names. */
  stdConstructor?(this: void, name: string): string | undefined;
  /** The std functions that a member table can call by name although no code refers to them (METHOD_OWNERS). Of one owner: those whose name is a text, not a symbol. */
  stdOwnerMembers?(this: void, owner?: MethodOwner): readonly StdMemberView[];
  /** The std function that is the member `name` of the values of an owner (stdMembersOf). */
  stdPrototypeMethod(this: void, owner: string, name: string): StdMemberView | undefined;
  /** The library functions, classes and objects that have the static member `name`. A use of it that names them (`Math.max(x)`) is bound at compile time. */
  stdStaticHolders?(this: void, name: string): ReadonlySet<string>;
}

/** The HIR segment a view reads (TreeSeg satisfies it): the declared parameter table (SEC_PARAMS), bindings. */
export interface ParamSeg extends ReadableSeg {
  declParamsOf?(declIndex: number): readonly BindingId[] | undefined;
}

/** The language item table of the front-end output (`FrontendSuccessOutput.std.index.lang`). */
export type LangItems = ReadonlyMap<string, { readonly def: string }>;

/** The `@lib` table of the front-end output (`FrontendSuccessOutput.std.index.lib`: lib key -> implementation and kind). */
export type LibItems = ReadonlyMap<string, StdBinding>;

/** The subtype context to ask (ProgramView.subtypeCtx; the bare pool for a hand-written view without one). */
export function subtypeCtxOf(view: Pick<ProgramView, "types" | "subtypeCtx">): TypeContext<number> {
  return view.subtypeCtx ?? (view.types as TypeContext<number>);
}

/** The pool determines the ID universe, including constant superclass arguments. */
export function programTypeContext(program: AssembledProgram, pool: AssembledProgram["types"]): TypeContext<number> {
  return {
    getType: (id) => pool.getType(id as ProgramTypeId),
    isSubclassOf: (sub, sup) => program.classes.isSubclassOf(sub, sup),
    getTypeParamVariance: (owner, index) => program.classes.getTypeParamVariance(owner, index),
    expandIface: (def, args) => {
      if (args.length !== 0) return undefined;
      const iface = program.classes.getIface(def);
      if (iface === undefined || iface.typeParamCount !== 0) return undefined;
      const global = pool.toGlobalType(iface.moduleKey, iface.bodyLocalTypeId);
      return global > 0 ? global : undefined;
    },
    // Project in program IDs. A template requiring new interning cannot be
    // instantiated in the frozen pool and conservatively fails the query.
    projectSuperclassArgs: (sub, args, sup) => program.classes.projectSuperclassArgs(sub, args, sup, {
      resolveConstType: (mod, local) => {
        const global = pool.toGlobalType(mod, local);
        return global > 0 ? global : undefined;
      },
    }),
  };
}

export function programViewOf(
  program: AssembledProgram,
  lang?: LangItems,
  segments?: ReadonlyMap<string, ParamSeg>,
  lib?: LibItems,
  hotLayout = false,
  inspect = false,
  fixedProgram = !hotLayout,
  target?: TargetFacts,
): ProgramView {
  const numbers = numericSemantics(target);
  const classCache = new Map<string, ClassView | undefined>();
  const errorNames = new Map<string, string>();
  const traceDef = lib?.get("console.trace")?.def;
  let errorOwner: string | undefined;
  for (const name of STD_ERROR_LIBS) {
    const item = lib?.get(name);
    if (item?.kind !== "class") continue;
    const def = program.decls.canonicalDefKey(item.def as DefKey);
    errorNames.set(def, name);
    if (name === "Error") errorOwner = def;
  }
  let mixedSlots: Set<string> | undefined;
  /** Field slots whose types differ across the class hierarchy: keyed `<root class>\0<slot>`. */
  const mixedKey = (classDef: string, slot: number): string => {
    let root = classDef;
    for (let up = program.classes.getClass(root as DefKey)?.superDef; up !== undefined; up = program.classes.getClass(up)?.superDef) {
      const parent = program.classes.getClass(up);
      if (parent === undefined || slot >= parent.fields.length) break;
      root = up as string;
    }
    return `${root}\0${slot}`;
  };
  const isMixed = (classDef: string, slot: number): boolean => {
    if (mixedSlots === undefined) {
      const seen = new Map<string, number>();
      mixedSlots = new Set();
      for (const c of program.classes.allClasses()) {
        for (const f of c.fields) {
          const key = mixedKey(c.defKey, f.ordinal);
          const t = view.toGlobalType(f.ownerModule, f.localTypeId as number);
          const old = seen.get(key);
          if (old === undefined) seen.set(key, t);
          else if (old !== t) mixedSlots.add(key);
        }
      }
    }
    return mixedSlots.has(mixedKey(classDef, slot));
  };
  /**
   * Own keys come in the order of `fields` (the slots are given, so only this order changes). Error's `name` has a slot of
   * its own but no property until something stores it: in JS it then follows the fields of the class whose constructor does,
   * or every field when none does. A class that declares `name` creates it at that place among its fields.
   */
  const errorKeyOrder = (def: DefKey, ancestors: readonly DefKey[], fields: readonly FieldView[]): readonly FieldView[] => {
    const at = fields.findIndex((f) => f.name === "name" && !f.hidden);
    if (at < 0 || errorOwner === undefined || (def !== errorOwner && !ancestors.includes(errorOwner as DefKey))) return fields;
    const chain = [def, ...ancestors];
    const declared = (c: DefKey, name: string): number | undefined => {
      const d = program.decls.ownMember(c, name, [DECL_FIELD], "instance");
      return d === undefined || (d.flags & DECL_FLAG_AMBIENT) !== 0 ? undefined : d.declIndex;
    };
    let first = chain.length - 1;
    for (; first >= 0; first--) {
      const c = chain[first]!;
      const ctor = program.classes.getClass(c)?.ctorDeclId;
      if (c !== errorOwner && (declared(c, "name") !== undefined || (ctor !== undefined && ((program.decls.getDecl(ctor)?.flags ?? 0) & DECL_FLAG_STORES_NAME) !== 0))) break;
    }
    const owner = chain[first];
    const place = owner === undefined ? undefined : declared(owner, "name");
    const before = (f: FieldView): boolean => first < 0 || chain.indexOf(f.ownerDef as DefKey) > first
      || (f.ownerDef === owner && (place === undefined || declared(owner, f.name)! < place));
    const others = fields.filter((_, i) => i !== at);
    return [...others.filter(before), fields[at]!, ...others.filter((f) => !before(f))];
  };
  let globalsCache: GlobalView[] | undefined;
  const entryExports = new Set(program.entryExports);
  const pool = program.types;
  const types: TypeLookup = {
    getType(id: number): TypeEntry<number> | undefined {
      return pool.getType(id as ProgramTypeId) as TypeEntry<number> | undefined;
    },
    ifaceBody(def: string): number | undefined {
      const iface = program.classes.getIface(def as DefKey);
      if (iface === undefined) return undefined;
      const t = program.types.toGlobalType(iface.moduleKey, iface.bodyLocalTypeId) as number;
      return t > 0 ? t : undefined;
    },
    ifaceInProgram(def: string): boolean {
      return program.initOrder.includes(splitDefKey(def as DefKey).moduleKey);
    },
  };
  const subtypeCtx = programTypeContext(program, pool);
  const overloads = new Map<string, ModuleOverloads>();
  const modulePlan = (key: string): ModuleOverloads => {
    let plan = overloads.get(key);
    if (!plan) overloads.set(key, plan = { calls: new Map(), entries: new Map() });
    return plan;
  };
  const specialized = new Map<string, DeclView>();
  for (const c of program.overloads) {
    modulePlan(c.caller).calls.set(c.node, c.key);
    if (specialized.has(c.key)) continue;
    const d = program.decls.resolveAndGet(c.base as DefKey)!;
    const entries = modulePlan(d.moduleKey).entries;
    let keys = entries.get(c.base);
    if (!keys) entries.set(c.base, keys = new Set());
    keys.add(c.key);
    specialized.set(c.key, { defKey: c.key, moduleKey: d.moduleKey, kind: d.kind, flags: d.flags,
      entryExport: false, type: program.types.toGlobalType(c.caller, asLocalTypeId(c.signature)) });
  }
  const inspectConsole = inspect ? new Map<string, number>() : undefined;
  if (inspectConsole) {
    for (const [level, name] of ["console.log", "console.error", "console.warn", "console.info", "console.debug", "console.dir", "console.trace"].entries()) {
      const item = lib?.get(name);
      if (item) inspectConsole.set(program.decls.canonicalDefKey(item.def as DefKey), level);
    }
  }
  let memberTable: ReturnType<typeof stdMembersOf<StdBinding>> | undefined;
  const stdMembers = (owner: string): ReadonlyMap<string, StdBinding> | undefined => (memberTable ??= stdMembersOf<StdBinding>(lib ?? new Map())).get(owner);
  const stdMember = (name: string, target: StdBinding | undefined): StdMemberView | undefined =>
    target?.kind !== "function" || view.decl(target.def) === undefined ? undefined
      : { name, defKey: view.canonical(target.def), takesSelf: target.owner !== undefined };
  let objectMembers: ReadonlyMap<string, ReadonlyMap<string, StdBinding>> | undefined;
  const libraryObjects = (): ReadonlyMap<string, ReadonlyMap<string, StdBinding>> => objectMembers ??= stdObjectMembersOf<StdBinding>(lib ?? new Map(),
    (def) => {
      const cls = classDefOf(types, view.decl(def)?.type ?? 0);
      return cls === undefined ? undefined : view.canonical(cls);
    },
    (cls, name) => program.decls.ownMember(cls as DefKey, name, [DECL_METHOD, DECL_GETTER, DECL_FIELD], "instance") !== undefined);
  let holderTable: Map<string, Set<string>> | undefined;
  const stdHolders = (): Map<string, Set<string>> => {
    if (holderTable !== undefined) return holderTable;
    holderTable = new Map();
    for (const target of lib?.values() ?? []) {
      const holder = target.holder === undefined ? undefined : lib?.get(target.holder);
      if (holder === undefined || target.member === undefined) continue;
      let holders = holderTable.get(target.member);
      if (holders === undefined) holderTable.set(target.member, holders = new Set());
      holders.add(program.decls.canonicalDefKey(holder.def as DefKey));
    }
    return holderTable;
  };
  const NO_HOLDERS: ReadonlySet<string> = new Set();
  // A library function is called by the last name of its path (`Math.max`: "max"), not as std declares it.
  let stdNames: Map<string, string> | undefined;
  const stdName = (def: string): string | undefined => {
    if (stdNames === undefined) {
      stdNames = new Map();
      for (const target of lib?.values() ?? []) {
        if (target.kind !== "function" || target.member === undefined || target.symbol === true) continue;
        const key = program.decls.canonicalDefKey(target.def as DefKey);
        if (!stdNames.has(key)) stdNames.set(key, target.member);
      }
    }
    return stdNames.get(def);
  };
  const view: ProgramView = {
    target, inspect,
    inspectConsole,
    stdConstructor: (name) => lib?.get(stdLibKey(name, "new"))?.def,
    overloads,
    hotLayout,
    certScratch: new CertScratch(),
    reachableDefs: program.reachableDefs,
    types,
    subtypeCtx,
    initOrder: program.initOrder,
    entryInitOrders: program.entryInitOrders,
    mayShadow: (key: string): boolean => !fixedProgram || mayShadowUnder(program.shadowWrites, program.shadowWritesNumeric, key),
    toGlobalType(moduleKey: string, local: number): number {
      return program.types.toGlobalType(moduleKey as ModuleKey, asLocalTypeId(local)) as number;
    },
    canonical(defKey: string): string {
      return program.decls.canonicalDefKey(defKey as DefKey);
    },
    langItem(name: string): string | undefined {
      const def = lang?.get(name)?.def;
      return def !== undefined && view.decl(def) !== undefined ? view.canonical(def) : undefined;
    },
    langDefs(): ReadonlySet<string> {
      const out = new Set<string>();
      for (const name of lang?.keys() ?? []) {
        const def = view.langItem(name);
        if (def !== undefined) out.add(def);
      }
      return out;
    },
    fnInfo(defKey: string): { readonly name: string; readonly length: number; readonly ownPrototype: boolean; readonly constructorName: string } | undefined {
      const e = program.decls.resolveAndGet(program.decls.canonicalDefKey(defKey as DefKey));
      if (e === undefined) return undefined;
      const sig = funcSigOf(types, view.toGlobalType(e.moduleKey, e.localTypeId as number));
      if (sig === undefined) return undefined;
      if (e.kind === DECL_CTOR && (e.flags & DECL_FLAG_ANONYMOUS) !== 0) return { name: "", length: 0, ownPrototype: false, constructorName: "Function" };
      const binds = segments?.get(e.moduleKey)?.declParamsOf?.(e.declIndex);
      const seg = segments?.get(e.moduleKey);
      let n = 0;
      while (n < sig.params.length && sig.params[n]!.rest !== true) {
        const b = binds?.[n];
        if (b !== undefined && seg !== undefined && (seg.getBind(b).kindAndFlags & BIND_FLAG_HAS_DEFAULT) !== 0) break;
        n++;
      }
      // Anonymous function values and synthesized functions (`@new`, `@static_init`, t6 closures) carry DECL_FLAG_ANONYMOUS: they have no name in JS
      return { name: stdName(view.canonical(defKey)) ?? jsName(e.name, e.flags), length: n, ownPrototype: (e.flags & DECL_FLAG_FN_PROTOTYPE) !== 0,
        constructorName: `${(e.flags & DECL_FLAG_ASYNC) !== 0 ? "Async" : ""}${(e.flags & DECL_FLAG_GENERATOR) !== 0 ? "Generator" : ""}Function` };
    },
    switchKey(defKey: string): number | string | undefined {
      const e = program.decls.resolveAndGet(program.decls.canonicalDefKey(defKey as DefKey));
      if (e === undefined || e.kind !== DECL_GLOBAL) return undefined;
      const seg = segments?.get(e.moduleKey);
      if (seg === undefined) return undefined;
      const lit = seg.getDecl(e.declIndex).literalInit;
      if (lit === 0) return undefined;
      if (seg.kindOf(lit) === HK_LIT_NUM) return numbers.caseKey(readLitNum(seg, seg.at(lit, HK_LIT_NUM)));
      if (seg.kindOf(lit) === HK_LIT_STR) return readLitStr(seg, seg.at(lit, HK_LIT_STR));
      return undefined;
    },
    decl(defKey: string): DeclView | undefined {
      const entry = specialized.get(defKey);
      if (entry !== undefined) return entry;
      const e = program.decls.resolveAndGet(program.decls.canonicalDefKey(defKey as DefKey));
      if (e === undefined) return undefined;
      return {
        ownerDef: program.decls.getDecl(e.ownerId)?.defKey,
        defKey: e.defKey, moduleKey: e.moduleKey, kind: e.kind, flags: e.flags, entryExport: entryExports.has(e.id),
        type: view.toGlobalType(e.moduleKey, e.localTypeId as number),
      };
    },
    makesErrors(defKey: string): boolean {
      const d = view.decl(defKey);
      if (d === undefined || errorOwner === undefined) return false;
      return d.moduleKey === splitDefKey(errorOwner as DefKey).moduleKey || d.defKey === traceDef
        || (d.kind === DECL_CTOR && d.ownerDef !== undefined && view.classInfo(d.ownerDef)?.error === true);
    },
    staticMembers(cls: string): readonly StaticMemberView[] {
      const owner = program.decls.resolveAndGet(program.decls.canonicalDefKey(cls as DefKey));
      if (owner === undefined) return [];
      const out: StaticMemberView[] = [];
      for (const id of program.decls.membersOf(owner.id)) {
        const e = program.decls.getDecl(id);
        if (e === undefined || e.kind === DECL_SHADOW || (e.flags & DECL_FLAG_STATIC) === 0) continue;
        const decl = { defKey: e.defKey, moduleKey: e.moduleKey, kind: e.kind, flags: e.flags, entryExport: entryExports.has(e.id), type: view.toGlobalType(e.moduleKey, e.localTypeId as number) };
        out.push({ name: e.name, decl });
      }
      return out;
    },
    stdOwnerMembers(of?: MethodOwner): readonly StdMemberView[] {
      return (of === undefined ? METHOD_OWNERS : [of]).flatMap((owner) => [...stdMembers(owner) ?? []].flatMap(([name, target]) =>
        of !== undefined && target.symbol ? [] : stdMember(name, target) ?? []));
    },
    stdPrototypeMethod(owner: string, name: string): StdMemberView | undefined {
      const member = libMemberName(name);
      if (member === undefined || member === "length") return undefined;
      return stdMember(name, stdMembers(owner)?.get(member));
    },
    stdStaticHolders(name: string): ReadonlySet<string> {
      const member = libMemberName(name);
      return (member === undefined ? undefined : stdHolders().get(member)) ?? NO_HOLDERS;
    },
    stdGlobalClasses(): ReadonlyMap<string, string> {
      const out = new Map<string, string>();
      for (const [key, t] of lib ?? []) {
        if (t.kind !== "class") continue;
        const def = view.decl(t.def);
        if (def !== undefined && program.classes.getClass(view.canonical(t.def) as DefKey) !== undefined) out.set(key, view.canonical(t.def));
      }
      return out;
    },
    classInfo(defKey: string): ClassView | undefined {
      const key = program.decls.canonicalDefKey(defKey as DefKey) as string;
      if (classCache.has(key)) return classCache.get(key);
      const info = program.classes.getClass(key as DefKey);
      let out: ClassView | undefined;
      if (info !== undefined) {
        const ctor = info.ctorDeclId !== undefined ? program.decls.getDecl(info.ctorDeclId) : undefined;
        const methods: MethodView[] = [];
        const parent = info.superDef === undefined ? undefined : view.classInfo(info.superDef);
        const slots = program.classes.vtableSlotsOf(key as DefKey);
        const declared = new Set(slots.filter((s) => s.ownerDef === key).map((s) => s.name));
        const fieldNames = new Set(info.fields.filter((f) => !f.typeOnly && f.visibility !== "hash-private").map((f) => f.name));
        const accessors = (parent?.accessors ?? []).filter((a) => !declared.has(a.name) && !fieldNames.has(a.name));
        const seen = new Set<string>();
        const literal = (info.flags & DECL_FLAG_LITERAL) !== 0;
        // Abstract members have no body and no direct entry: abstract classes are never instantiated, concrete subclasses always resolve to an implementation with a body; abstract accessors are omitted
        const isAbstract = (defKey: string): boolean => {
          const d = program.decls.resolveAndGet(defKey as DefKey);
          return d !== undefined && (d.flags & DECL_FLAG_ABSTRACT) !== 0;
        };
        for (const slot of slots) {
          if (slot.kind === "getter" || slot.kind === "setter") {
            if (slot.ownerDef === key && !fieldNames.has(slot.name) && !isAbstract(slot.defKey)) {
              accessors.push({ name: slot.name, kind: slot.kind, defKey: slot.defKey });
            }
            continue;
          }
          if (slot.kind !== "method" || seen.has(slot.name)) continue;
          seen.add(slot.name);
          // The vtable slot already resolved overrides to the most derived instance implementation (non-static, non-private methods only): use it and do not look up by name
          // again; a static method of the same name is in another namespace and must not replace an inherited instance method
          methods.push({ name: slot.name, defKey: slot.defKey, ownerDef: slot.ownerDef, isStatic: false, isPrivate: false, isAbstract: isAbstract(slot.defKey) });
        }
        const inheritedByOrdinal = new Map((parent?.fields ?? []).map((f) => [f.ordinal, f]));
        // t6 (fe/passes/t6/t6-definite-init.ts) marks the facts on SEC_DECLS; this only reads them. A field is definitely
        // initialized when its row carries DECL_FLAG_DEFINITELY_INIT and every ancestor constructor's row does (a base
        // constructor whose `this` escapes may reach a derived field through a virtual call before the derived write).
        const ancestorsClean = info.ancestorChain.every((a) => {
          const ai = program.classes.getClass(a);
          if (ai === undefined) return false;
          return ai.ctorDeclId === undefined || ((program.decls.getDecl(ai.ctorDeclId)?.flags ?? 0) & DECL_FLAG_DEFINITELY_INIT) !== 0;
        });
        const flaggedInit = (name: string): boolean => ancestorsClean
          && ((program.decls.ownMember(info.defKey, name, [DECL_FIELD], "instance")?.flags ?? 0) & DECL_FLAG_DEFINITELY_INIT) !== 0;
        let errorName = errorNames.get(info.defKey);
        for (const ancestor of info.ancestorChain) {
          if (errorName !== undefined) break;
          errorName = errorNames.get(ancestor);
        }
        const inheritedOf = (owner: string, name: string): FieldInherited | undefined => {
          if (owner !== errorOwner || errorName === undefined) return undefined;
          if (name === "name") return { value: errorName, enumerable: true };
          if (name === "message") return { value: "", enumerable: false };
          if (name === "cause") return { value: undefined, enumerable: false };
          return undefined;
        };
        // A `declare` field (typeOnly) is a structural member without an own property: it gets a slot only when the slot
        // already exists below it or a built-in prototype default (Error's name / message) lives in it.
        const literalOf = (owner: string, name: string): FieldView["literal"] => {
          const d = program.decls.ownMember(owner as DefKey, name, [DECL_FIELD], "instance");
          const seg = d && segments?.get(d.moduleKey);
          if (!seg || !d) return undefined;
          const lit = seg.getDecl(d.declIndex).literalInit;
          if (lit === 0) return undefined;
          switch (seg.kindOf(lit)) {
            case HK_LIT_NUM: return readLitNum(seg, seg.at(lit, HK_LIT_NUM));
            case HK_LIT_BOOL: return readLitBool(seg, seg.at(lit, HK_LIT_BOOL));
            case HK_LIT_NULL: return null;
            case HK_LIT_STR: return readLitStr(seg, seg.at(lit, HK_LIT_STR)) === "" ? "" : undefined;
            default: return undefined;
          }
        };
        const declared0 = info.fields.flatMap((f) => {
          const inheritedField = inheritedByOrdinal.get(f.ordinal);
          const inheritedDefault = inheritedOf(f.ownerDef, f.name);
          if (f.typeOnly && inheritedField === undefined && inheritedDefault === undefined) return [];
          return [{
            name: f.name, fieldDefKey: f.fieldDefKey, ownerDef: f.ownerDef, ordinal: f.ordinal, type: view.toGlobalType(f.ownerModule, f.localTypeId as number),
            mixed: isMixed(info.defKey, f.ordinal), hidden: f.visibility === "hash-private" || (literal && f.visibility === "private"),
            mayBeUninitialized: f.ownerDef === info.defKey
              ? !flaggedInit(f.name)
              : inheritedField?.mayBeUninitialized ?? true,
            inherited: inheritedDefault, literal: literalOf(f.ownerDef, f.name),
          }];
        });
        // Own properties are created parent-first: the slots a class inherits keep their place, the ones it adds follow in field
        // order (a real field that reuses the ordinal of a parent's `declare` field is new here, not first)
        const declarations = [...declared0.filter((f) => inheritedByOrdinal.has(f.ordinal)), ...declared0.filter((f) => !inheritedByOrdinal.has(f.ordinal))];
        const added = declarations.filter((f) => !inheritedByOrdinal.has(f.ordinal)).map((f) => fieldStorageRep(view, f) === REP_VALUE);
        let nextValue = objectFieldSlot(inheritedByOrdinal.size);
        let nextScalar = nextValue + added.filter(Boolean).length;
        let addedIndex = 0;
        const fields = declarations.map((f) => {
          const inheritedField = inheritedByOrdinal.get(f.ordinal);
          const narrowStorage = !f.mixed && !f.mayBeUninitialized && f.inherited === undefined && !fieldDeletable(view, f);
          if (inheritedField !== undefined) return { ...f, slot: inheritedField.slot, narrowStorage };
          return { ...f, slot: added[addedIndex++] ? nextValue++ : nextScalar++, narrowStorage };
        });
        out = {
          defKey: info.defKey, moduleKey: info.moduleKey, name: jsName(info.name, info.flags), superDef: info.superDef,
          fields: errorKeyOrder(info.defKey, info.ancestorChain, fields),
          ctorDefKey: ctor !== undefined && ctor.kind === DECL_CTOR ? ctor.defKey : undefined,
          methods,
          accessors,
          literalKeys: literal ? info.literalKeys : undefined,
          library: libraryObjects().get(key),
          error: errorName !== undefined,
          index: classIndexOf(fields, methods, accessors),
        };
      }
      classCache.set(key, out);
      return out;
    },
    allClasses(modules?: ReadonlySet<string>): readonly ClassView[] {
      const out: ClassView[] = [];
      for (const c of program.classes.allClasses()) {
        if (modules !== undefined && !modules.has(c.moduleKey)) continue;
        const v = view.classInfo(c.defKey);
        if (v !== undefined) out.push(v);
      }
      out.sort((a, b) => compareLex(a.defKey, b.defKey));
      return out;
    },
    globals(): readonly GlobalView[] {
      if (globalsCache !== undefined) return globalsCache;
      const out: GlobalView[] = [];
      for (const mod of program.initOrder) {
        for (const id of program.decls.declsOfModule(mod)) {
          const e = program.decls.getDecl(asGlobalDeclId(id as number));
          // Module globals and class static fields (static fields are read and written as globals in HIR: `<class>.@static_init` writes, `C.x` reads)
          const isGlobal = e !== undefined && e.kind === DECL_GLOBAL && (e.flags & DECL_FLAG_STATIC) === 0;
          const isStaticField = e !== undefined && e.kind === DECL_FIELD && (e.flags & DECL_FLAG_STATIC) !== 0;
          if (e === undefined || (!isGlobal && !isStaticField)) continue;
          out.push({ defKey: e.defKey, moduleKey: e.moduleKey, type: view.toGlobalType(e.moduleKey, e.localTypeId as number) });
        }
      }
      globalsCache = out;
      return out;
    },
  };
  return view;
}

export interface ProgramViewOverrides {
  readonly decl?: ProgramView["decl"];
  readonly fnInfo?: ProgramView["fnInfo"];
  readonly returnsNothing?: ProgramView["returnsNothing"];
  readonly allClasses?: (() => readonly ClassView[]) | undefined;
  readonly globals?: (() => readonly GlobalView[]) | undefined;
  readonly stdGlobalClasses?: (() => ReadonlyMap<string, string>) | undefined;
}

/** Wraps a ProgramView with overridden queries without spreading object-literal method shorthands in Stage 2. */
export function overrideProgramView(base: ProgramView, overrides: ProgramViewOverrides): ProgramView {
  return {
    target: base.target,
    projections: base.projections,
    mayShadow: base.mayShadow,
    hotLayout: base.hotLayout,
    debugInfo: base.debugInfo,
    inspect: base.inspect,
    inspectConsole: base.inspectConsole,
    certScratch: base.certScratch,
    reachableDefs: base.reachableDefs,
    overloads: base.overloads,
    types: base.types,
    subtypeCtx: base.subtypeCtx,
    initOrder: base.initOrder,
    entryInitOrders: base.entryInitOrders,
    toGlobalType: (moduleKey, local) => base.toGlobalType(moduleKey, local),
    decl: overrides.decl ?? ((defKey) => base.decl(defKey)),
    switchKey: (defKey) => base.switchKey(defKey),
    classInfo: (defKey) => base.classInfo(defKey),
    allClasses: overrides.allClasses ?? ((modules) => base.allClasses(modules)),
    globals: overrides.globals ?? (() => base.globals()),
    canonical: (defKey) => base.canonical(defKey),
    langItem: (name) => base.langItem(name),
    langDefs: () => base.langDefs(),
    fnInfo: overrides.fnInfo ?? ((defKey) => base.fnInfo(defKey)),
    returnsNothing: overrides.returnsNothing ?? base.returnsNothing,
    makesErrors: (defKey) => base.makesErrors(defKey),
    staticMembers: (cls) => base.staticMembers(cls),
    stdGlobalClasses: overrides.stdGlobalClasses ?? (() => base.stdGlobalClasses()),
    stdConstructor: (name) => base.stdConstructor?.(name),
    stdOwnerMembers: (owner) => base.stdOwnerMembers?.(owner) ?? [],
    stdPrototypeMethod: (owner, name) => base.stdPrototypeMethod(owner, name),
    stdStaticHolders: (name) => base.stdStaticHolders?.(name) ?? new Set(),
  };
}

