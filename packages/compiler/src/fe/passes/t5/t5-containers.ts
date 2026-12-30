// @typelith/compiler/fe container constructs of t5-bind: regexes and tagged templates, dynamic import(), object literal methods and object spread, Object.assign,
// array literals / tuple upgrade and slice plans of spread arguments (T5Containers). The shared base and member access are in t5-base.ts (T5Base),
// call typing in t5-calls.ts (T5Binder extends T5Containers).
// No node:* dependency, no TS enum, no constructor parameter properties, no mutable module state.

import {
  NO_NODE, NO_TYPE, asDefRef, asExprId, asNodeId, asStrId, type ExprId, type LocalTypeId, type NodeId, type StmtId, type StrId,
  type DefRef, type GlobalDeclId, type ModuleKey,
  compareLex, makeDefKey,
} from "../../../hir/ids.ts";
import { emitHeadSlice, withNodeOrigin, inferExprType, readLitNum, readLitStr, readSliceAt, readSliceLen } from "../../../hir/tree/ops.ts";
import {
  BOP_EQ, FLAG_TDZ_CHECK, FLAG_TDZ_EARLY, FLAG_OBJECT_DICT, FLAG_PROP_SET_SUPER, FLAG_PROP_SET_STATIC_DATA, HK_LIT_NUM, HK_LIT_STR, HK_ARRAY_LIT, HK_TUPLE_LIT, TK_CLASS_DECL, TK_FN_EXPR, TK_FUNC_DECL, TK_OBJ_COMPUTED, TK_OBJ_METHOD, TK_OBJ_SPREAD, TK_SPREAD, VAR_CONST, HK_OBJ_ACCESSOR,
  HK_OBJ_PROP, TK_OBJ_SHORTHAND,
} from "../../../hir/schema.ts";
import { defRefIndex, isImportDefRef, DECL_CLASS, DECL_ENUM, DECL_FLAG_ANONYMOUS, DECL_FLAG_ENUMERABLE, DECL_FLAG_LITERAL, DECL_FUNC, DECL_GETTER, DECL_GLOBAL, DECL_METHOD, isLocalDefRef, DECL_IFACE } from "../../../hir/tree/segment.ts";
import {
  TypeTable, MEM_OPTIONAL, TUP_REST, TY_ARRAY, TY_CLASS, TY_IFACE, TY_INTERSECTION, TY_NUMBER, TY_OBJECT, TY_TPARAM, TY_TUPLE, TY_UNION, TY_UNKNOWN,
} from "../../../hir/types/types.ts";
import { DECL_SUPER } from "../../assemble/program.ts";
import {
  LANG_COPY_DATA_PROPERTIES, LANG_SPREAD_SET, LANG_IMPORT_RESOLVED, LANG_ITER_TO_ARRAY, LANG_MODULE_NAMESPACE, LANG_REGEX_FROM_PATTERN, LANG_SET_PROPERTY,
  LANG_GET_ELEMENT, LANG_SET_ELEMENT, LANG_GET_PROPERTY, typedArrayAccessLang, LANG_SHADOW_READ, LANG_THROW_TYPE_ERROR, LANG_IS_TYPED_ARRAY,
} from "./t5-libbind.ts";
import { TSS1037 } from "../../diag.ts";
import {
  finiteLiteralKeys, getFixedTupleElements, isStaticArrayishType, isStringLikeLocalType,
  extractNamespaceObjectTypeFromPromise,
} from "../../shared/typemodel.ts";
import { isEffectFreeToDrop } from "../../shared/eval-order.ts";
import { langConcat, langSlice } from "./t5-lang.ts";
import { resolveMember, type MemberResolution } from "./t5-members.ts";
import { synthDeclPath } from "../../shared/function-decl.ts";
import { T5Base, type SynthLocal } from "./t5-base.ts";

export function typedArrayIndexString(key: string): number | undefined {
  if (key === "-0") return NaN; // canonical key, but never a valid integer index
  const n = Number(key);
  return String(n) === key ? n : undefined;
}

export type SpreadPiece =
  | { readonly kind: "plain"; readonly expr: ExprId }
  | { readonly kind: "fixed-tuple"; readonly spreadNode: NodeId; readonly expr: ExprId; readonly elemTypes: readonly LocalTypeId[] }
  | { readonly kind: "dyn-spread"; readonly spreadNode: NodeId; readonly expr: ExprId };

export abstract class T5Containers extends T5Base {
  /** Namespace object builder functions already made in this module, by target module */
  private readonly namespaceBuilders = new Map<ModuleKey, { readonly ref: DefRef; readonly lazyRef: DefRef; readonly objTy: LocalTypeId; readonly fnTy: LocalTypeId }>();

  // ---- 3.1 TK_REGEX ----

  protected lowerRegex(id: NodeId): ExprId {
    const work = this.work;
    const out = this.constRegExp(id, work.strings.get(asStrId(work.slotA(id))), work.strings.get(asStrId(work.slotB(id))), work.typeOf(id));
    work.freeNode(id);
    return out;
  }

  // Keep the pattern and flags verbatim. No compiler-host artefacts enter HIR.
  protected constRegExp(at: NodeId, pattern: string, flags: string, resTy: LocalTypeId): ExprId {
    const strTy = this.typeTable.internString();
    try {
      const validate = this.opts?.validateRegExp;
      if (validate !== undefined) validate(pattern, flags);
      else new RegExp(pattern, flags);
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      this.diagnostics.push({ code: TSS1037, message: e.message, pos: this.work.posOf(at) });
    }
    return withNodeOrigin(this.work, at, (): ExprId =>
      this.lang(LANG_REGEX_FROM_PATTERN, resTy, [this.ed.litStr(strTy, pattern), this.ed.litStr(strTy, flags)]));
  }

