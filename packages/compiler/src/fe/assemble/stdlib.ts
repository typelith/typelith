// @typelith/compiler/fe standard library binding table:
//   - StdIndex: resolves the __lib_* and __rt_* exports of std to implementation declarations through GlobalDeclTable.
//   - libClassAliasesOfSeg: lib classes in a segment's types (`std:lib/lib.es5.d.ts#Error`) → the std class that implements them
//     (`__lib_Error`). They become canonical aliases in the declaration table, so the type pool, class table and backend use the implementation.
// A spec path names an ECMAScript / WinterCG built-in: global `X` (value, class, function), static member `X.m`, instance member
// `I.prototype.m` (I is the lib interface of the instance type; primitives use String / Number / Boolean / BigInt, arrays and tuples
// Array, functions Function); `X call` / `X new` are the call / construct behavior of a global constructor.
// No node:* dependency, no TS enum, no mutable module state.

import { STD_BRAND_GROUPS, STD_BRAND_STD_STATE } from "../../emit/ir/m5-abi.gen.ts";
import { NO_TYPE, asBindingId, asDefRef, asLocalTypeId, asStrId, splitDefKey, type DefKey, type LocalTypeId, type ModuleKey, type NodeId } from "../../hir/ids.ts";
import { readCallArgAt, readCallArgCount, readLitNum, readSliceAt, readSliceLen, readPropNameId, readPropObject } from "../../hir/tree/ops.ts";
import { HK_ARRAY_LIT, HK_LIT_NUM, HK_GLOBAL_GET, HK_LET, HK_PROP, TK_IDENT, TK_VAR_STMT, VAR_CONST } from "../../hir/schema.ts";
import { stdMembersOf, type StdBinding } from "../../hir/shared/method-owners.ts";
import type { GlobalDeclTable } from "./decls.ts";
import { DECL_CLASS, DECL_FUNC, DECL_GLOBAL, BIND_IMPORT, defRefIndex, isImportDefRef, type ReadableSeg } from "../../hir/tree/segment.ts";
import {
  ADMITS_BIGINT, ADMITS_BOOLEAN, ADMITS_NUMBER, ADMITS_STRING, LIT_BIGINT, LIT_BOOLEAN, LIT_NUMBER, LIT_STRING,
  TY_ARRAY, TY_BIGINT, TY_BOOLEAN, TY_CLASS, TY_DELAYED, TY_ENUM, TY_FUNC, TY_IFACE, TY_INTERSECTION, TY_LIT, TY_NUMBER, TY_OBJECT, TY_STRING, TY_TEMPLATE, TY_TUPLE,
  TY_UNION, primitiveAdmits,
  TypeTable,
} from "../../hir/types/types.ts";

/** The sole, validated length in the std Array constructor's rest pack.
 * Reachability and M1 must agree on exactly which calls need no std body.
 * Keep dynamic lengths, RangeError and element overloads in arrayFromArgs. */
export function arrayLengthLiteral(seg: ReadableSeg, call: NodeId): NodeId | undefined {
  if (readCallArgCount(seg, call) !== 1) return undefined;
  const pack = readCallArgAt(seg, call, 0);
  if (seg.kindOf(pack) !== HK_ARRAY_LIT || readSliceLen(seg, pack) !== 1) return undefined;
  const arg = readSliceAt(seg, pack, 0);
  if (seg.kindOf(arg) !== HK_LIT_NUM) return undefined;
  const length = readLitNum(seg, seg.at(arg, HK_LIT_NUM));
  return Number.isInteger(length) && length >= 0 && length <= 0xffff_ffff ? arg : undefined;
}

export type StdDeclKind = "function" | "class" | "const" | "let" | "method";

export interface StdBindTarget extends StdBinding {
  readonly def: DefKey;
  readonly kind: StdDeclKind;
  /** Source file that declares it (normalized absolute path): the module graph adds that std module from it */
  readonly file: string;
}

