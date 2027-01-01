import { pushTo } from "../../hir/tree/arrays.ts";
import { objectValueSlot } from "./m5-object-slot.ts";
import { isInternalKey, WELLKNOWN_KEY_PREFIX } from "../../hir/ids.ts";
// @typelith/compiler/emit: the single source of truth for runtime object members. All tables in the program root dispatched by ObjectHeader.type_id (property read / write / in
// (`@lith_pg/ps/ph`, m5-tables.ts), selector dispatch (`@lith_ds`)) and the `.rodata` TypeInfo.members (typeMembers: the runtime's own keys, own reads, descriptors and
// ToPrimitive probes) ask only here which members a type row shows and how to read each.
// Type rows covered: plain class instances (non-hidden fields, getters, method values, `constructor`), literal classes (fields / getters of `literalKeys` /
// `@lith_sclo` method values), shapes (Value slots), class values `ctor:<class>` (static fields / accessors / methods + `name` / `length`), closures (`name` / `length`).
// Unified objects (runtime object/ext.rs): VAL_HOLE in a static Value slot is a deleted property, and reading it goes to the object's ext table (keys written again after deletion are there);
// names not in the row are looked up in the ext table too (emitHoleToExt, the miss branches of the tables).
// Convention of the emitted read code: `%iso`, `%self` (the object Value) and `%p` (the object pointer) are in scope; the result is an i64 Value, VAL_EXCEPTION when a getter throws
// (checked by the caller).

import { isUnreachableByName, fieldDeletable, fieldStorageRep } from "../../mir/ir/object-layout.ts";
import { calleeSig } from "../../mir/legalization/m4-legalize-rep.ts";
import { MirIce } from "../../mir/verification/ice.ts";
import { REP_BOOL, REP_F64, REP_REF, REP_VALUE } from "../../mir/ir/ops.ts";
import { findAccessor, type AccessorView, type ClassView, type FieldDefault, type FieldView, type MethodView, type ProgramView, type StaticMemberView } from "../../mir/ir/program-view.ts";
import { DECL_GETTER, DECL_METHOD, DECL_SETTER, DECL_FIELD, DECL_FLAG_HASH_PRIVATE, DECL_FLAG_NON_ENUMERABLE, DECL_FLAG_READONLY, DECL_FLAG_REFLECT } from "../../hir/tree/segment.ts";
import { MEMBER_GETTER, MEMBER_GLOBAL, MEMBER_HIDDEN, MEMBER_INHERITED, MEMBER_METHOD, MEMBER_NON_CONFIGURABLE, MEMBER_NON_ENUMERABLE, MEMBER_READONLY, MEMBER_SETTER, TYPE_ASCII_STRING, TYPE_BIGINT, TYPE_BOXED_I32, TYPE_BOXED_I64, TYPE_ID_MASK, TYPE_NATIVE_FUNCTION, TYPE_NUMBER_ARRAY, TYPE_UTF16_STRING, TYPE_UTF8_STRING, TYPE_VALUE_ARRAY } from "../ir/m5-abi.gen.ts";
import { loadNativeField, nativeFieldReadable, type NativeClasses, type NativeField } from "../runtime/m5-native-app.ts";
import { METHOD_OWNERS, type MethodOwner } from "../../hir/shared/method-owners.ts";
import type { CodeGen } from "../functions/m5-codegen.ts";
import { CG_RAISE, sym } from "../ir/m5-mangle.ts";
import { emitTypeCheckAndUnbox } from "../functions/m5-type-check.ts";
import { NUM_GOFF, type ClassValueRef, type ShapeRef, type UnitBuilder } from "../ir/m5-unit.ts";

export interface ClassRow {
  readonly cls: ClassView;
  typeId: number;
  pre: number;
  preEnd: number;
}

export interface ShapeRow extends ShapeRef {
  readonly typeId: number;
}

/** Closure type row: one per closure target function (m5-program-units.ts). */
export interface ClosureRow {
  readonly defKey: string;
  readonly typeId: number;
}

export interface TableInput {
  readonly view: ProgramView;
  /** Only class/shape allocations can close a table. Neither can be an Array or a String. */
  readonly closedReceivers?: boolean;
  /** Emitted closure metadata keyed by closure identity; binding lookup stays in ProgramView. */
  readonly stdMethodClosures?: ReadonlyMap<string, { readonly def: string; readonly name: string }>;
  readonly classes: readonly ClassRow[];
  readonly shapes: readonly ShapeRow[];
  readonly closures: readonly ClosureRow[];
  /** The class-value rows of closures (same order): other closures have only `name` / `length`, so property tables need only these for every other name. */
  readonly classValueClosures: readonly ClosureRow[];
  /** Class values (`ctor:<class>` key -> class and factory); their closure type rows are in closures. */
  readonly classValues: ReadonlyMap<string, ClassValueRef>;
  /** Global slot numbers (canonical DefKey -> slot; class static fields are here too). */
  readonly globalSlot: ReadonlyMap<string, number>;
  /**
   * Native classes (the manifest has class rows, ObjectKind::Native, m5-native-app.ts): the object is `{ header, vtable, Rust struct }`, not a SlotObject.
   * Its fields are read only at the manifest offsets (loadNativeField), never as raw slots; there are no native setters, every write throws TypeError.
   */
  readonly nativeClasses: NativeClasses;
  /** Lazily populated `fieldName -> ShapeFieldHit[]` index over `shapes` (avoids `props × shapes × fields` linear scans). */
  shapeFields?: ReadonlyMap<string, readonly ShapeFieldHit[]> | undefined;
}

export interface ShapeFieldHit {
  readonly typeId: number;
  readonly slot: number;
}

/** A static member of a class (including inherited up the parent chain): static fields are global slots, static methods / accessors are ordinary functions. */
export interface StaticMember {
  readonly kind: "field" | "method" | "getter" | "setter";
  readonly defKey: string;
  /** Declared by a parent: a data property of the class value itself (in its ext table) hides it. */
  readonly inherited: boolean;
}

function superOf(view: ProgramView, cls: string): string | undefined {
  const up = view.classInfo(cls)?.superDef;
  return up === undefined ? undefined : view.canonical(up);
}