  // ---- 3.3b TK_DYNAMIC_IMPORT ----
  /** Target module of `import("m")`: the namespace import record the checker resolved and wrote into slot b (dynamicImport in checker/tir/expressions.ts) */
  protected resolveDynamicImportTargetModule(dynId: NodeId): ModuleKey {
    const work = this.work;
    const ref = asDefRef(work.slotB(dynId));
    if (isImportDefRef(ref)) {
      const impIdx = defRefIndex(ref);
      if (impIdx >= 0 && impIdx < work.importCount) return work.getImport(impIdx).moduleKey;
    } else if (isLocalDefRef(ref)) {
      return work.moduleKey;
    }
    throw new Error(`[ICE] t5: TK_DYNAMIC_IMPORT #${dynId} in ${work.moduleKey} has no target module record (slot b = ${ref as number})`);
  }

  /**
   * Namespace object of module `targetMod` (the fulfilment value of `import()`, `import * as M` as a value): a read-only object of the exported values with keys in ES order (UTF-16 code unit order),
   * one per module in the whole program (`@lang moduleNamespace(module key, builder closure, builder closure with accessors)` builds it on the first call and returns it by key afterwards, so `M === M` and
   * `(await import("./m")) === M`). Export bindings cannot be rebound (`export let` is TSS1043), so a snapshot equals ESM live bindings; accessors are used when it has namespace exports,
   * so the object can be cached before mutually referring namespaces are resolved. Uninitialized exports use accessors too (`namespaceAccessors`). Enums write no runtime object (the checker folds `m.E.A` into a constant), so neither the namespace object nor its type (isNamespaceEnumMember in
   * checker/tir/types.ts) has them. `nsTy` is the namespace type the checker gave (built from the export list when NO_TYPE); member types come from it.
   */
  protected buildNamespaceObject(targetMod: ModuleKey, nsTy: LocalTypeId): ExprId {
    const built = this.namespaceBuilders.get(targetMod) ?? this.declareNamespaceBuilder(targetMod, nsTy);
    return this.lang(LANG_MODULE_NAMESPACE, built.objTy, [
      this.ed.litStr(this.typeTable.internString(), targetMod),
      this.ed.closure(built.fnTy, built.ref, []),
      this.ed.closure(built.fnTy, built.lazyRef, []),
    ]);
  }

  protected namespaceRead(ty: LocalTypeId, ref: DefRef, kind: number): ExprId {
    return this.ed.globalGet(ty, ref, kind === DECL_GLOBAL || kind === DECL_CLASS ? FLAG_TDZ_CHECK | FLAG_TDZ_EARLY : 0);
  }

  /** Zero-capture function (`$ns$<n>`) of this module that builds the namespace object of `targetMod`: reads global values by export (a function declaration is taken as a 0-capture closure, like the t6 top-level function value). */
  private declareNamespaceBuilder(targetMod: ModuleKey, nsTy: LocalTypeId): { readonly ref: DefRef; readonly lazyRef: DefRef; readonly objTy: LocalTypeId; readonly fnTy: LocalTypeId } {
    const work = this.work;
    const nsEntry = nsTy !== NO_TYPE ? this.typeTable.getType(nsTy) : undefined;
    const existingMemberTypes = new Map<string, LocalTypeId>();
    if (nsEntry?.tag === TY_OBJECT) {
      for (let i = 0; i < nsEntry.members.length; i++) {
        const m = nsEntry.members[i]!;
        if (m.sym === 0) existingMemberTypes.set(m.name, m.type);
      }
    }

    const builtMembers: Array<{ readonly name: string; readonly type: LocalTypeId; readonly read: () => ExprId }> = [];
    let mayBeEarly = false;
    for (const expName of this.program.decls.moduleExportNames(targetMod)) {
      const declId: GlobalDeclId | undefined = this.program.decls.resolveExport(targetMod, expName);
      const decl = declId !== undefined ? this.program.decls.getDecl(declId) : undefined;
      if (decl === undefined || decl.kind === DECL_IFACE || decl.kind === DECL_SUPER || decl.kind === DECL_ENUM) continue;
      const memberTy = existingMemberTypes.get(expName) ?? this.ensureLocalTypeForDecl(decl);
      const defRef = this.ensureDefRefForDecl(decl);
      const read = (): ExprId => decl.kind === DECL_FUNC ? this.ed.closure(memberTy, defRef, []) : this.namespaceRead(memberTy, defRef, decl.kind);
      if (decl.kind === DECL_GLOBAL || decl.kind === DECL_CLASS) mayBeEarly = true;
      builtMembers.push({ name: expName, type: memberTy, read });
    }
    const directCount = builtMembers.length;
    for (const [name, whole] of this.program.decls.exportedNamespaces(targetMod)) {
      const type = existingMemberTypes.get(name) ?? (nsEntry?.tag === TY_OBJECT ? undefined : this.typeTable.internUnknown());
      if (type === undefined) continue; // exported as a type only
      builtMembers.push({ name, type, read: () => this.buildNamespaceObject(whole, type) });
    }
    builtMembers.sort((a, b) => compareLex(a.name, b.name));
    const objTy = nsTy !== NO_TYPE ? nsTy : this.typeTable.internObject({ members: builtMembers.map(({ name, type }) => ({ name, type })) });
    // The private builder implements __rt_moduleNamespace's () => unknown.
    // Returning the namespace type would nest its generic exports inside
    // a function result, outside the rank-1 model. Keep objTy on the literal
    // and the checked namespace read at the call site.
    const resultTy = this.typeTable.internUnknown();
    const fnTy = this.typeTable.internFunc([{ params: [], returnType: resultTy }]);
    // The synthesized builder has no JS name: name "", DECL_FLAG_ANONYMOUS; the path is only a unique key.
    const builder = (): DefRef => {
      const ref = work.addDecl(synthDeclPath(work, "$ns$"), "", DECL_FUNC, fnTy, DECL_FLAG_ANONYMOUS, NO_NODE);
      work.setDeclParams(defRefIndex(ref), []);
      return ref;
    };
    const returns = (fn: DefRef, value: ExprId): void => work.setDeclBody(fn, this.ed.block([this.ed.returnStmt(value)]));
    const ref = builder();
    const hasNamespaces = builtMembers.length > directCount;
    const lazyRef = mayBeEarly && !hasNamespaces ? builder() : ref;
    const built = { ref, lazyRef, objTy, fnTy };
    this.namespaceBuilders.set(targetMod, built);
    if (hasNamespaces) returns(ref, this.namespaceAccessors(builtMembers, fnTy));
    else returns(ref, this.ed.objectLit(objTy, builtMembers.map(({ name, type, read }) => this.ed.objProp(work.internStr(name), read(), type))));
    if (lazyRef !== ref) returns(lazyRef, this.namespaceAccessors(builtMembers, fnTy));
    return built;
  }

