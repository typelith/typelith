// @typelith/compiler/fe t5-bind structured built-in primitive ids, the std language item names the front end calls directly, the DefKey binding registry of the standard library and lookup of member primitives.
// Type model queries are in t5-typemodel.ts, class member resolution in t5-members.ts, segment helpers in t5-segutil.ts.
// Never guess built-in symbols by name prefix or regex: look them up exactly by the cross-module stable declaration key DefKey in ReadonlyMap<DefKey, IntrinsicBindSpec>.
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_DEF, NO_TYPE, asBindingId, asDefRef, makeDefKey, makeModuleKey, splitDefKey, type BindingId, type DefKey, type DefRef,
  type ExprId, type LocalTypeId, type ModuleKey,
} from "../../../hir/ids.ts";
import { inferExprType, readPropNameId, readPropObject } from "../../../hir/tree/ops.ts";
import { HK_GLOBAL_GET, HK_PROP, TK_IDENT } from "../../../hir/schema.ts";
import { libPathOfExpr } from "../../assemble/stdlib.ts";
import {
  BIND_FUNC, BIND_IMPORT, DECL_FUNC, DECL_METHOD, IMP_FUNC, IMP_NAMESPACE, defRefIndex, isImportDefRef,
  isLocalDefRef, type ReadableSeg, type WorkSeg,
} from "../../../hir/tree/segment.ts";
import { type GlobalDeclEntry, type GlobalDeclTable } from "../../assemble/decls.ts";
import {
  TY_CLASS, TY_NULL, TY_TPARAM, TY_UNDEFINED, TY_UNION, TY_VOID, type TypeTable,
} from "../../../hir/types/types.ts";
import type { ProgramIndex } from "../../assemble/program.ts";
import { namespaceExportInProgram } from "./t5-members.ts";
import { registryIntrinsicId, registryIntrinsicKeys } from "../../shared/registry.ts";
import { unwrapLocalType } from "../../shared/typemodel.ts";

import { intrinsicId, IN_IS_ARRAY, IN_ARR_LEN, IN_STR_LEN, IN_IS_STRING, IN_IS_NUMBER, IN_SAME_CLASS, IN_IS_BOOLEAN, IN_IS_FUNCTION, IN_IS_BIGINT } from "../../../hir/intrinsics/registry-defs.ts";

export const INTR_ARRAY_IS_ARRAY = registryIntrinsicId(IN_IS_ARRAY);
export const INTR_ARRAY_FILL = registryIntrinsicId(intrinsicId("arr.fill"));
export const INTR_ARRAY_LEN = registryIntrinsicId(IN_ARR_LEN);
export const INTR_STRING_LEN = registryIntrinsicId(IN_STR_LEN);
export const INTR_IS_STRING = registryIntrinsicId(IN_IS_STRING);
export const INTR_IS_NUMBER = registryIntrinsicId(IN_IS_NUMBER);
export const INTR_SAME_CLASS = registryIntrinsicId(IN_SAME_CLASS);
export const INTR_IS_BOOLEAN = registryIntrinsicId(IN_IS_BOOLEAN);
export const INTR_IS_FUNCTION = registryIntrinsicId(IN_IS_FUNCTION);
export const INTR_IS_BIGINT = registryIntrinsicId(IN_IS_BIGINT);

// ---- 1b. std language items the front end calls directly (`__rt_*` exports, StdIndex.lang; worker-entry passes T5BindOptions.langItem to t5) ----
// Argument order and rest packing follow the item's own signature, done once in the front end.
// The std modules that hold them are compiled in even when the program does not use them.