/** The static members that are properties of the class value: a `#x` is none, compiled code reaches it by its declaration. */
function propertyStatics(view: ProgramView, cls: string): readonly StaticMemberView[] {
  return view.staticMembers(cls).filter((m) => (m.decl.flags & DECL_FLAG_HASH_PRIVATE) === 0);
}

/**
 * A static member read / written / called by name on a class value: the first declaring class from `cls` up the parent chain (ProgramView.staticMembers: plain property names,
 * accessors told apart by declaration kind).
 */
export function staticMember(view: ProgramView, cls: string, name: string, want: "get" | "set" | "call"): StaticMember | undefined {
  const self = view.canonical(cls);
  for (let c: string | undefined = self; c !== undefined; c = superOf(view, c)) {
    const inherited = c !== self;
    const own = propertyStatics(view, c).filter((m) => m.name === name).map((m) => m.decl);
    const f = own.find((d) => d.kind === DECL_FIELD || d.kind === DECL_METHOD);
    if (f !== undefined && f.kind === DECL_FIELD) return { kind: "field", defKey: view.canonical(f.defKey), inherited };
    if (f !== undefined) return want === "set" ? undefined : { kind: "method", defKey: view.canonical(f.defKey), inherited };
    const acc = own.find((d) => d.kind === (want === "set" ? DECL_SETTER : DECL_GETTER));
    if (acc !== undefined && want !== "call") return { kind: want === "set" ? "setter" : "getter", defKey: view.canonical(acc.defKey), inherited };
    if (own.length > 0) return undefined;
  }
  return undefined;
}

/**
 * `length` and `name` of a function value: front-end data (ProgramView.fnInfo: inferred name, "" if anonymous; counted up to the first rest / defaulted parameter).
 * Class values: `name` is the class name ("" for anonymous classes, program-view.ts) and `length` counts only the constructor parameters declared by this class.
 */
export function closureProp(input: Pick<TableInput, "view" | "classValues" | "stdMethodClosures">, defKey: string, name: string): { readonly num?: number; readonly str?: string } | undefined {
  const { view } = input;
  const builtin = input.stdMethodClosures?.get(defKey);
  if (builtin !== undefined) {
    if (name === "name") return { str: builtin.name };
    if (name === "length") return { num: Math.max(0, (view.fnInfo(builtin.def)?.length ?? 1) - 1) };
  }
  const cv = input.classValues.get(defKey);
  if (cv !== undefined) {
    const cls = view.classInfo(cv.cls);
    if (name === "name") return { str: cls?.name ?? "" };
    if (name !== "length") return undefined;
    return { num: cls?.ctorDefKey === undefined ? 0 : view.fnInfo(cls.ctorDefKey)?.length ?? 0 };
  }
  const info = view.fnInfo(defKey);
  if (info === undefined) return undefined;
  if (name === "length") return { num: info.length };
  if (name === "name") return { str: info.name };
  return undefined;
}

/** The name `name` on the class is a field or accessor first (the method value entry yields to them). */
export function propShadow(cls: ClassView, name: string): boolean {
  return visibleField(cls, name) !== undefined || findAccessor(cls, "getter", name) !== undefined || findAccessor(cls, "setter", name) !== undefined;
}

/** The instance method taken as a value by name on the class (the resolved implementation; abstract methods have none). */
export function methodValue(cls: ClassView, name: string): MethodView | undefined {
  const m = cls.index.method.get(name);
  return m === undefined || m.isAbstract || propShadow(cls, name) ? undefined : m;
}

/** JS-visible instance fields (not hidden fields `#x` or capture fields `$cap$x` / `$box$x` of literal classes, FieldView.hidden). */
export function visibleField(cls: ClassView, name: string): FieldView | undefined {
  return cls.index.field.get(name);
}

/**
 * Own enumerable keys of a class instance (the `in` table and the TypeInfo.members of native classes use the same order): literal classes have the keys of the object literal (methods and accessors included, JS order);
 * plain classes the non-hidden fields (slot order, the creation order at construction). lith has no prototype chain, so methods and accessors of plain classes are not own properties.
 */
export function ownKeys(input: Pick<TableInput, "view" | "nativeClasses">, cls: ClassView): readonly string[] {
  const keys = cls.literalKeys ?? cls.fields.filter((f) => !isUnreachableByName(f)).map((f) => f.name);
  // Native classes: only the fields the manifest can read are visible own keys (an opaque handle has none)
  const native = input.nativeClasses.get(input.view.canonical(cls.defKey));
  if (native === undefined) return keys;
  return keys.filter((k) => {
    const f = native.fields.get(k);
    return f !== undefined && nativeFieldReadable(f);
  });
}

const ownKeySetCache = new WeakMap<NativeClasses, WeakMap<ClassView, ReadonlySet<string>>>(); // detour-ok: pure derived own-key Set per (nativeClasses, ClassView)

function ownKeySetOf(input: Pick<TableInput, "view" | "nativeClasses">, cls: ClassView): ReadonlySet<string> {
  let byClass = ownKeySetCache.get(input.nativeClasses);
  if (byClass === undefined) {
    byClass = new WeakMap<ClassView, ReadonlySet<string>>(); // detour-ok: per-ClassView own-key Set cache
    ownKeySetCache.set(input.nativeClasses, byClass);
  }
  let set = byClass.get(cls);
  if (set === undefined) {
    set = new Set(ownKeys(input, cls)); // detour-ok: O(1) membership Set over immutable ownKeys(input, cls)
    byClass.set(cls, set);
  }
  return set;
}

/** `name in o` is true on a class instance: an own key (as ownKeys; unreadable fields of native classes do not count). */
function classHasOwn(input: Pick<TableInput, "view" | "nativeClasses">, cls: ClassView, name: string): boolean {
  // The same set as ownKeys: a native class has only the manifest-readable fields as own keys
  return ownKeySetOf(input, cls).has(name);
}

/**
 * One row of TypeInfo.members (the single source for the runtime's own keys, own reads, descriptors and ToPrimitive probes, object/ext.rs):
 *   - data: a data field (slot, declared type of the Value field);
 *   - method: a method value (the implementation's `.rodata` static closure, filled into MemberInfo.value when the program root has it);
 *   - accessor: a getter / setter of one name merged into one row (MemberInfo.getter / setter are their selector adapter entries);
 *   - native: a manifest-readable field of a native class (MemberInfo.getter reads it at the manifest offset, without MEMBER_GETTER: it is a data property).
 * Methods and accessors of a class are on the prototype in JS and carry MEMBER_HIDDEN (not own properties); those of an object literal class are own enumerable.
 */