  /**
   * The namespace object of a module that is still being evaluated (a cycle of imports): every export is a getter, so a use reads
   * the binding as it is then, and one that has no value yet throws. A literal class, as for `{ get x() {} }`.
   */
  private namespaceAccessors(members: ReadonlyArray<{ readonly name: string; readonly read: () => ExprId }>, fnTy: LocalTypeId): ExprId {
    const work = this.work, path = synthDeclPath(work, "$obj$ns");
    const classTy = this.typeTable.internClass(makeDefKey(work.moduleKey, path));
    const cls = work.addDecl(path, "$obj", DECL_CLASS, classTy, DECL_FLAG_LITERAL);
    // Reuse the builder's () => unknown for the same rank-1 reason. read() still has the export's type.
    const accessors = members.map(({ name, read }) => {
      const getter = work.addDecl(`${path}.get$${name}`, name, DECL_GETTER, fnTy, DECL_FLAG_ENUMERABLE, NO_NODE, defRefIndex(cls));
      const fn = this.tb.fnExpr(fnTy, getter, this.ed.block([this.ed.returnStmt(read())]));
      work.setDeclBody(getter, fn);
      return this.tb.objAccessor(work.internStr(name), fn, asExprId(NO_NODE));
    });
    this.synthClasses.push(emitHeadSlice(work, TK_CLASS_DECL, NO_TYPE, cls as number, [NO_NODE, ...accessors]));
    return this.ed.newDirect(classTy, cls, [], []);
  }

  protected lowerDynamicImport(id: NodeId): ExprId {
    const work = this.work;
    const promiseTy = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : this.typeTable.internUnknown();
    const rawSpec = asNodeId(work.slotA(id));
    const targetMod = this.resolveDynamicImportTargetModule(id);

    const out = withNodeOrigin(work, id, (): ExprId => {
      const nsTy = extractNamespaceObjectTypeFromPromise(this.typeTable, promiseTy);
      return this.lang(LANG_IMPORT_RESOLVED, promiseTy, [this.buildNamespaceObject(targetMod, nsTy)]);
    });

    if (rawSpec !== NO_NODE) work.freeNode(rawSpec);
    work.freeNode(id);
    return out;
  }

  // ---- 3.4 TK_OBJ_METHOD & TK_OBJ_SPREAD ----

  protected ensureObjMethodFnExpr(fnNode: NodeId): ExprId {
    const visited = this.visitNode(fnNode);
    if (this.work.kindOf(visited) === TK_FUNC_DECL) {
      this.work.setKindFlags(visited, TK_FN_EXPR, this.work.flagsOf(visited));
      if (this.work.typeOf(visited) === NO_TYPE) {
        const defRef = asDefRef(this.work.slotA(visited));
        if (isLocalDefRef(defRef)) {
          const dIdx = defRefIndex(defRef);
          if (dIdx >= 0 && dIdx < this.work.declCount) this.work.setType(visited, this.work.getDecl(dIdx).typeId);
        }
      }
    }
    return asExprId(visited);
  }

  protected lowerObjMethod(id: NodeId): NodeId {
    const work = this.work;
    const rawFn = asNodeId(work.slotA(id));
    const keyStr = asStrId(work.slotB(id));
    const ty = work.typeOf(id);
    const out = withNodeOrigin(work, id, (): NodeId => this.ed.objProp(keyStr, this.ensureObjMethodFnExpr(rawFn), ty));
    work.freeNode(id);
    return out;
  }