export interface StdIndexEntryInput {
  readonly tag: "lib" | "lang";
  readonly value: string;
  readonly role?: "call" | "new" | undefined;
  /** Structured metadata: when a `__rt_value_<Owner>$prototype$<member>` export supplies a method-value substitute. */
  readonly methodValueFor?: string | undefined;
  readonly owner?: string | undefined;
  readonly holder?: string | undefined;
  readonly member?: string | undefined;
  readonly symbol?: boolean | undefined;
  readonly def: DefKey;
  readonly kind: StdDeclKind;
  readonly file?: string | undefined;
}

/** Grammar of public export names; aliases are resolved independently by GlobalDeclTable. */
export function stdBindingName(name: string): Pick<StdIndexEntryInput, "tag" | "value" | "role" | "methodValueFor" | "owner" | "holder" | "member" | "symbol"> | undefined {
  if (name.startsWith("__rt_")) {
    const value = name.slice(5);
    if (value.startsWith("value_")) {
      const path = value.slice(6);
      if (!/^[A-Za-z_]\w*(?:\$[A-Za-z_]\w*)*(?:\$\$[A-Za-z_]\w*)?$/.test(path)) {
        throw new Error(`invalid runtime method value ${name}`);
      }
      return { tag: "lang", value, methodValueFor: path.replaceAll("$$", ".@@").replaceAll("$", ".") };
    }
    if (!/^[A-Za-z_]\w*$/.test(value)) throw new Error(`invalid runtime item ${name}`);
    return { tag: "lang", value };
  }
  if (!name.startsWith("__lib_")) return undefined;
  const tail = name.slice(6);
  const role = tail.startsWith("call_") ? "call" : tail.startsWith("new_") ? "new" : undefined;
  const path = role === undefined ? tail : tail.slice(role.length + 1);
  if (!/^[A-Za-z_]\w*(?:\$[A-Za-z_]\w*)*(?:\$\$[A-Za-z_]\w*)?$/.test(path)) {
    throw new Error(`invalid library export ${name}`);
  }
  const [names, symbol] = path.split("$$") as [string, string?];
  const parts = names.split("$");
  if (symbol !== undefined) parts.push("@@" + symbol);
  return { tag: "lib", value: parts.join("."), role, member: parts.at(-1)!,
    ...(parts.length === 3 && parts[1] === "prototype" ? { owner: parts[0]! } : parts.length > 1 ? { holder: parts.slice(0, -1).join(".") } : {}), ...(symbol === undefined ? {} : { symbol: true }) };
}

/** TIR encodes well-known property keys separately from user strings such as "@@iterator". */
export function libMemberName(tirName: string): string | undefined {
  if (tirName.startsWith("@\x01")) return "@@" + tirName.slice(2);
  return tirName.startsWith("@@") ? undefined : tirName;
}

/** Table key of a public library binding: the spec path, plus a space and the role when it has a call / construct role */
export function stdLibKey(path: string, role?: "call" | "new"): string {
  return role === undefined ? path : `${path} ${role}`;
}

export class StdIndex {
  readonly lib: ReadonlyMap<string, StdBindTarget>;
  readonly lang: ReadonlyMap<string, StdBindTarget>;
  /** Prototype member path (e.g. `"Array.prototype.join"`) -> std method-value helper target. */
  readonly methodValueLang: ReadonlyMap<string, StdBindTarget>;
  /** Annotation errors such as a key that appears twice (errors from the checker and duplicate keys found here) */
  readonly errors: readonly string[];
  /** See stdMembersOf. */
  readonly members: ReadonlyMap<string, ReadonlyMap<string, StdBindTarget>>;
  private constructor(
    lib: Map<string, StdBindTarget>,
    lang: Map<string, StdBindTarget>,
    methodValueLang: Map<string, StdBindTarget>,
    errors: string[],
  ) {
    this.lib = lib;
    this.lang = lang;
    this.methodValueLang = methodValueLang;
    this.errors = errors;
    this.members = stdMembersOf(lib);
  }

  /** Method-value helpers registered for any owner whose member name equals `member` (used by reachability on HK_PROP). */
  methodValuesForMember(member: string): StdBindTarget[] {
    const out: StdBindTarget[] = [];
    const suffix = `.prototype.${member}`;
    for (const [path, target] of this.methodValueLang) {
      if (path.endsWith(suffix)) out.push(target);
    }
    return out;
  }