/** The library functions that the object of this class has as members (`Math.max`), by name. */
export function libraryFunctions(cls: ClassView): readonly (readonly [string, string])[] {
  return [...cls.library ?? []].flatMap(([name, m]) => m.kind === "function" ? [[name, m.def] as const] : []);
}

export type TypeMember =
  | { readonly kind: "data"; readonly name: string; readonly slot: number; readonly flags: number; readonly valueType: number | undefined; readonly inherited?: FieldDefault | undefined }
  | { readonly kind: "method"; readonly name: string; readonly method: Pick<MethodView, "defKey" | "ownerDef">; readonly flags: number }
  | { readonly kind: "accessor"; readonly name: string; readonly getter: AccessorView | undefined; readonly setter: AccessorView | undefined; readonly flags: number }
  | { readonly kind: "native"; readonly name: string; readonly field: NativeField; readonly flags: number };

/** Encode a built-in Error default in MemberInfo.value. */
export function defaultValueText(unit: UnitBuilder, d: FieldDefault): string {
  return d === undefined ? unit.codec.undef : `ptrtoint (ptr ${unit.strConst(d)} to ${unit.codec.word})`;
}

/**
 * The methods ES ToPrimitive takes by name: GetMethod(input, @@toPrimitive) (§7.1.1 step 2) and the two methodNames of OrdinaryToPrimitive
 *. std's ToPrimitive (core.ts) probes them through the runtime (has_property / get_property in object/ext.rs),
 * so every class needs static closures for method values of these names (m5-program-units.ts).
 */
export const TO_PRIMITIVE_METHODS: readonly string[] = [`${WELLKNOWN_KEY_PREFIX}toPrimitive`, "toString", "valueOf"];


/** The library marks the field, or a class between that of the instance and the one that declares it. */
function isNonEnumerable(view: ProgramView, cls: ClassView, f: FieldView): boolean {
  const marked = (def: string | undefined): boolean => def !== undefined && ((view.decl(def)?.flags ?? 0) & DECL_FLAG_NON_ENUMERABLE) !== 0;
  if (marked(f.fieldDefKey)) return true;
  for (let c: string | undefined = cls.defKey; c !== undefined; c = c === f.ownerDef ? undefined : superOf(view, c)) if (marked(c)) return true;
  return false;
}

/**
 * Type row members of a class instance (TypeInfo.members): object literal classes list fields, methods and accessors by literalKeys (JS own key order); plain classes the visible fields
 * (slot order, the creation order at construction), then accessors and method values (MEMBER_HIDDEN); native classes the manifest-readable fields (in ownKeys order) and method values.
 * Internal members of the library have no row: whoever reads the rows looks for the names of a program.
 */
export function typeMembers(input: Pick<TableInput, "view" | "nativeClasses">, cls: ClassView, hot = false): TypeMember[] {
  const { view } = input;
  const data = (f: FieldView, flags: number): TypeMember => ({
    kind: "data", name: f.name, slot: f.slot, valueType: hot || fieldStorageRep(view, f) === REP_VALUE ? f.type : undefined,
    // Fields whose compiled reads do not check VAL_HOLE cannot be deleted (MEMBER_NON_CONFIGURABLE, object-layout.ts fieldDeletable)
    // built-in Error: VAL_HOLE in the slot means it is absent and reading it gives the default (MemberInfo.value); own message / cause are not enumerable
    // Dynamic data writes consult this row even without a reflection trampoline.
    flags: flags | (f.fieldDefKey && ((view.decl(f.fieldDefKey)?.flags ?? 0) & DECL_FLAG_READONLY) ? MEMBER_READONLY : 0)
      | (fieldDeletable(view, f) ? 0 : MEMBER_NON_CONFIGURABLE) | (f.inherited === undefined ? 0 : MEMBER_INHERITED | (f.inherited.enumerable ? 0 : MEMBER_NON_ENUMERABLE))
      | (isNonEnumerable(view, cls, f) ? MEMBER_NON_ENUMERABLE : 0),
    inherited: f.inherited?.value,
  });
  const accessor = (name: string, flags: number): TypeMember | undefined => {
    const getter = findAccessor(cls, "getter", name);
    const setter = findAccessor(cls, "setter", name);
    if (getter === undefined && setter === undefined) return undefined;
    return { kind: "accessor", name, getter, setter, flags: flags | (getter !== undefined ? MEMBER_GETTER : 0) | (setter !== undefined ? MEMBER_SETTER : 0) };
  };
  const native = input.nativeClasses.get(view.canonical(cls.defKey));
  const out: TypeMember[] = [];
  if (native !== undefined) {
    for (const name of ownKeys(input, cls)) out.push({ kind: "native", name, field: native.fields.get(name)!, flags: 0 });
  } else if (cls.literalKeys !== undefined) {
    for (const name of cls.literalKeys) {
      const f = visibleField(cls, name);
      const row = f !== undefined ? data(f, 0) : accessor(name, 0);
      if (row !== undefined) {
        out.push(row);
        continue;
      }
      const m = methodValue(cls, name);
      if (m === undefined) throw new MirIce("prog_root", -1, `object literal key ${name} of ${cls.defKey} is neither a field, an accessor nor a method`);
      out.push({ kind: "method", name, method: m, flags: MEMBER_METHOD });
    }
    return out;
  } else {
    // A marked getter is an own property, and an object is born with it: `stack` is the first of an error.
    const own = new Set(cls.accessors.filter((a) => ((view.decl(a.defKey)?.flags ?? 0) & DECL_FLAG_NON_ENUMERABLE) !== 0).map((a) => a.name));
    for (const name of own) out.push(accessor(name, MEMBER_NON_ENUMERABLE)!);
    for (const f of cls.fields) if (!isUnreachableByName(f)) out.push(data(f, 0));
    for (const name of new Set(cls.accessors.map((a) => a.name))) if (!own.has(name) && !isInternalKey(name)) out.push(accessor(name, MEMBER_HIDDEN)!);
  }
  for (const m of cls.methods) if (!isInternalKey(m.name) && methodValue(cls, m.name) === m) out.push({ kind: "method", name: m.name, method: m, flags: MEMBER_METHOD | MEMBER_HIDDEN });
  // Math has its functions itself; those of `crypto.subtle` are on the prototype of a class that programs know.
  const inherited = cls.library !== undefined && [...view.stdGlobalClasses().values()].includes(view.canonical(cls.defKey));
  for (const [name, defKey] of libraryFunctions(cls)) {
    out.push({ kind: "method", name, method: { defKey, ownerDef: cls.defKey }, flags: MEMBER_METHOD | (inherited ? MEMBER_HIDDEN : MEMBER_NON_ENUMERABLE) });
  }
  return out;
}