  // The runtime enumerates own keys and invokes target setters, including on class instances.
  protected emitCopySourceMembersIntoTarget(target: SynthLocal, source: ExprId, out: StmtId[], preceding = -1): void {
    out.push(this.ed.exprStmt(this.lang(LANG_COPY_DATA_PROPERTIES, this.typeTable.internVoid(), [this.readTemp(target), source, this.ed.litNum(this.typeTable.internNumber(), preceding)])));
  }

  protected lowerObjectLit(id: NodeId): ExprId {
    const work = this.work;
    const objTy = work.typeOf(id);
    const len = readSliceLen(work, id);
    const rawEntries: NodeId[] = [];
    // Spread and non-constant computed keys (TK_OBJ_COMPUTED) are written one by one, in source order, into a temporary object.
    // Initialize dictionaries with no static data keys. Reinsertions
    // then append to the runtime table without shadowing a TypeInfo member.
    const dictionary = (work.flagsOf(id) & FLAG_OBJECT_DICT) !== 0;
    let sequential = dictionary && len > 0;
    for (let i = 0; i < len; i++) {
      const entry = readSliceAt(work, id, i);
      rawEntries.push(entry);
      const ek = work.kindOf(entry);
      if (ek === TK_OBJ_SPREAD || ek === TK_OBJ_COMPUTED) sequential = true;
    }

    if (!sequential) {
      const nextEntries: NodeId[] = [];
      for (let i = 0; i < rawEntries.length; i++) nextEntries.push(this.visitNode(rawEntries[i]!));
      work.replaceSliceNodes(id, nextEntries);
      return asExprId(id);
    }

    const effectiveObjTy = objTy !== NO_TYPE ? objTy : this.typeTable.internObject({ members: [] });

    const out = withNodeOrigin(work, id, (): ExprId => {
      const targetTmp = this.work.allocTemp("t5_objLit", this.tempSeq++, effectiveObjTy);
      const stmts: StmtId[] = [];
      const initialAccessors: NodeId[] = [];
      for (let i = 0; i < rawEntries.length; i++) {
        const e = rawEntries[i]!;
        if (work.kindOf(e) === HK_OBJ_ACCESSOR) initialAccessors.push(this.visitNode(e));
      }
      // With no optional member in the result type the shape is fixed (slots m1 adds by type order exist from construction): keys that will certainly exist (plain entries, required members of
      // non-nullable sources) are placed first in order of first appearance (value undefined, written below in source order, later wins), so `{ c: 3, ...base }` gives c, b, a.
      // With optional members the shape records insertion order (added slots are absent), so writing in source order from an empty literal is the JS order and nothing is placed.
      const ty = this.typeTable.getType(effectiveObjTy);
      const literal = ty?.tag === TY_CLASS && ((this.program.classes.getClass(ty.def)?.flags ?? 0) & DECL_FLAG_LITERAL) !== 0;
      if (!literal && !dictionary && !this.hasOptionalMember(effectiveObjTy)) {
        const undefTy = this.typeTable.internUndefined();
        for (const key of this.definiteKeysInOrder(rawEntries)) {
          initialAccessors.push(this.ed.objProp(work.internStr(key), this.ed.litUndef(undefTy), undefTy));
        }
      }
      const initTargetExpr = literal
        ? this.ed.newDirect(effectiveObjTy, this.ensureDefRefForKey(ty.def), [], [])
        : this.ed.objectLit(effectiveObjTy, initialAccessors);
      stmts.push(this.ed.letStmt(targetTmp.bind, initTargetExpr, VAR_CONST));

      for (let i = 0; i < rawEntries.length; i++) {
        const entry = rawEntries[i]!;
        const ek = work.kindOf(entry);
        if (ek === TK_OBJ_SPREAD) {
          const innerSrc = this.visitExpr(asExprId(work.slotA(entry)));
          withNodeOrigin(work, entry, () => {
            this.emitCopySourceMembersIntoTarget(targetTmp, innerSrc, stmts, literal ? work.slotB(entry) : -1);
          });
          work.freeNode(entry);
          continue;
        }
        if (ek === TK_OBJ_COMPUTED) {
          // `[k]: v`: evaluate the key first (ToPropertyKey: strings as is, numbers to canonical string), then the value, written as `@lang setProperty` with a dynamic key (same path as `o[k] = v`).
          const keyExpr = this.ensureStringExpr(this.visitExpr(asExprId(work.slotA(entry))));
          const valExpr = this.visitExpr(asExprId(work.slotB(entry)));
          const valTy = inferExprType(work, valExpr);
          withNodeOrigin(work, entry, () => {
            const args = [this.readTemp(targetTmp), keyExpr, valExpr];
            if (literal) args.push(this.ed.litNum(this.typeTable.internNumber(), work.flagsOf(entry)));
            stmts.push(this.ed.exprStmt(this.lang(literal ? LANG_SPREAD_SET : LANG_SET_PROPERTY, literal ? this.typeTable.internVoid() : valTy, args)));
          });
          work.freeNode(entry);
          continue;
        }
        if (ek === HK_OBJ_PROP || ek === TK_OBJ_METHOD || ek === TK_OBJ_SHORTHAND) {
          const valExpr = ek === TK_OBJ_METHOD ? this.ensureObjMethodFnExpr(asNodeId(work.slotA(entry))) : this.visitExpr(asExprId(work.slotA(entry)));
          const keyStr = asStrId(work.slotB(entry));
          const valTy = inferExprType(work, valExpr);
          withNodeOrigin(work, entry, () => {
            stmts.push(this.ed.exprStmt(this.ed.propSet(valTy, this.readTemp(targetTmp), keyStr, valExpr)));
          });
          work.freeNode(entry);
        }
      }

      return this.ed.blockExpr(effectiveObjTy, stmts, this.readTemp(targetTmp));
    });

    work.freeNode(id);
    return out;
  }