export const LANG_ARRAY_SLICE = "arraySlice"; // Array$slice(a, start?, end?)
export const LANG_ARRAY_CONCAT = "arrayConcat"; // Array$concat(a, ...items)
export const LANG_BOUND_FUNCTION = "boundFunction"; // (bound, target, count, spread?): `.bind` sets the bound function's own length
export const LANG_ITER_TO_ARRAY = "iterToArray"; // [...x]
export const LANG_REGEX_FROM_PATTERN = "regexFromPattern";
export const LANG_IMPORT_RESOLVED = "importResolved"; // namespace object of import(…) → Promise
export const LANG_MODULE_NAMESPACE = "moduleNamespace"; // (module key, builder closure, builder closure with accessors): one namespace object per module in the whole program
export const LANG_TYPED_ARRAY_GET = "typedArrayGet";
export const LANG_TYPED_ARRAY_SET = "typedArraySet";
export const LANG_GET_PROPERTY = "getProperty"; // `o[k]`, k dynamic, o with a string index signature
export const LANG_SET_PROPERTY = "setProperty"; // `o[k] = v`, same
export const LANG_SHADOWED = "shadowed"; // an own or inherited data property in the object's extension shadows a prototype member of that name (t5-calls selectedMethodCall)
export const LANG_SHADOW_READ = "shadowRead"; // `o.k` whose own data property may shadow a prototype member or an inherited static (t5-containers readMember)
export const LANG_GET_ELEMENT = "getElement"; // `o[i]`, i a number, o not statically an array / tuple / string (t5-containers lowerDynamicElem)
export const LANG_SET_ELEMENT = "setElement"; // `o[i] = v`, same
export const LANG_IS_TYPED_ARRAY = "isTypedArray";
export const LANG_DELETE_PROPERTY = "deleteProperty"; // `delete o[k]` / `delete o.k` on any object
export const LANG_REFLECT_HAS_MEMBER = "reflectHasMember"; // literal-key Reflect.set member check
export const LANG_REFLECT_REQUIRE_OBJECT = "reflectRequireObject";
export const LANG_SPREAD_SET = "spreadSet";
export const LANG_COPY_DATA_PROPERTIES = "copyDataProperties"; // generic copy of `{ ...src }` (sources that are not closed object types)
export const LANG_IN = "in"; // computed-key `k in o`: (ToPropertyKey(k), o)
export const LANG_THROW_TYPE_ERROR = "throwTypeError"; // failed brand check of a static `#x`
export const LANG_THROW_REFERENCE_ERROR = "throwReferenceError"; // repeated super(...) (t6-classes)
export const LANG_TDZ_HOLE = "tdzHole"; // initial value of a capture box in TDZ (t6-closures)
export const LANG_TDZ_GET = "tdzGet"; // (v, name): throws ReferenceError if v is the TDZ hole, else returns v

// ---- 2. Structured library binding spec (IntrinsicBindSpec) ----

export type TypedArrayElemKind =
  | "u8" | "i8" | "u8c" | "i16" | "u16" | "i32" | "u32" | "f32" | "f64";

export type IntrinsicBindSpec =
  | {
      readonly action: "intrinsic";
      /** IntrinsicId or registry primitive number (registry.ts) */
      readonly intrinsicId: number;
    }
  | { readonly action: "object-assign" }
  | { readonly action: "reflect-apply" }
  | { readonly action: "regex-ctor" }
  | { readonly action: "typed-array-class"; readonly elemKind: TypedArrayElemKind };

// Public library functions bind to std exports. These forms also need information from the
// call site: literal target shape, the callable signature, or the regex source.
function callSiteForm(path: string): IntrinsicBindSpec | undefined {
  switch (path) {
    case "Object.assign": return { action: "object-assign" };
    case "Reflect.apply": return { action: "reflect-apply" };
    case "RegExp": return { action: "regex-ctor" };
    default: return undefined;
  }
}

const TYPED_ARRAYS: ReadonlyArray<readonly [string, TypedArrayElemKind]> = [
  ["Uint8Array", "u8"], ["Int8Array", "i8"], ["Uint8ClampedArray", "u8c"],
  ["Int16Array", "i16"], ["Uint16Array", "u16"], ["Int32Array", "i32"], ["Uint32Array", "u32"],
  ["Float32Array", "f32"], ["Float64Array", "f64"],
];