/**
 * Type row members of a class value (TypeInfo.statics of the closure row): static fields declared by the class (global slots, MEMBER_GLOBAL), static methods (the value is a
 * static closure, non-enumerable) and static accessors (non-enumerable; getter / setter call the closure entry through adapter entries of the program root), then static members inherited up the parent chain
 * under other names (MEMBER_HIDDEN: in JS they are on the parent constructor, not own properties; reads and ToPrimitive probes see them).
 * An internal member of the library has a row only with `@reflect`: the runtime calls it by its key.
 */
export type StaticTypeMember =
  | { readonly kind: "field"; readonly name: string; readonly defKey: string; readonly flags: number }
  | { readonly kind: "method"; readonly name: string; readonly defKey: string; readonly flags: number }
  | { readonly kind: "accessor"; readonly name: string; readonly getter: string | undefined; readonly setter: string | undefined; readonly flags: number };

export function staticTypeMembers(view: ProgramView, cls: string): StaticTypeMember[] {
  const out: StaticTypeMember[] = [];
  const seen = new Set<string>();
  for (let c: string | undefined = view.canonical(cls), hidden = 0; c !== undefined; c = superOf(view, c), hidden = MEMBER_HIDDEN) {
    const accessors = new Map<string, { getter: string | undefined; setter: string | undefined }>();
    const own: StaticTypeMember[] = [];
    for (const m of propertyStatics(view, c)) {
      const internal = isInternalKey(m.name);
      if (internal && (m.decl.flags & DECL_FLAG_REFLECT) === 0) continue;
      const defKey = view.canonical(m.decl.defKey);
      if (m.decl.kind === DECL_GETTER || m.decl.kind === DECL_SETTER) {
        const kind = m.decl.kind === DECL_GETTER ? "getter" : "setter";
        const name = m.name;
        const a = accessors.get(name) ?? { getter: undefined, setter: undefined };
        if (kind === "getter") a.getter = defKey;
        else a.setter = defKey;
        if (!accessors.has(name)) {
          accessors.set(name, a);
          own.push({ kind: "accessor", name, getter: undefined, setter: undefined, flags: 0 });
        }
      } else if (m.decl.kind === DECL_FIELD) own.push({ kind: "field", name: m.name, defKey, flags: MEMBER_GLOBAL });
      else if (m.decl.kind === DECL_METHOD) own.push({ kind: "method", name: m.name, defKey, flags: MEMBER_METHOD | MEMBER_NON_ENUMERABLE | (internal ? MEMBER_HIDDEN : 0) });
    }
    for (const m of own) {
      if (seen.has(m.name)) continue;
      seen.add(m.name);
      if (m.kind === "accessor") {
        const a = accessors.get(m.name)!;
        const flags = MEMBER_NON_ENUMERABLE | (a.getter !== undefined ? MEMBER_GETTER : 0) | (a.setter !== undefined ? MEMBER_SETTER : 0);
        out.push({ kind: "accessor", name: m.name, getter: a.getter, setter: a.setter, flags: flags | hidden });
      } else out.push({ ...m, flags: m.flags | hidden });
    }
  }
  return out;
}

/** The internal static methods of a class value that have no row. A read of an instance member with the same internal name covers class values as well. */
export function rowlessStaticMethods(view: ProgramView, cls: string): { readonly name: string; readonly defKey: string }[] {
  const out: { name: string; defKey: string }[] = [];
  for (let c: string | undefined = view.canonical(cls); c !== undefined; c = superOf(view, c)) {
    for (const m of propertyStatics(view, c)) {
      if (m.decl.kind === DECL_METHOD && isInternalKey(m.name) && (m.decl.flags & DECL_FLAG_REFLECT) === 0) out.push({ name: m.name, defKey: view.canonical(m.decl.defKey) });
    }
  }
  return out;
}

/**
 * One row of the reflect member table (TypeInfo.members, lithrt_reflect_*): fields carry a slot number, accessors and methods only their kind. `defKey` is the member's declaration (the original declaration key in the layout for a field, the resolved implementation for accessors and methods); m5-reflect.ts adds adapter entries by its `@reflect` flag (`methodInfo`).
 */
export interface ReflectMember {
  readonly name: string;
  readonly slot: number;
  readonly flags: number;
  readonly valueType?: number | undefined;
  readonly defKey?: string | undefined;
  readonly methodInfo?: string | undefined;
}

/**
 * The reflect member table of a class instance: visible fields (slot order, as ownKeys of a plain class), instance accessors and method values (those classMember can see).
 * Accessors and methods without `@reflect` have no adapter entry: the runtime throws TypeError on computed-key reads and writes of them; data fields read as usual.
 */
export function reflectMembers(view: ProgramView, cls: ClassView): ReflectMember[] {
  // Fields whose compiled reads do not check VAL_HOLE cannot be deleted (MEMBER_NON_CONFIGURABLE, object-layout.ts fieldDeletable)
  const out: ReflectMember[] = [...cls.fields].filter((f) => !isUnreachableByName(f))
    .map((f) => ({ name: f.name, slot: f.slot, valueType: fieldStorageRep(view, f) === REP_VALUE ? f.type : undefined, flags: fieldDeletable(view, f) ? 0 : MEMBER_NON_CONFIGURABLE, defKey: f.fieldDefKey }));
  for (const a of cls.accessors) if (!isInternalKey(a.name)) {
    out.push({ name: a.name, slot: 0, flags: a.kind === "getter" ? MEMBER_GETTER : MEMBER_SETTER, defKey: view.canonical(a.defKey) });
  }
  for (const m of cls.methods) if (!isInternalKey(m.name) && methodValue(cls, m.name) === m) out.push({ name: m.name, slot: 0, flags: MEMBER_METHOD, defKey: view.canonical(m.defKey) });
  return out;
}