  /**
   * Explicit keys of an object literal with spread that are certainly written before the first spread or computed key, in order of first appearance.
   * Any spread source may at run time have own key order or extra keys unlike its static type (structural subtyping), so the first spread and keys after it must not take a fixed slot.
   */
  protected hasOptionalMember(objTy: LocalTypeId): boolean {
    const e = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, objTy));
    return e?.tag === TY_OBJECT && e.members.some((m) => m.sym === 0 && (m.flags & MEM_OPTIONAL) !== 0);
  }

  protected definiteKeysInOrder(rawEntries: readonly NodeId[]): string[] {
    const work = this.work;
    const keys: string[] = [];
    const seen = new Set<string>(); // detour-ok: O(K) object literal key dedup replacing O(K^2) keys.includes
    for (const entry of rawEntries) {
      const ek = work.kindOf(entry);
      if (ek === TK_OBJ_COMPUTED || ek === TK_OBJ_SPREAD) break;
      if (ek === HK_OBJ_PROP || ek === TK_OBJ_METHOD || ek === TK_OBJ_SHORTHAND) {
        const k = work.strings.get(asStrId(work.slotB(entry)));
        if (!seen.has(k)) {
          seen.add(k);
          keys.push(k);
        }
      }
    }
    return keys;
  }

  protected lowerOrphanObjSpread(id: NodeId): NodeId {
    const inner = this.visitExpr(asExprId(this.work.slotA(id)));
    this.work.freeNode(id);
    return inner;
  }

  // ---- 3.5 HK_ARRAY_LIT + HK_TUPLE_LIT upgrade & spreadArgsPlan ----

  protected shouldPromoteToTupleLit(typeId: LocalTypeId): boolean {
    if (typeId === NO_TYPE) return false;
    const entry = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, typeId));
    if (entry === undefined || entry.tag !== TY_TUPLE) return false;
    for (let i = 0; i < entry.elements.length; i++) {
      const el = entry.elements[i]!;
      if (el.kind === TUP_REST || el.variadic) return false;
    }
    return true;
  }

  /** An argument spreads something other than an array literal in place (`f(...xs)`: the argument count is only known at run time) */
  protected hasDynamicSpread(rawItems: readonly ExprId[]): boolean {
    const work = this.work;
    return rawItems.some((raw) => work.kindOf(raw) === TK_SPREAD && !this.isLiteralSpread(asExprId(work.slotA(raw))));
  }

  /** The operand of a spread is an array literal without a spread of its own: its length is the number of its elements. */
  private isLiteralSpread(expr: ExprId): boolean {
    const work = this.work;
    if (work.kindOf(expr) !== HK_ARRAY_LIT && work.kindOf(expr) !== HK_TUPLE_LIT) return false;
    for (let i = 0; i < readSliceLen(work, expr); i++) if (work.kindOf(asExprId(readSliceAt(work, expr, i))) === TK_SPREAD) return false;
    return true;
  }

  /**
   * A tuple's type does not tell its length: `push` and `pop` change it, and a `readonly` view can have a mutable alias. A spread is cut by the static length only when that cannot be observed:
   * for an array literal in place, and for the last argument of a callee known to take exactly `params` parameters, all of which the pieces before and the tuple fill
   * (undefined: an array literal, a rest parameter, or a callee whose own parameters are not known).
   */
  protected classifySpreadPieces(rawItems: readonly ExprId[], params: number | undefined): {
    readonly pieces: readonly SpreadPiece[];
    readonly hasDynSpread: boolean;
  } {
    const work = this.work;
    const pieces: SpreadPiece[] = [];
    let hasDynSpread = false;
    let count = 0; // of the values before the piece, while every length is known
    for (let i = 0; i < rawItems.length; i++) {
      const raw = rawItems[i]!;
      if (work.kindOf(raw) === TK_SPREAD) {
        const literal = this.isLiteralSpread(asExprId(work.slotA(raw)));
        const inner = this.visitExpr(asExprId(work.slotA(raw)));
        const innerTy = inferExprType(work, inner);
        const elements = getFixedTupleElements(this.typeTable, innerTy);
        const fixedTuple = elements !== undefined
          && (literal || (params !== undefined && !hasDynSpread && i === rawItems.length - 1 && count + elements.length >= params)) ? elements : undefined;
        if (fixedTuple !== undefined) {
          count += fixedTuple.length;
          pieces.push({ kind: "fixed-tuple", spreadNode: raw, expr: inner, elemTypes: fixedTuple });
        } else {
          hasDynSpread = true;
          pieces.push({ kind: "dyn-spread", spreadNode: raw, expr: inner });
        }
      } else {
        count++;
        pieces.push({ kind: "plain", expr: this.visitExpr(raw) });
      }
    }
    return { pieces, hasDynSpread };
  }

  protected flattenStaticSpreadPieces(pieces: readonly SpreadPiece[]) {
    const setupStmts: StmtId[] = [], flatExprs: ExprId[] = [];
    const numTy = this.typeTable.internNumber();
    let held = 0;
    for (const p of pieces) {
      if (p.kind === "plain") { flatExprs.push(p.expr); continue; }
      if (p.kind !== "fixed-tuple") throw new Error("dynamic spread in fixed argument list");
      withNodeOrigin(this.work, p.spreadNode, () => {
        const n = p.elemTypes.length;
        if (!n && isEffectFreeToDrop(this.work, p.expr)) return;
        // A new setup must not overtake any earlier element, including
        // reads from an immutable binding to a mutable tuple.
        if (n !== 1) {
          for (; held < flatExprs.length; held++) flatExprs[held] = this.holdValue(flatExprs[held]!, setupStmts, "spEl");
        }
        if (!n) { setupStmts.push(this.ed.exprStmt(p.expr)); return; }
        const temp = n > 1 ? this.snapshot(p.expr, setupStmts) : undefined;
        p.elemTypes.forEach((type, i) => flatExprs.push(this.ed.elem(type,
          temp ? this.readTemp(temp) : p.expr, this.ed.litNum(numTy, i))));
      });
      this.work.freeNode(p.spreadNode);
    }
    return { setupStmts, flatExprs };
  }

  protected materializeSpread(pieces: readonly SpreadPiece[], arrTy: LocalTypeId): ExprId {
    const segments: ExprId[] = [];
    let start = 0;
    const flush = (end: number) => {
      if (start === end) return;
      const { setupStmts, flatExprs } = this.flattenStaticSpreadPieces(pieces.slice(start, end));
      const array = this.ed.arrayLit(arrTy, flatExprs);
      segments.push(setupStmts.length ? this.ed.blockExpr(arrTy, setupStmts, array) : array);
    };
    pieces.forEach((p, i) => {
      if (p.kind !== "dyn-spread") return;
      flush(i);
      start = i + 1;
      segments.push(withNodeOrigin(this.work, p.spreadNode, () =>
        isStaticArrayishType(this.typeTable, inferExprType(this.work, p.expr))
          ? langSlice(this.lang, this.ed, this.typeTable, arrTy, p.expr, 0)
          : this.lang(LANG_ITER_TO_ARRAY, arrTy, [p.expr])));
      this.work.freeNode(p.spreadNode);
    });
    flush(pieces.length);
    return segments.length === 1 ? segments[0]! : langConcat(this.lang, this.ed, this.typeTable, arrTy, segments);
  }

  protected lowerArrayLit(id: NodeId): ExprId {
    const work = this.work;
    const arrTy = work.typeOf(id);
    const len = readSliceLen(work, id);
    const rawElems: ExprId[] = [];
    let hasAnySpread = false;
    for (let i = 0; i < len; i++) {
      const el = asExprId(readSliceAt(work, id, i));
      rawElems.push(el);
      if (work.kindOf(el) === TK_SPREAD) hasAnySpread = true;
    }

    const promoteToTuple = this.shouldPromoteToTupleLit(arrTy);
    if (!hasAnySpread) {
      const nextElems: ExprId[] = [];
      for (let i = 0; i < rawElems.length; i++) nextElems.push(this.visitExpr(rawElems[i]!));
      work.replaceSliceNodes(id, nextElems);
      if (promoteToTuple) {
        work.setKindFlags(id, HK_TUPLE_LIT, 0);
      }
      return asExprId(id);
    }

    const { pieces, hasDynSpread } = this.classifySpreadPieces(rawElems, undefined);
    if (!hasDynSpread) {
      const out = withNodeOrigin(work, id, (): ExprId => {
        const { setupStmts, flatExprs } = this.flattenStaticSpreadPieces(pieces);
        if (setupStmts.length === 0) {
          work.replaceSliceNodes(id, flatExprs);
          if (promoteToTuple) {
            work.setKindFlags(id, HK_TUPLE_LIT, 0);
          }
          return asExprId(id);
        }
        const litExpr = promoteToTuple
          ? this.ed.tupleLit(arrTy, flatExprs)
          : this.ed.arrayLit(arrTy, flatExprs);
        return this.ed.blockExpr(arrTy, setupStmts, litExpr);
      });
      if (out !== asExprId(id)) work.freeNode(id);
      return out;
    }

    const out = withNodeOrigin(work, id, (): ExprId => {
      const effectiveArrTy = arrTy !== NO_TYPE ? arrTy : this.typeTable.internArray(this.typeTable.internUnknown(), false);
      return this.materializeSpread(pieces, effectiveArrTy);
    });
    work.freeNode(id);
    return out;
  }

  protected lowerOrphanSpread(id: NodeId): ExprId {
    const work = this.work;
    const inner = this.visitExpr(asExprId(work.slotA(id)));
    const innerTy = inferExprType(work, inner);
    const out = withNodeOrigin(work, id, (): ExprId => {
      const arrTy = work.typeOf(id) !== NO_TYPE ? work.typeOf(id) : this.typeTable.internArray(this.typeTable.internUnknown(), false);
      return isStaticArrayishType(this.typeTable, innerTy)
        ? langSlice(this.lang, this.ed, this.typeTable, arrTy, inner, 0)
        : this.lang(LANG_ITER_TO_ARRAY, arrTy, [inner]);
    });
    work.freeNode(id);
    return out;
  }


  // ---- 3.6a Object.assign ----
  protected lowerObjectAssignCall(callId: NodeId, rawArgs: readonly ExprId[], resTy: LocalTypeId): ExprId {
    const work = this.work;
    return withNodeOrigin(work, callId, (): ExprId => {
      if (rawArgs.length === 0) {
        return this.ed.objectLit(resTy !== NO_TYPE ? resTy : this.typeTable.internObject({ members: [] }), []);
      }
      if (rawArgs.length === 1) return this.visitExpr(rawArgs[0]!);

      const visitedTarget = this.visitExpr(rawArgs[0]!);
      const visitedSources: ExprId[] = [];
      for (let i = 1; i < rawArgs.length; i++) visitedSources.push(this.visitExpr(rawArgs[i]!));

      const targetTy = inferExprType(work, visitedTarget);
      const effectiveResTy = resTy !== NO_TYPE ? resTy : targetTy !== NO_TYPE ? targetTy : this.typeTable.internObject({ members: [] });
      // Object.assign evaluates all arguments before the first source key is read.
      const stmts: StmtId[] = [];
      const targetTmp = this.work.allocTemp("t5_assignTarget", this.tempSeq++, effectiveResTy);
      stmts.push(this.ed.letStmt(targetTmp.bind, visitedTarget, VAR_CONST));

      const srcTmps: SynthLocal[] = [];
      for (let i = 0; i < visitedSources.length; i++) {
        const sExpr = visitedSources[i]!;
        const sTy = inferExprType(work, sExpr);
        const sTmp = this.work.allocTemp("t5_assignSrc", this.tempSeq++, sTy !== NO_TYPE ? sTy : this.typeTable.internUnknown());
        stmts.push(this.ed.letStmt(sTmp.bind, sExpr, VAR_CONST));
        srcTmps.push(sTmp);
      }
      for (let i = 0; i < srcTmps.length; i++) {
        this.emitCopySourceMembersIntoTarget(targetTmp, this.readTemp(srcTmps[i]!), stmts);
      }
      return this.ed.blockExpr(effectiveResTy, stmts, this.readTemp(targetTmp, effectiveResTy));
    });
  }


  // ---- 3.x `o[k]` that is not the element access of a static array, tuple or string ----

  /**
   * `o[k]` (rhs undefined) or `o[k] = v`, o without a string index signature (`@lang getProperty`, t5-calls):
   *   - k a finite union of string / number literals (`keyof`, `"a" | "b"`, enum members): one branch per key to the
   *     named access (`k === "a" ? o.a : …`), each key compared once; a key outside the union (only through a lying cast)
   *     throws TypeError instead of reading some other property. On an array, a tuple or a string only when a key is a string:
   *     number keys are element accesses;
   *   - k a number literal: the property of that name (M4's ConstIndex, property tables), or an element of a typed array (indexNameAccess);
   *   - k a number (`ArrayLike<T>`, numeric index signatures, `string | string[]`): `@lang getElement / setElement`, which
   *     take an array's or a string's element access at run time and the own property ToString(k) otherwise.
   * Undefined for the element accesses of arrays, tuples and strings (m4-lower-open-poly) and for other keys (M4 reports them).
   */
  protected lowerDynamicElem(site: NodeId, rawObj: ExprId, rawIdx: ExprId, resTy: LocalTypeId, rhs?: ExprId): ExprId | undefined {
    const work = this.work, table = this.typeTable;
    const objTy = inferExprType(work, rawObj);
    const byteView = this.isByteViewType(objTy);
    const literalKind = work.kindOf(rawIdx);
    if (!byteView && literalKind === HK_LIT_NUM) {
      return this.indexNameAccess(site, rawObj, String(readLitNum(work, work.at(rawIdx, HK_LIT_NUM))), resTy, rhs);
    }
    const objTag = table.getType(TypeTable.unwrapLocalType(table, objTy))?.tag;
    if (objTag === undefined) return undefined;
    const keyTy = inferExprType(work, rawIdx);
    const keys = finiteLiteralKeys(table, keyTy);
    if (objTag === TY_ARRAY || objTag === TY_TUPLE || isStringLikeLocalType(table, objTy)) {
      if (literalKind === HK_LIT_STR || !keys?.some(k => typeof k === "string")) return undefined;
      return withNodeOrigin(work, site, () => this.literalKeyAccess(rawObj, rawIdx, keys, resTy, work.flagsOf(site), rhs));
    }
    const typedAccess = byteView ? typedArrayAccessLang(table, this.program, this.intrinsicLookup, objTy, rhs !== undefined) : undefined;
    if (typedAccess !== undefined) {
      const literal = literalKind === HK_LIT_STR ? readLitStr(work, work.at(rawIdx, HK_LIT_STR)) : undefined;
      // Keep numeric keys on the direct path. A finite set containing strings needs per-key classification.
      if (literal !== undefined || !keys?.some(k => typeof k === "string")) {
        const index = literal === undefined ? undefined : typedArrayIndexString(literal);
        const lang = literal === undefined || index !== undefined ? typedAccess : rhs === undefined ? LANG_GET_PROPERTY : LANG_SET_PROPERTY;
        return withNodeOrigin(work, site, () => {
          const args = [this.visitExpr(rawObj), index === undefined ? this.visitExpr(rawIdx) : this.ed.litNum(table.internNumber(), index)];
          if (rhs !== undefined) args.push(rhs);
          return this.lang(lang, resTy, args);
        });
      }
    }
    if (keys !== undefined) return withNodeOrigin(work, site, () => this.literalKeyAccess(rawObj, rawIdx, keys, resTy, work.flagsOf(site), rhs));
    if (table.getType(TypeTable.unwrapLocalType(table, keyTy))?.tag !== TY_NUMBER) return undefined;
    return withNodeOrigin(work, site, (): ExprId => {
      const args = [this.visitExpr(rawObj), this.visitExpr(rawIdx)];
      return rhs === undefined ? this.lang(LANG_GET_ELEMENT, resTy, args) : this.lang(LANG_SET_ELEMENT, resTy, [...args, rhs]);
    });
  }

  /** A value of the type can be a typed array at run time although the type is not one: a structural type, or a union with such a part. Classes are nominal. */
  protected mayHoldTypedArray(typeId: LocalTypeId, depth = 0): boolean {
    if (typeId === NO_TYPE || depth > 16) return true;
    const entry = this.typeTable.getType(TypeTable.unwrapLocalType(this.typeTable, typeId));
    if (entry === undefined) return true;
    switch (entry.tag) {
      case TY_UNION: return entry.members.some(m => this.mayHoldTypedArray(m, depth + 1));
      case TY_TPARAM: return this.mayHoldTypedArray(entry.constraint, depth + 1);
      case TY_CLASS: return this.isByteViewType(typeId);
      case TY_OBJECT: case TY_IFACE: case TY_INTERSECTION: case TY_UNKNOWN: return true;
      default: return false;
    }
  }

  /**
   * `o.<name>` / `o[<number>]` where the name is a canonical number and o may be a typed array: the property tables do not list
   * its elements, so the receiver is tested first, and any other object takes the named access. Undefined when o cannot be a typed array.
   */
  protected indexNameAccess(site: NodeId, rawObj: ExprId, name: string, resTy: LocalTypeId, rhs?: ExprId): ExprId | undefined {
    const work = this.work, ed = this.ed, table = this.typeTable;
    const index = typedArrayIndexString(name);
    if (index === undefined || !this.opts?.stdBind || !this.mayHoldTypedArray(inferExprType(work, rawObj))) return undefined;
    return withNodeOrigin(work, site, (): ExprId => {
      const stmts: StmtId[] = [];
      const o = this.snapshot(this.visitExpr(rawObj), stmts);
      const v = rhs === undefined ? undefined : this.snapshot(rhs, stmts);
      const key = work.internStr(name), at = ed.litNum(table.internNumber(), index);
      const isTyped = this.lang(LANG_IS_TYPED_ARRAY, table.internBoolean(), [this.readTemp(o)]);
      const element = v === undefined ? this.lang(LANG_GET_ELEMENT, resTy, [this.readTemp(o), at])
        : this.lang(LANG_SET_ELEMENT, resTy, [this.readTemp(o), at, this.readTemp(v)]);
      const named = v === undefined ? ed.prop(resTy, this.readTemp(o), key) : ed.propSet(resTy, this.readTemp(o), key, this.readTemp(v));
      return ed.blockExpr(resTy, stmts, ed.cond(resTy, isTyped, element, named));
    });
  }

  protected readMember(ty: LocalTypeId, recv: SynthLocal, name: StrId, member: MemberResolution, guarded?: ExprId): ExprId {
    const method = member.side === "static" && member.descriptor?.kind === DECL_METHOD ? member.descriptor : undefined;
    const value = method ? this.ed.closure(this.ensureLocalTypeForDecl(method), this.ensureDefRefForDecl(method), [])
      : guarded ?? this.ed.prop(ty, this.readTemp(recv), name);
    if (member.fallback === "own" || !this.opts?.stdBind) return value;
    return this.lang(LANG_SHADOW_READ, ty, [this.readTemp(recv), this.ed.litStrId(this.typeTable.internString(), name), value]);
  }

  private literalKeyAccess(rawObj: ExprId, rawIdx: ExprId, keys: readonly (string | number)[], resTy: LocalTypeId, flags: number, rhs?: ExprId): ExprId {
    const work = this.work, table = this.typeTable, ed = this.ed;
    const stmts: StmtId[] = [];
    const o = this.snapshot(this.visitExpr(rawObj), stmts);
    const k = this.snapshot(this.visitExpr(rawIdx), stmts);
    const v = rhs === undefined ? undefined : this.snapshot(rhs, stmts);
    const boolTy = table.internBoolean();
    const isKey = (x: string | number): ExprId => ed.binary(boolTy, BOP_EQ, this.readTemp(k),
      typeof x === "string" ? ed.litStr(table.internString(), x) : ed.litNum(table.internNumber(), x));
    // Each arm is the access `o.<key>` as the source would write it, with the methods, accessors and elements of built-in objects.
    const access = (x: string | number): ExprId => {
      const name = work.internStr(String(x)), recv = this.tb.ident(o.typeId, o.bind);
      if (v === undefined) return this.visitExpr(ed.prop(resTy, recv, name));
      const write = ed.propSet(resTy, recv, name, this.tb.ident(v.typeId, v.bind));
      work.setFlags(write, work.flagsOf(write) | (flags & (FLAG_PROP_SET_SUPER | FLAG_PROP_SET_STATIC_DATA)));
      return this.visitExpr(write);
    };
    // k === "a" ? o.a : k === "b" ? o.b : throwTypeError(…) — each key compared once; the last arm is a key outside
    // the union (only through a lying cast)
    const msg = ed.litStr(table.internString(), "value does not match its declared type");
    let out: ExprId = this.lang(LANG_THROW_TYPE_ERROR, table.internNever(), [msg]);
    for (let i = keys.length - 1; i >= 0; i--) out = ed.cond(resTy, isKey(keys[i]!), access(keys[i]!), out);
    return ed.blockExpr(resTy, stmts, out);
  }
}