function buildStdlibIntrinsicTable(): ReadonlyMap<DefKey, IntrinsicBindSpec> {
  const t = new Map<DefKey, IntrinsicBindSpec>();
  // std typed array implementation classes (lib classes are canonicalized to them through libClassImpls; a hit anywhere in the type's ancestor chain counts, isByteViewLocalType)
  for (const [clsName, elemKind] of TYPED_ARRAYS) {
    t.set(makeDefKey(makeModuleKey("std", "src/binary/buffer.ts"), clsName), { action: "typed-array-class", elemKind });
  }
  for (const [key, index] of registryIntrinsicKeys()) {
    t.set(key, { action: "intrinsic", intrinsicId: registryIntrinsicId(index) });
  }
  return t;
}

/** Immutable registry declaration key -> IntrinsicBindSpec (std internal primitives, std typed array implementation classes) */
export const STDLIB_INTRINSIC_TABLE: ReadonlyMap<DefKey, IntrinsicBindSpec> = buildStdlibIntrinsicTable();

/** Lookup environment: module keys of lib files (needed for canonical lib paths) */
export interface IntrinsicLookup {
  readonly libModules: ReadonlySet<ModuleKey>;
  readonly aliases?: ReadonlyMap<number, string> | undefined;
}

/**
 * Built-in binding spec of a declaration key (follows re-export alias chains through GlobalDeclTable): STDLIB_INTRINSIC_TABLE; declarations in lib files (lib globals,
 * lib classes) identify syntax needing call site information by their canonical lib path (declaration path). Never matched by name prefix, suffix or regex, so user functions / classes of the same name are not misjudged.
 */
export function lookupIntrinsicBind(
  defKey: DefKey,
  decls?: GlobalDeclTable | undefined,
  lookup?: IntrinsicLookup | undefined,
): IntrinsicBindSpec | undefined {
  const canon = decls !== undefined ? decls.canonicalDefKey(defKey) : defKey;
  for (const key of canon !== defKey ? [canon, defKey] : [canon]) {
    const hit = STDLIB_INTRINSIC_TABLE.get(key);
    if (hit !== undefined) return hit;
    const { moduleKey, declPath } = splitDefKey(key);
    if (lookup?.libModules.has(moduleKey) === true) {
      const libHit = callSiteForm(declPath);
      if (libHit !== undefined) return libHit;
    }
  }
  return undefined;
}

/** Keep the concrete element kind at t5; mixed unions use the non-virtual dispatcher. */
export function typedArrayAccessLang(
  types: TypeTable, program: ProgramIndex, lookup: IntrinsicLookup | undefined,
  typeId: LocalTypeId, write: boolean,
): string {
  const entry = types.getType(unwrapLocalType(types, typeId));
  if (entry?.tag === TY_CLASS) {
    const canon = program.decls.canonicalDefKey(entry.def);
    for (const key of [canon, ...(program.classes.getClass(canon)?.ancestorChain ?? [])]) {
      const spec = lookupIntrinsicBind(key, program.decls, lookup);
      if (spec?.action === "typed-array-class") return `ta${write ? "Set" : "Get"}${spec.elemKind.toUpperCase()}`;
    }
  }
  return write ? LANG_TYPED_ARRAY_SET : LANG_TYPED_ARRAY_GET;
}

export function isByteViewLocalType(
  typeTable: TypeTable,
  program: ProgramIndex,
  overrideTable: IntrinsicLookup | undefined,
  typeId: LocalTypeId,
  depth = 0,
): boolean {
  if (typeId === NO_TYPE || depth > 16) return false;
  const entry = typeTable.getType(unwrapLocalType(typeTable, typeId));
  if (entry === undefined) return false;

  if (entry.tag === TY_CLASS) {
    const canon = program.decls.canonicalDefKey(entry.def);
    if (lookupIntrinsicBind(canon, program.decls, overrideTable)?.action === "typed-array-class") return true;
    const clsInfo = program.classes.getClass(canon);
    if (clsInfo !== undefined) {
      for (let i = 0; i < clsInfo.ancestorChain.length; i++) {
        if (lookupIntrinsicBind(clsInfo.ancestorChain[i]!, program.decls, overrideTable)?.action === "typed-array-class") {
          return true;
        }
      }
    }
    return false;
  }

  if (entry.tag === TY_TPARAM && entry.constraint !== NO_TYPE) {
    return isByteViewLocalType(typeTable, program, overrideTable, entry.constraint, depth + 1);
  }

  if (entry.tag === TY_UNION && entry.members.length > 0) {
    let hasNonNull = false;
    for (let i = 0; i < entry.members.length; i++) {
      const arm = entry.members[i]!;
      const ae = typeTable.getType(unwrapLocalType(typeTable, arm));
      if (ae !== undefined && (ae.tag === TY_NULL || ae.tag === TY_UNDEFINED || ae.tag === TY_VOID)) continue;
      hasNonNull = true;
      if (!isByteViewLocalType(typeTable, program, overrideTable, arm, depth + 1)) return false;
    }
    return hasNonNull;
  }

  return false;
}