/** How one readable member of a type row is fetched. */
export type MemberRead =
  /** Instance field: boxed by slot kind. */
  | { readonly kind: "field"; readonly field: FieldView; readonly rep: number }
  /** Instance getter: call its method adapter entry (may throw). */
  | { readonly kind: "getter"; readonly acc: AccessorView }
  /** Instance method value: the most derived implementation's `.rodata` static closure, no allocation, always the same value per implementation. */
  | { readonly kind: "method"; readonly method: MethodView }
  | { readonly kind: "std-method"; readonly defKey: string }
  | { readonly kind: "std-function"; readonly defKey: string }
  /** `o.constructor`: without an own property of that name, the class value of the instance's class. */
  | { readonly kind: "constructor"; readonly classValue: string }
  /** Shape slot (always Value). */
  | { readonly kind: "slot"; readonly slot: number; readonly name: string }
  /** A field of a native class: read at the manifest offset and width (loadNativeField); undefined `field` means the manifest lacks it or cannot read it, and reading throws TypeError. */
  | { readonly kind: "native"; readonly name: string; readonly field: NativeField | undefined }
  /** A static member on a class value (a static getter may throw). */
  | { readonly kind: "static"; readonly member: StaticMember; readonly name: string }
  /** Compile-time constant: `name` / `length` of closures / class values. */
  | { readonly kind: "const"; readonly str?: string; readonly num?: number };

export interface MemberRow {
  readonly typeId: number;
  readonly read: MemberRead;
}

/**
 * The readable member `name` of a class instance: visible field -> getter -> method value -> dictionary key -> `constructor`; setter-only accessors and unknown names are
 * undefined.
 */
export function classMember(input: TableInput, cls: ClassView, name: string): MemberRead | undefined {
  const { view } = input;
  const f = visibleField(cls, name);
  const native = input.nativeClasses.get(view.canonical(cls.defKey));
  if (f !== undefined && native !== undefined) {
    const nf = native.fields.get(name);
    return { kind: "native", name, field: nf !== undefined && nativeFieldReadable(nf) ? nf : undefined };
  }
  if (f !== undefined) return { kind: "field", field: f, rep: fieldStorageRep(view, f) };
  const acc = findAccessor(cls, "getter", name);
  if (acc !== undefined) return { kind: "getter", acc };
  const m = methodValue(cls, name);
  if (m !== undefined) return { kind: "method", method: m };
  const library = cls.library?.get(name);
  if (library?.kind === "function") return { kind: "std-function", defKey: view.canonical(library.def) };
  if (name !== "constructor" || findAccessor(cls, "setter", name) !== undefined) return undefined;
  const key = sym.ctorKey(view.canonical(cls.defKey));
  return input.classValues.has(key) ? { kind: "constructor", classValue: key } : undefined;
}

/** The readable member `name` of a closure type row: class values look at static members first, then `name` / `length`. */
function closureMember(input: TableInput, defKey: string, name: string): MemberRead | undefined {
  const cv = input.classValues.get(defKey);
  const m = cv === undefined ? undefined : staticMember(input.view, cv.cls, name, "get");
  if (m !== undefined) return { kind: "static", member: m, name };
  const v = closureProp(input, defKey, name);
  if (v !== undefined) return { kind: "const", ...v };
  // A static setter without a getter hides the method that every function has.
  return cv !== undefined && staticMember(input.view, cv.cls, name, "set") !== undefined ? undefined : stdMethodRead(input, "CallableFunction", name);
}

/** Closure type rows that may have member `name`: plain closures have only `name` / `length` (closureProp) and the methods of Function, class values also static members. */
export function closuresWith(input: TableInput, name: string): readonly ClosureRow[] {
  return name === "name" || name === "length" || stdMethodRead(input, "CallableFunction", name) !== undefined ? input.closures : input.classValueClosures;
}

/** Shape slots indexed by field name: the `shapes` of one `input` are scanned once, instead of linear scans in `readableRows` / `ownRows` / `propFn(set)`. */
export function shapeFieldsOf(input: TableInput, name: string): readonly ShapeFieldHit[] {
  let idx = input.shapeFields;
  if (idx === undefined) {
    const built = new Map<string, ShapeFieldHit[]>(); // detour-ok: pure derived index on TableInput.shapes
    for (const s of input.shapes) {
      for (const f of s.fields) {
        pushTo(built, f.name, { typeId: s.typeId, slot: f.slot });
      }
    }
    input.shapeFields = built;
    idx = built;
  }
  return idx.get(name) ?? [];
}

/** The headers of the values of each owner. A boolean and most numbers have none: their reads are the branch for immediate values (propFn in m5-tables.ts). */
export const METHOD_OWNER_TYPES: Readonly<Record<MethodOwner, readonly number[]>> = {
  Array: [TYPE_NUMBER_ARRAY, TYPE_VALUE_ARRAY],
  String: [TYPE_ASCII_STRING, TYPE_UTF16_STRING, TYPE_UTF8_STRING],
  CallableFunction: [TYPE_NATIVE_FUNCTION], // and every closure row (closureMember)
  Number: [TYPE_BOXED_I32],
  Boolean: [],
  BigInt: [TYPE_BIGINT, TYPE_BOXED_I64],
  Object: [], // every plain object: what has no row of its own (propFn in m5-tables.ts)
};

/** The method `name` of an owner as a value, when the program root has its closure. One that takes no receiver (`constructor`) is the library function itself. */
export function stdMethodRead(input: TableInput, owner: MethodOwner, name: string): MemberRead | undefined {
  const m = input.closedReceivers ? undefined : input.view.stdPrototypeMethod(owner, name);
  if (m === undefined) return undefined;
  if (!m.takesSelf) return { kind: "std-function", defKey: m.defKey };
  return input.stdMethodClosures?.has(sym.stdMethodKey(m.defKey)) === false ? undefined : { kind: "std-method", defKey: m.defKey };
}