  /** Collect public bindings by their public export name, resolving aliases to the defining module. */
  static fromExports(decls: GlobalDeclTable, files: ReadonlyMap<ModuleKey, string>): StdIndex {
    const entries: StdIndexEntryInput[] = [];
    for (const module of files.keys()) {
      if (!module.startsWith("std:")) continue;
      for (const name of decls.moduleExportNames(module)) {
        const binding = stdBindingName(name);
        if (binding === undefined) continue;
        const decl = decls.getDecl(decls.resolveExport(module, name)!);
        if (decl === undefined || !files.has(decl.moduleKey) || !decl.moduleKey.startsWith("std:")) {
          throw new Error(`privileged export ${module}#${name} must resolve to a std declaration`);
        }
        const kind = decl.kind === DECL_CLASS ? "class" : decl.kind === DECL_FUNC ? "function"
          : decl.kind === DECL_GLOBAL ? "const" : undefined;
        if (kind === undefined) throw new Error(`unsupported declaration for ${module}#${name}`);
        entries.push({ ...binding, kind, def: decl.defKey, file: files.get(decl.moduleKey) });
      }
    }
    const combined = StdIndex.fromEntries(entries);
    if (combined.errors.length > 0) throw new Error(combined.errors.join("\n"));
    // Validate declaration identities before reachability removes unused std classes.
    if (combined.lib.has("ArrayBuffer")) {
      for (const [brand, names] of STD_BRAND_GROUPS) {
        if (brand !== STD_BRAND_STD_STATE) continue;
        for (const name of names) {
          if (combined.lang.get(name)?.kind !== "class") throw new Error(`missing std state class __rt_${name}`);
        }
      }
    }
    return combined;
  }

  static fromEntries(entries: readonly StdIndexEntryInput[], initialErrors: readonly string[] = []): StdIndex {
    const lib = new Map<string, StdBindTarget>();
    const lang = new Map<string, StdBindTarget>();
    const methodValueLang = new Map<string, StdBindTarget>();
    const errors = initialErrors.slice();
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!;
      const target: StdBindTarget = { def: e.def, kind: e.kind, file: e.file ?? "",
        ...(e.member === undefined ? {} : { member: e.member }), ...(e.role === undefined ? {} : { role: e.role }),
        ...(e.owner === undefined ? {} : { owner: e.owner }), ...(e.holder === undefined ? {} : { holder: e.holder }), ...(e.symbol === undefined ? {} : { symbol: e.symbol }) };
      const table = e.tag === "lib" ? lib : lang;
      const key = e.tag === "lib" ? stdLibKey(e.value, e.role) : e.value;
      const prev = table.get(key);
      if (prev !== undefined && prev.def !== e.def) {
        errors.push(`@${e.tag} ${key} is declared twice (${prev.def}, ${e.def})`);
        continue;
      }
      table.set(key, target);
      if (e.methodValueFor !== undefined) {
        const prevMv = methodValueLang.get(e.methodValueFor);
        if (prevMv !== undefined && prevMv.def !== e.def) {
          errors.push(`method value ${e.methodValueFor} is declared twice (${prevMv.def}, ${e.def})`);
          continue;
        }
        methodValueLang.set(e.methodValueFor, target);
      }
    }
    errors.sort();
    return new StdIndex(lib, lang, methodValueLang, errors);
  }

  static empty(): StdIndex {
    return new StdIndex(new Map(), new Map(), new Map(), []);
  }

  /** Wire form across Workers (plain structured-clone data); entries in insertion order, so fromWire restores the same iteration order. */
  toWire(): StdIndexWire {
    return { lib: [...this.lib], lang: [...this.lang], methodValueLang: [...this.methodValueLang], errors: this.errors.slice() };
  }

  static fromWire(w: StdIndexWire): StdIndex {
    return new StdIndex(new Map(w.lib), new Map(w.lang), new Map(w.methodValueLang ?? []), w.errors.slice());
  }
}

/** Wire form of StdIndex (one encoding, read and written only in toWire / fromWire). */
export interface StdIndexWire {
  readonly lib: readonly (readonly [string, StdBindTarget])[];
  readonly lang: readonly (readonly [string, StdBindTarget])[];
  readonly methodValueLang?: readonly (readonly [string, StdBindTarget])[] | undefined;
  readonly errors: readonly string[];
}