// ---- 4. Lookup of member primitives (static receiver paths, namespace exports) and static direct call targets ----

export function resolveMemberIntrinsicInProgram(
  seg: ReadableSeg,
  program: ProgramIndex,
  intrinsicTable: IntrinsicLookup | undefined,
  recvRef: DefRef | undefined,
  propName: string,
  rawRecv?: ExprId | undefined,
  resolveStaticRecv?: ((e: ExprId) => DefRef | undefined) | undefined,
): IntrinsicBindSpec | undefined {
  if ((recvRef === undefined || recvRef === NO_DEF) && rawRecv !== undefined && resolveStaticRecv !== undefined) {
    // Nested static member path X.a.m (`buf.u16.get`, `wasm.i32.add`): the receiver is an HK_PROP chain rooted at static global X; the path is built from X's declaration key.
    const path: string[] = [propName];
    let base: ExprId = rawRecv;
    while (seg.kindOf(base) === HK_PROP) {
      path.unshift(seg.strings.get(readPropNameId(seg, seg.at(base, HK_PROP))));
      base = readPropObject(seg, seg.at(base, HK_PROP));
    }
    const baseRef = path.length > 1 ? resolveStaticRecv(base) : undefined;
    if (baseRef !== undefined && baseRef !== NO_DEF) {
      const { moduleKey, declPath } = splitDefKey(program.decls.canonicalDefKey(seg.resolveDefKey(baseRef)));
      const hit = lookupIntrinsicBind(makeDefKey(moduleKey, `${declPath}.${path.join(".")}`), program.decls, intrinsicTable);
      if (hit !== undefined) return hit;
    }
  }
  if (recvRef !== undefined && recvRef !== NO_DEF) {
    if (isImportDefRef(recvRef)) {
      const imp = seg.getImport(defRefIndex(recvRef));
      if (imp.kind === IMP_NAMESPACE) {
        const hit = lookupIntrinsicBind(program.decls.publicKey(makeDefKey(imp.moduleKey, propName)), program.decls, intrinsicTable);
        if (hit !== undefined) return hit;
      }
    }
    const { moduleKey, declPath } = splitDefKey(program.decls.canonicalDefKey(seg.resolveDefKey(recvRef)));
    const hitDirect = lookupIntrinsicBind(
      makeDefKey(moduleKey, declPath !== "" ? `${declPath}.${propName}` : propName),
      program.decls,
      intrinsicTable,
    );
    if (hitDirect !== undefined) return hitDirect;
  }

  if (intrinsicTable === undefined) return undefined;
  // Static members of lib (`Math.imul`, `Reflect.apply`, alias `const M = Math`): canonical lib path of the receiver.
  const recvPath = rawRecv !== undefined ? libPathOfExpr(seg, rawRecv, intrinsicTable.libModules, intrinsicTable.aliases) : undefined;
  if (recvPath !== undefined) {
    const hitPath = callSiteForm(`${recvPath}.${propName}`);
    if (hitPath !== undefined) return hitPath;
  }
  return undefined;
}