/** Every type row that has the member when reading `o.name` (classes, closures / class values, shapes, in this order). */
export function readableRows(input: TableInput, name: string): MemberRow[] {
  const out: MemberRow[] = [];
  for (const owner of METHOD_OWNERS) {
    const read = stdMethodRead(input, owner, name);
    if (read !== undefined) for (const typeId of METHOD_OWNER_TYPES[owner]) out.push({ typeId, read });
  }
  for (const row of input.classes) {
    const read = classMember(input, row.cls, name);
    if (read !== undefined) out.push({ typeId: row.typeId, read });
  }
  for (const c of closuresWith(input, name)) {
    const read = closureMember(input, c.defKey, name);
    if (read !== undefined) out.push({ typeId: c.typeId, read });
  }
  for (const hit of shapeFieldsOf(input, name)) {
    out.push({ typeId: hit.typeId, read: { kind: "slot", slot: hit.slot, name } });
  }
  return out;
}

/**
 * One type row of `name in o`: when `slot` is a Value data slot, run time checks whether it is
 * VAL_HOLE (deleted: then look in the ext table); otherwise always true.
 */
export interface OwnRow {
  readonly typeId: number;
  readonly slot?: number;
}

/** A built-in Error field whose absence is a property of the prototype (`in` is true): a default other than undefined. */
function onPrototype(f: FieldView): boolean {
  return f.inherited !== undefined && f.inherited.value !== undefined;
}

/** The members JS keeps on a class's prototype chain, and those of a library object: they have no slot, and only the name is needed. */
function hasWithoutSlot(cls: ClassView, name: string): boolean {
  return cls.library?.get(name)?.kind === "function" || methodValue(cls, name) !== undefined || findAccessor(cls, "getter", name) !== undefined || findAccessor(cls, "setter", name) !== undefined
    || (name === "constructor" && cls.literalKeys === undefined);
}

/**
 * The classes that have `name` and give no value for it: a setter without a getter, and `constructor` where programs cannot name the class.
 * Object.prototype is not asked past them.
 */
export function unreadableRows(input: TableInput, name: string): number[] {
  return input.classes.filter(({ cls }) => hasWithoutSlot(cls, name) && classMember(input, cls, name) === undefined).map((row) => row.typeId);
}

/** Type rows where `name in o` may be true: class instances by own keys (dictionary classes by their table), closures / class values and shapes by readable members. */
export function ownRows(input: TableInput, name: string): OwnRow[] {
  const out: OwnRow[] = [];
  for (const row of input.classes) {
    if (classHasOwn(input, row.cls, name)) {
      const f = visibleField(row.cls, name);
      // a built-in Error field with a default other than undefined is always present for `in` (its default is on the prototype
      // in JS): no slot test; an absent cause is an optional field, present when its slot is not a hole
      const valueSlot = f !== undefined && !onPrototype(f) && !input.nativeClasses.has(input.view.canonical(row.cls.defKey)) && fieldStorageRep(input.view, f) === REP_VALUE;
      out.push(valueSlot ? { typeId: row.typeId, slot: f.slot } : { typeId: row.typeId });
    } else if (hasWithoutSlot(row.cls, name)) out.push({ typeId: row.typeId });
  }
  // Only the name counts here: the method need not be in the program.
  if (!input.closedReceivers && input.view.stdPrototypeMethod("Array", name) !== undefined) {
    for (const typeId of METHOD_OWNER_TYPES.Array) out.push({ typeId });
  }
  const onFunctions = !input.closedReceivers && input.view.stdPrototypeMethod("CallableFunction", name) !== undefined;
  if (onFunctions) out.push({ typeId: TYPE_NATIVE_FUNCTION });
  for (const c of onFunctions ? input.closures : closuresWith(input, name)) {
    if (onFunctions || closureMember(input, c.defKey, name) !== undefined) out.push({ typeId: c.typeId });
  }
  for (const hit of shapeFieldsOf(input, name)) {
    out.push({ typeId: hit.typeId, slot: hit.slot });
  }
  return out;
}

/**
 * The type rows whose member `name` is a function of the library that no write can replace: a method of arrays or functions, and a static
 * member of a library function, class or object. A call that sees the receiver's type is bound to the function and never asks the object.
 */
export function boundLibraryRows(input: TableInput, name: string): ReadonlySet<number> {
  const out = new Set<number>(), { view } = input;
  if (input.closedReceivers) return out;
  if (view.stdPrototypeMethod("Array", name) !== undefined) for (const id of METHOD_OWNER_TYPES.Array) out.add(id);
  const onFunctions = view.stdPrototypeMethod("CallableFunction", name) !== undefined, holders = view.stdStaticHolders?.(name);
  if (onFunctions) out.add(TYPE_NATIVE_FUNCTION);
  for (const c of input.closures) {
    const cls = input.classValues.get(c.defKey)?.cls;
    if (onFunctions && (cls === undefined || staticMember(view, cls, name, "set") === undefined) || holders?.has(cls ?? c.defKey)) out.add(c.typeId);
  }
  for (const row of input.classes) if (row.cls.library?.has(name)) out.add(row.typeId);
  return out;
}

/** Whether the ext table of object `%self` has `name` (false for non-unified objects): i1. */
export function emitExtHas(cg: CodeGen, name: string): string {
  return cg.assign(`call zeroext i1 ${cg.unit.useRt("lithrt_object_ext_has")}(ptr ${cg.heap()}, ${cg.codec.word} %self, ptr ${cg.unit.strConst(name)})`);
}

/** The value of `name` in the ext table of object `%self` (undefined if absent or not a unified object): i64 Value. */
export function emitExtGet(cg: CodeGen, name: string): string {
  return cg.assign(`call ${cg.codec.word} ${cg.unit.useRt("lithrt_object_ext_get")}(ptr ${cg.heap()}, ${cg.codec.word} %self, ptr ${cg.unit.strConst(name)})`);
}