/**
 * Owners of a receiver type (the `O.prototype` prefix of instance member spec paths): primitives use the ECMAScript wrapper object,
 * arrays / tuples Array (lib interfaces that extend Array are arrays too; for their own members see libArrayIfaceMemberKey),
 * functions Function, interfaces / classes declared in lib modules their declaration path; a union takes the owners of its members; an
 * enum (and member type E.A) value is a member number or string, owner Number / String (both for mixed enums). Others (user classes, object literals, type parameters) have no owner.
 */
export function libOwnersOfType(
  table: TypeTable,
  typeId: LocalTypeId,
  libModules: ReadonlySet<ModuleKey>,
  out: Set<string>,
  depth = 0,
): void {
  if ((typeId as number) <= 0 || depth > 8) return;
  const e = table.getType(typeId);
  if (e === undefined) return;
  switch (e.tag) {
    case TY_STRING:
    case TY_TEMPLATE:
      out.add("String");
      return;
    case TY_NUMBER:
      out.add("Number");
      return;
    case TY_BOOLEAN:
      out.add("Boolean");
      return;
    case TY_BIGINT:
      out.add("BigInt");
      return;
    case TY_LIT:
      if (e.lit.kind === LIT_STRING) out.add("String");
      else if (e.lit.kind === LIT_NUMBER) out.add("Number");
      else if (e.lit.kind === LIT_BOOLEAN) out.add("Boolean");
      else if (e.lit.kind === LIT_BIGINT) out.add("BigInt");
      return;
    case TY_ENUM:
      for (let i = 0; i < e.members.length; i++) {
        const m = e.members[i]!;
        if (e.memberName === "" || m.name === e.memberName) out.add(m.kind === LIT_NUMBER ? "Number" : "String");
      }
      return;
    case TY_ARRAY:
    case TY_TUPLE:
      out.add("Array");
      return;
    case TY_FUNC:
      out.add("Function");
      return;
    case TY_IFACE:
    case TY_CLASS: {
      const { moduleKey, declPath } = splitDefKey(e.def);
      if (libModules.has(moduleKey)) out.add(declPath);
      return;
    }
    case TY_INTERSECTION:
    case TY_UNION:
      for (let i = 0; i < e.members.length; i++) libOwnersOfType(table, e.members[i]!, libModules, out, depth + 1);
      return;
    case TY_DELAYED:
      if (e.resolved !== NO_TYPE) libOwnersOfType(table, e.resolved, libModules, out, depth + 1);
      return;
    default:
      return;
  }
}

/** Bit of the primitive admission mask → owner of that primitive (primitive receivers dispatch by owner) */
export const ADMITTED_OWNERS: readonly (readonly [number, string])[] = [
  [ADMITS_STRING, "String"], [ADMITS_NUMBER, "Number"], [ADMITS_BOOLEAN, "Boolean"], [ADMITS_BIGINT, "BigInt"],
];

/**
 * Primitives admitted (`primitiveAdmits`) by non-lib object types (structural objects, program interfaces). Lib interfaces go by nominal owner (libOwnersOfType), so 0 here.
 * A member access on a primitive receiver through such a type dispatches by owner (ownerParts in t5-stdbind.ts); the std dependency scan (libMembersUsedBy) counts these owners too.
 */
export function admitsOfObjectType(table: TypeTable, typeId: LocalTypeId, libModules: ReadonlySet<ModuleKey>): number | undefined {
  const e = (typeId as number) > 0 ? table.getType(typeId) : undefined;
  if (e === undefined || (e.tag !== TY_OBJECT && e.tag !== TY_IFACE)) return undefined;
  if (e.tag === TY_IFACE && libModules.has(splitDefKey(e.def).moduleKey)) return undefined;
  return primitiveAdmits(e);
}

/**
 * For a lib interface that extends Array (TY_ARRAY with iface: `TemplateStringsArray`, `RegExpExecArray`, ...; arrayView in checker/tir/types.ts),
 * the spec path key `<interface>.prototype.<key>` of an instance member the interface declares (`s.raw`, `m.index`); undefined when the
 * receiver is not such an array. Other members (`join`, `map`, `length`, ...) bind to owner Array (libOwnersOfType). Callers fall back to Array when StdIndex has no such key.
 */