export function resolveDirectStaticFuncTargetInProgram(
  work: WorkSeg,
  program: ProgramIndex,
  intrinsicTable: IntrinsicLookup | undefined,
  localDeclRefByBind: ReadonlyMap<BindingId, DefRef>,
  resolveStaticRecvRef: (recv: ExprId) => DefRef | undefined,
  ensureLocalTypeForDecl: (decl: GlobalDeclEntry) => LocalTypeId,
  ensureDefRefForDecl: (decl: GlobalDeclEntry) => DefRef,
  rawFn: ExprId,
): { readonly targetRef: DefRef; readonly sigTy: LocalTypeId; readonly intrSpec: IntrinsicBindSpec | undefined } | undefined {
  const fk = work.kindOf(rawFn);
  if (fk === TK_IDENT || fk === HK_GLOBAL_GET) {
    let targetRef: DefRef | undefined;
    let isStaticFuncBind = false;
    if (fk === TK_IDENT) {
      const bIdx = work.slotA(rawFn);
      if (bIdx > 0 && bIdx <= work.bindCount) {
        const bindId = asBindingId(bIdx);
        const bk = work.getBind(bindId).kindAndFlags & 0xff;
        if (bk === BIND_FUNC) {
          targetRef = localDeclRefByBind.get(bindId);
          isStaticFuncBind = targetRef !== undefined && targetRef !== NO_DEF;
        } else if (bk === BIND_IMPORT) {
          targetRef = localDeclRefByBind.get(bindId);
        }
      }
    } else {
      const ref = asDefRef(work.slotA(rawFn));
      if (ref !== NO_DEF) targetRef = ref;
    }
    if (targetRef === undefined || targetRef === NO_DEF) return undefined;
    const defKey = work.resolveDefKey(targetRef);
    const intrSpec = lookupIntrinsicBind(defKey, program.decls, intrinsicTable);
    let sigTy = inferExprType(work, rawFn);
    if (!isStaticFuncBind) {
      const gDecl = program.decls.resolveAndGet(program.decls.canonicalDefKey(defKey));
      if (gDecl !== undefined) {
        if (sigTy === NO_TYPE) sigTy = ensureLocalTypeForDecl(gDecl);
        if (gDecl.kind === DECL_FUNC || gDecl.kind === DECL_METHOD) isStaticFuncBind = true;
      } else if (isImportDefRef(targetRef)) {
        const imp = work.getImport(defRefIndex(targetRef));
        if (imp.kind === IMP_FUNC) { isStaticFuncBind = true; if (sigTy === NO_TYPE) sigTy = imp.localTypeId; }
      } else if (isLocalDefRef(targetRef)) {
        const dRec = work.getDecl(defRefIndex(targetRef));
        if (dRec.kind === DECL_FUNC || dRec.kind === DECL_METHOD) { isStaticFuncBind = true; if (sigTy === NO_TYPE) sigTy = dRec.typeId; }
      }
    }
    return isStaticFuncBind || intrSpec !== undefined ? { targetRef, sigTy, intrSpec } : undefined;
  }
  if (fk === HK_PROP) {
    const propNode = work.at(rawFn, HK_PROP);
    const innerRecv = readPropObject(work, propNode);
    const innerName = work.strings.get(readPropNameId(work, propNode));
    const staticRecvRef = resolveStaticRecvRef(innerRecv);
    const memberIntr = resolveMemberIntrinsicInProgram(work, program, intrinsicTable, staticRecvRef, innerName, innerRecv, resolveStaticRecvRef);
    if (memberIntr !== undefined) {
      return { targetRef: NO_DEF, sigTy: inferExprType(work, rawFn), intrSpec: memberIntr };
    }
    if (staticRecvRef !== undefined && staticRecvRef !== NO_DEF) {
      const expDecl = namespaceExportInProgram(program, work, staticRecvRef, innerName);
      if (expDecl?.kind === DECL_FUNC) {
        const sigTy = inferExprType(work, rawFn) !== NO_TYPE ? inferExprType(work, rawFn) : ensureLocalTypeForDecl(expDecl);
        return { targetRef: ensureDefRefForDecl(expDecl), sigTy, intrSpec: undefined };
      }
      // Class methods are writable. .call/.apply must take the same
      // receiver-specific value snapshot as a detached property read.
    }
  }
  return undefined;
}