/** Whether Value data slot `p` is present: not VAL_HOLE, or written again into the ext table after deletion. i1. */
export function emitSlotPresent(cg: CodeGen, p: string, name: string): string {
  const [v, live, out] = [cg.tmp(), cg.tmp(), cg.tmp()];
  const ext = cg.newLabel("hole");
  const fast = cg.newLabel("live");
  const join = cg.newLabel("present");
  cg.line(`${v} = load ${cg.codec.word}, ptr ${p}, align ${cg.codec.align}`);
  cg.line(`${live} = icmp ne ${cg.codec.word} ${v}, ${cg.codec.hole}`);
  cg.enterIf(live, fast, ext);
  cg.line(`br label %${join}`);
  cg.startLabel(ext);
  const e = emitExtHas(cg, name);
  cg.continueAt(join);
  cg.line(`${out} = phi i1 [ true, %${fast} ], [ ${e}, %${ext} ]`);
  return out;
}

/**
 * The writable member `name` of a class instance: visible field or setter (else undefined: written into the object's ext table). Fields of native classes are not writable
 * (the manifest has no native setters; a Rust struct is never written by slot offset), writing throws TypeError.
 */
export function classWritable(input: TableInput, cls: ClassView, name: string):
  | { readonly kind: "field"; readonly field: FieldView }
  | { readonly kind: "setter"; readonly acc: AccessorView }
  | undefined {
  const { view } = input;
  const f = visibleField(cls, name);
  if (f !== undefined && input.nativeClasses.has(view.canonical(cls.defKey))) return undefined;
  if (f !== undefined) return { kind: "field", field: f };
  const acc = findAccessor(cls, "setter", name);
  if (acc !== undefined) return { kind: "setter", acc };
  return undefined;
}

/**
 * Calls std language item `lang` directly: arguments are boxed by their direct-entry representations or checked-unboxed through the one guard, and the result is returned after the
 * exception check (exceptions take cg's exception exit). Reports an ICE if the program lacks the item (the real HIR closure supplies it).
 */
export function callStdDef(cg: CodeGen, view: ProgramView, def: string, label: string, args: readonly { readonly text: string; readonly rep: number }[]): { readonly text: string; readonly rep: number } {
  const sig = calleeSig(view, def);
  if (sig.params.length !== args.length) throw new MirIce("prog_root", -1, `${label} takes ${sig.params.length} arguments, not ${args.length}`);
  const texts = args.map((a, k) => {
    const want = sig.params[k]!;
    if (want === a.rep) return a.text;
    if (want === REP_VALUE) return cg.box(a.text, a.rep);
    // The receiver type is fixed by the type_id branch of the dispatch table: only the target representation is checked (type 0 = unknown; emitTypeCheckAndUnbox checks by representation)
    if (a.rep === REP_VALUE) return emitTypeCheckAndUnbox(cg, view.types, a.text, REP_VALUE, 0, want);
    throw new MirIce("prog_root", -1, `${label}: argument ${k} is ${cg.codec.llType(a.rep)}, the entry takes ${cg.codec.llType(want)}`);
  });
  const decl = cg.codec.directDecl(sig);
  const ref = cg.unit.useExternFn(cg.unit.sym.fn(def), decl.ret, decl.params);
  const raw = cg.assign(`call ${decl.ret} ${ref}(ptr %iso${texts.map((t, k) => `, ${decl.params[k + 1]} ${t}`).join("")})`);
  return { text: cg.checkedResult(raw, sig.ret), rep: sig.ret };
}

export function callLangItem(cg: CodeGen, view: ProgramView, lang: string, args: readonly { readonly text: string; readonly rep: number }[]): { readonly text: string; readonly rep: number } {
  const def = view.langItem(lang);
  if (def === undefined) throw new MirIce("prog_root", -1, `property tables need std's @lang ${lang}, which is not in the program`);
  return callStdDef(cg, view, def, `@lang ${lang}`, args);
}

/** The result of a language item call as Value. */
export function langValue(cg: CodeGen, r: { readonly text: string; readonly rep: number }): string {
  return r.rep === REP_VALUE ? r.text : cg.box(r.text, r.rep);
}

/** Common prologue: if self is a heap pointer, read type_id into %tid, else jump to %nonobj. */
export function prologue(cg: CodeGen): void {
  checkedReceiver(cg);
  loadTypeId(cg);
}

export function checkedReceiver(cg: CodeGen): void {
  cg.startLabel("start");
  const ref = cg.codec.isHeap(cg, "%self");
  cg.enterIf(ref, "obj", "nonobj");
  cg.line(`%p = inttoptr ${cg.codec.word} %self to ptr`);
}

export function loadTypeId(cg: CodeGen): void {
  cg.line(`%tid = and i32 ${cg.typeFlags("%p")}, ${TYPE_ID_MASK}`);
}

/** Address of the global slot of a static field. */
export function staticSlotPtr(cg: CodeGen, input: TableInput, defKey: string): string {
  const slot = input.globalSlot.get(defKey);
  if (slot === undefined) throw new Error(`static field ${defKey} has no global slot`);
  if (cg.unit.dev) return cg.imageSlot(cg.unit.useNumber(NUM_GOFF, defKey, "", sym.goff(defKey)));
  const g = cg.tmp();
  const p = cg.tmp();
  cg.line(`${g} = load ptr, ptr %iso, align ${cg.codec.align}`);
  cg.line(`${p} = getelementptr inbounds ${cg.codec.word}, ptr ${g}, ${cg.codec.word} ${slot}`);
  return p;
}

/** Calls the closure entry of a static accessor / method (no environment, %clo unread; this_val is the class value). */
export function staticThunkCall(cg: CodeGen, defKey: string, argv: string, argc: number | string): string {
  return cg.assign(`call ${cg.codec.word} ${cg.unit.useExternFn(cg.unit.sym.cthunk(defKey, "default"), cg.codec.word, ["ptr", "ptr", cg.codec.word, "ptr", "i32"])}(ptr %iso, ptr %p, ${cg.codec.word} %self, ptr ${argv}, i32 ${argc})`);
}

/** A static closure (`@lith_sclo` in `.rodata`) as Value. */
function scloValue(unit: UnitBuilder, defKey: string): string {
  return `ptrtoint (ptr ${unit.useExternData(unit.sym.sclo(defKey), "i8")} to ${unit.codec.word})`;
}