export function libArrayIfaceMemberKey(
  table: TypeTable, typeId: LocalTypeId, libModules: ReadonlySet<ModuleKey>, key: string,
): string | undefined {
  if ((typeId as number) <= 0) return undefined;
  const e = table.getType(typeId);
  if (e === undefined || e.tag !== TY_ARRAY || e.iface === undefined) return undefined;
  const { moduleKey, declPath } = splitDefKey(e.iface);
  return libModules.has(moduleKey) ? `${declPath}.prototype.${key}` : undefined;
}

/** For a direct reference to a lib module global (TK_IDENT via BIND_IMPORT, or an imported HK_GLOBAL_GET), the declaration path of that global */
export function libGlobalOfExpr(seg: ReadableSeg, id: NodeId, libModules: ReadonlySet<ModuleKey>): string | undefined {
  const imp = importedGlobal(seg, id);
  return imp !== undefined && libModules.has(imp.moduleKey) ? imp.declPath : undefined;
}

function importedGlobal(seg: ReadableSeg, id: NodeId): ReturnType<ReadableSeg["getImport"]> | undefined {
  const k = seg.kindOf(id);
  let ref = 0;
  if (k === TK_IDENT) {
    const b = seg.slotA(id);
    if (b <= 0 || b > seg.bindCount) return undefined;
    const rec = seg.getBind(asBindingId(b));
    if ((rec.kindAndFlags & 0xff) !== BIND_IMPORT) return undefined;
    ref = rec.ownerOrDef;
  } else if (k === HK_GLOBAL_GET) {
    ref = seg.slotA(id);
  } else {
    return undefined;
  }
  const dRef = asDefRef(ref);
  if (ref === 0 || !isImportDefRef(dRef)) return undefined;
  return seg.getImport(defRefIndex(dRef));
}

/**
 * const binding → the lib path it aliases (`const N = Number`, `const F = Intl.NumberFormat`, `const M2 = M`), from the segment's own
 * declarations (TIR `TK_VAR_STMT var=const (TK_IDENT b) init`, HIR `HK_LET var=const b init`; libPathOfExpr of the initializer).
 * const only: the binding is never reassigned, so reading it gives the same object as the initializer.
 */
export function libAliasesOf(seg: ReadableSeg, libModules: ReadonlySet<ModuleKey>): Map<number, string> {
  if (libModules.size === 0) return new Map<number, string>(); // detour-ok: fast empty alias map when no lib modules exist
  const inits = new Map<number, NodeId>();
  for (let n = 1; n < seg.nodeCount; n++) {
    const id = n as NodeId;
    const k = seg.kindOf(id);
    if ((k !== TK_VAR_STMT && k !== HK_LET) || (seg.flagsOf(id) & 0x7) !== VAR_CONST) continue;
    if (k === TK_VAR_STMT) {
      const target = seg.slotA(id) as NodeId;
      const init = seg.slotB(id) as NodeId;
      if (init !== 0 && target !== 0 && seg.kindOf(target) === TK_IDENT) inits.set(seg.slotA(target), init);
    } else if (seg.slotA(id) !== 0) {
      inits.set(seg.slotB(id), seg.slotA(id) as NodeId);
    }
  }
  const out = new Map<number, string>();
  // Aliases of aliases (`const A = N`): iterate to a fixed point.
  for (let changed = true; changed;) {
    changed = false;
    for (const [b, init] of inits) {
      if (out.has(b)) continue;
      const p = libPathOfExpr(seg, init, libModules, out);
      if (p !== undefined) {
        out.set(b, p);
        changed = true;
      }
    }
  }
  return out;
}

/**
 * Lib spec path of an expression: a lib global X (libGlobalOfExpr), a static member chain `X.a.b` rooted at it (HK_PROP;
 * `Intl.NumberFormat`), or a read of a const binding that aliases a lib path (`aliases`, libAliasesOf). Otherwise undefined.
 */
export function libPathOfExpr(
  seg: ReadableSeg, id: NodeId, libModules: ReadonlySet<ModuleKey>, aliases?: ReadonlyMap<number, string>,
): string | undefined {
  const k = seg.kindOf(id);
  if (k === HK_PROP) {
    const prop = id as Parameters<typeof readPropObject>[1];
    const base = libPathOfExpr(seg, readPropObject(seg, prop) as NodeId, libModules, aliases);
    const name = libMemberName(seg.strings.get(asStrId(readPropNameId(seg, prop))));
    return base === undefined || name === undefined ? undefined : `${base}.${name}`;
  }
  if (k === TK_IDENT && aliases !== undefined) {
    const alias = aliases.get(seg.slotA(id));
    if (alias !== undefined) return alias;
  }
  return libGlobalOfExpr(seg, id, libModules);
}

/**
 * If the root of a lib path expression (libPathOfExpr) reads a const binding that aliases a lib path, returns that read (TK_IDENT).
 * Rebinding discards the whole expression but this read must still be evaluated: it may be in the temporal dead zone.
 * The root is found by stripping the static member chain (`I` in `I.NumberFormat`).
 */
export function libAliasRootOf(seg: ReadableSeg, id: NodeId, aliases: ReadonlyMap<number, string>): NodeId | undefined {
  let cur = id;
  for (let depth = 0; seg.kindOf(cur) === HK_PROP && depth < 64; depth++) cur = readPropObject(seg, cur as Parameters<typeof readPropObject>[1]) as NodeId;
  return seg.kindOf(cur) === TK_IDENT && aliases.has(seg.slotA(cur)) ? cur : undefined;
}

/** lib class built by the `using` desugaring (SuppressedError in t4-loops, implemented by std `__lib_SuppressedError`) */
export const SUPPRESSED_ERROR_LIB_KEY = "SuppressedError";
/** std implementation of an object rest pattern (`const { a, ...rest } = o`, o not a closed object type); t4-patterns calls it via emitObjectRest in worker-entry */
export const OBJECT_REST_LANG = "objectRest";

/** for-of when the static type does not fix the iterator (desugarForOfProtocol in t4-loops): GetIterator, IteratorStep (value in `it.value`), IteratorClose */
export const ITER_OPEN_LANG = "iterOpen";
export const ITER_STEP_LANG = "iterStep";
export const ITER_CLOSE_LANG = "iterClose";
/** IteratorClose after a throw from the loop body / pattern: errors from return() are dropped, the original exception wins */
export const ITER_CLOSE_QUIET_LANG = "iterCloseQuiet";

/** Key array of `for..in` (desugarForIn in t4-loops) */
export const FOR_IN_KEYS_LANG = "forInKeys";
export const FOR_IN_HAS_LANG = "forInHas";
/** Template object of a tagged template (t4-template.ts): `templateObject(cooked, raw)` */
export const TEMPLATE_OBJECT_LANG = "templateObject";

/**
 * Canonical aliases lib class → std implementation class (passed by the session as `libClassImpls` to `assembleDecls` during stdClosure):
 * if a `TY_CLASS` in a segment's type table is declaration X of a lib module whose public library binding is implemented by a std class,
 * then `<lib module>#X` → that class. Values of `Error`, `Map`, `Promise` in user code are instances of the implementation class, so the type pool (canonicalizes by the declaration table aliases), class table and backend see only that class.
 */
export function libClassAliasesOfSeg(
  seg: ReadableSeg,
  libModules: ReadonlySet<ModuleKey>,
  index: StdIndex,
): readonly (readonly [DefKey, DefKey])[] {
  const out: Array<readonly [DefKey, DefKey]> = [];
  const seen = new Set<DefKey>(); // detour-ok: per-segment deduplication of lib class aliases
  const table = seg.types;
  for (let t = 1; t <= table.size; t++) {
    const e = table.getType(asLocalTypeId(t));
    if (e === undefined || e.tag !== TY_CLASS || seen.has(e.def)) continue;
    const { moduleKey, declPath } = splitDefKey(e.def);
    if (!libModules.has(moduleKey)) continue;
    const impl = index.lib.get(declPath);
    if (impl !== undefined && impl.kind === "class") {
      seen.add(e.def);
      out.push([e.def, impl.def]);
    }
  }
  return out;
}