/** A static data member of a parent, and a static method of the class itself, can be hidden by a data property that a write has made on the class value. */
export function staticMayBeHidden(m: StaticMember): boolean {
  return m.kind === "method" || (m.kind === "field" && m.inherited);
}

/**
 * Asks whether any class value of the heap has a property that hides a static. If so, the code goes on in `hidden` with the value that the runtime finds
 * under the name along the chain, which is returned; else in `plain`, which the caller starts.
 */
export function emitHiddenStatic(cg: CodeGen, name: string, hidden: string, plain: string): string {
  const any = cg.assign(`call zeroext i1 ${cg.unit.useRt("lithrt_object_shadows_any")}(ptr ${cg.heap()})`);
  cg.enterIf(any, hidden, plain);
  return cg.assign(`call ${cg.codec.word} ${cg.unit.useRt("lithrt_object_get_property")}(ptr %iso, ${cg.codec.word} %self, ptr ${cg.unit.strConst(name)})`);
}

/**
 * What `%self` has as `name` where no row of a type says it, given its own property `value`: a method of Object.prototype, or `constructor`, if it has no
 * own property of that name. A function has methods of its own; one that is missing there stays undefined.
 */
export function emitInherited(cg: CodeGen, input: TableInput, name: string, value: string): string {
  const read = stdMethodRead({ ...input, closedReceivers: false }, "Object", name);
  if (read === undefined) return value;
  const given = cg.assign(`icmp ne ${cg.codec.word} ${value}, ${cg.codec.undef}`), own = emitExtHas(cg, name);
  const isFn = cg.assign(`call zeroext i1 ${cg.unit.useRt("lithrt_value_is_function")}(ptr ${cg.heap()}, ${cg.codec.word} %self)`);
  const keep = cg.assign(`or i1 ${cg.assign(`or i1 ${given}, ${own}`)}, ${isFn}`);
  return cg.assign(`select i1 ${keep}, ${cg.codec.word} ${value}, ${cg.codec.word} ${emitReadMember(cg, input, read)}`);
}

/** The value of a static that can be hidden. */
function emitShadowedStatic(cg: CodeGen, name: string, declared: () => string): string {
  const hidden = cg.newLabel("static.hidden"), plain = cg.newLabel("static.plain"), done = cg.newLabel("static.value");
  const found = emitHiddenStatic(cg, name, hidden, plain);
  cg.line(`br label %${done}`);
  cg.startLabel(plain);
  const value = declared();
  cg.continueAt(done);
  return cg.assign(`phi ${cg.codec.word} [ ${found}, %${hidden} ], [ ${value}, %${plain} ]`);
}

/** Emits the read of one member; the result is an i64 Value (VAL_EXCEPTION when a getter throws). */
export function emitReadMember(cg: CodeGen, input: TableInput, read: MemberRead): string {
  const { view } = input;
  switch (read.kind) {
    case "field": {
      const p = cg.objectSlot("%p", read.field.slot);
      const r = cg.tmp();
      if (read.rep === REP_F64) {
        cg.line(`${r} = load ${cg.codec.numberType}, ptr ${p}, align ${cg.codec.align}`);
        return cg.box(r, REP_F64);
      }
      if (read.rep === REP_BOOL) {
        const w = cg.assign(`load i32, ptr ${p}, align 4`);
        cg.line(`${r} = icmp ne i32 ${w}, 0`);
        return cg.box(r, REP_BOOL);
      }
      return objectValueSlot(cg, p, "%self", read.field.name);
    }
    case "getter": {
      return cg.assign(`call ${cg.codec.word} ${cg.unit.useExternFn(sym.mthunk(view.canonical(read.acc.defKey)), cg.codec.word, ["ptr", cg.codec.word])}(ptr %iso, ${cg.codec.word} %self)`);
    }
    case "constructor":
    case "method": {
      // An own property shadows the inherited closure even when its value is undefined.
      const name = read.kind === "constructor" ? "constructor" : read.method.name;
      const key = read.kind === "constructor" ? read.classValue : view.canonical(read.method.defKey);
      const found = emitExtHas(cg, name);
      const own = cg.newLabel("own.method");
      const fallback = cg.curLabel;
      const done = cg.newLabel("method.value");
      cg.enterIf(found, own, done);
      const value = emitExtGet(cg, name);
      cg.continueAt(done);
      return cg.assign(`phi ${cg.codec.word} [ ${value}, %${own} ], [ ${scloValue(cg.unit, key)}, %${fallback} ]`);
    }
    case "std-method":
      return scloValue(cg.unit, sym.stdMethodKey(read.defKey));
    case "std-function":
      return scloValue(cg.unit, read.defKey);
    case "slot": {
      const p = cg.objectSlot("%p", read.slot);
      return objectValueSlot(cg, p, "%self", read.name);
    }
    case "native": {
      if (read.field !== undefined) return loadNativeField(cg, "%p", read.field, REP_VALUE);
      // The manifest lacks this field or cannot read its kind (references, 64-bit integers): throw TypeError, never read by slot offset
      cg.line(`call void ${cg.unit.useExternFn(CG_RAISE, "void", ["ptr", "i32", "ptr"])}(ptr %iso, i32 0, ptr ${cg.unit.errorText(`native field ${read.name} cannot be read reflectively`)})`);
      return cg.codec.exception;
    }
    case "static": {
      const m = read.member;
      const value = (): string => m.kind === "method" ? scloValue(cg.unit, m.defKey)
        : cg.assign(`load ${cg.codec.word}, ptr ${staticSlotPtr(cg, input, m.defKey)}, align ${cg.codec.align}`);
      if (staticMayBeHidden(m)) return emitShadowedStatic(cg, read.name, value);
      if (m.kind === "field") return value();
      const argv = cg.assign(`alloca ${cg.codec.word}, align ${cg.codec.align}`);
      return staticThunkCall(cg, m.defKey, argv, 0);
    }
    case "const":
      return read.str !== undefined ? cg.box(cg.unit.strConst(read.str), REP_REF) : cg.box(`${read.num!}.0`, REP_F64);
  }
}

/** Whether this read may give VAL_EXCEPTION (calls a getter). */
export function readMayThrow(read: MemberRead): boolean {
  return read.kind === "getter" || (read.kind === "static" && read.member.kind === "getter") || (read.kind === "native" && read.field === undefined);
}
