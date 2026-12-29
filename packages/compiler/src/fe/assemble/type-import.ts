// @typelith/compiler/fe cross-module type queries during t2..t6: the whole-program type pool is built only after all modules pass t6.
// Until then a pass has the live type table of its segment (work.types) and the assembly index (declaration table and class
// headers, ProgramIndex). Types of other modules are imported on demand from their TIR SEC_TYPES (ForeignTypeImporter); nominal
// types are identified by the index's canonical DefKey (as in the type pool). Class inheritance and interface / class structure
// expansion work on the local type table (LocalProgramTypeContext, for TypeQueries of t2-macro and subtype checks of tv-verify-tir).
// No host built-in modules, no enum syntax, no constructor parameter properties, no mutable module state.

import { NO_TYPE, splitDefKey, type DefKey, type LocalTypeId, type ModuleKey } from "../../hir/ids.ts";
import { DECL_CLASS, DECL_FIELD, DECL_FLAG_LITERAL, DECL_GETTER, DECL_SETTER, type ReadableSeg } from "../../hir/tree/segment.ts";
import type { TypeContext, VarianceKind } from "../../hir/types/template-match.ts";
import { substituteLocalType } from "../../hir/types/type-subst.ts";
import { remapTypeEntryIds, internTypeEntry } from "../../hir/wire/type-wire.ts";
import {
  MEM_METHOD, MEM_NONE, MEM_READONLY, TY_FUNC, type ObjectMemberInput, type TypeEntry, type TypeTable,
} from "../../hir/types/types.ts";
import type { FrozenClassHierarchy, SuperTypeArgProjector } from "./classes.ts";
import type { GlobalDeclTable } from "./decls.ts";
import { canonicalizeNominalInEntry } from "./types-canon.ts";
import { pushAll } from "../../hir/tree/arrays.ts";

/** Whole-program facts visible in t2..t6: assembly declaration table and class headers (no type pool) and each module's TIR type table */
export interface ProgramTypeSource {
  readonly decls: GlobalDeclTable;
  readonly classes: FrozenClassHierarchy;
  /** TIR type table of module mod (undefined when not in the program) */
  typesOf(mod: ModuleKey): TypeTable | undefined;
}

/**
 * Imports types of another module (or the original TIR table of this one) into the target table dst: nominal DefKeys become canonical
 * keys; subtypes are interned recursively in the fixed order of the entry (equal structures get the same id in dst). Cycles of
 * recursive anonymous types (`type T = X | T[]`) are closed through placeholder slots.
 */
export class ForeignTypeImporter {
  private readonly source: ProgramTypeSource;
  private readonly dst: TypeTable;
  private readonly memo = new Map<ModuleKey, Map<LocalTypeId, LocalTypeId>>();
  private readonly active = new Set<string>();
  private readonly cycleSlots = new Map<string, LocalTypeId>();

  constructor(source: ProgramTypeSource, dst: TypeTable) {
    this.source = source;
    this.dst = dst;
  }

  get table(): TypeTable {
    return this.dst;
  }

  importType(mod: ModuleKey, lid: LocalTypeId): LocalTypeId {
    if ((lid as number) <= 0) return NO_TYPE;
    let modMemo = this.memo.get(mod);
    if (modMemo === undefined) this.memo.set(mod, (modMemo = new Map()));
    const hit = modMemo.get(lid);
    if (hit !== undefined) return hit;
    const key = `${mod}\0${lid as number}`;
    const cyc = this.cycleSlots.get(key);
    if (cyc !== undefined) return cyc;
    const dst = this.dst;
    if (this.active.has(key)) {
      const slot = dst.reserveSlot();
      this.cycleSlots.set(key, slot);
      return slot;
    }
    const raw = this.source.typesOf(mod)?.getType(lid);
    if (raw === undefined) return NO_TYPE;
    const entry = canonicalizeNominalInEntry(raw, (d) => this.source.decls.canonicalDefKey(d));

    this.active.add(key);
    const rec = (child: LocalTypeId): LocalTypeId => this.importType(mod, child);
    const built = internTypeEntry(dst, remapTypeEntryIds(entry, rec, NO_TYPE));
    this.active.delete(key);
    const reserved = this.cycleSlots.get(key);
    if (reserved !== undefined) {
      const builtEntry = dst.getType(built);
      if (builtEntry !== undefined) dst.fillSlot(reserved, builtEntry);
      modMemo.set(lid, reserved);
      return reserved;
    }
    modMemo.set(lid, built);
    return built;
  }


}

/** Type parameters imported into the local table already carry canonical owners (canonicalizeNominalInEntry), so substituting by `owner#index` is enough */
const NO_IDS: ReadonlyMap<LocalTypeId, LocalTypeId> = new Map(); // detour-ok: shared immutable empty map

/** A method or accessor row of a class, before it becomes a structural member (LocalProgramTypeContext.accessorMembers). */
interface MemberPart {
  readonly name: string;
  readonly kind: "method" | "getter" | "setter";
  readonly type: LocalTypeId;
}

/**
 * TypeContext over the local type table (TypeQueries of t2-macro, tv-verify-tir): inheritance, variance and base argument projection use
 * the assembly class headers; interface / class expansion imports member types from the declaring module's TIR segment, substitutes type
 * parameters and interns into the local table. onModule: called whenever another module is touched (module of the canonical DefKey, source module of an imported type); t2-macro records macroDeps from it.
 */
export class LocalProgramTypeContext implements TypeContext<LocalTypeId> {
  private readonly source: ProgramTypeSource;
  private readonly table: TypeTable;
  private readonly importer: ForeignTypeImporter;
  private readonly onModule: ((mod: ModuleKey) => void) | undefined;
  private readonly expansionMemo = new Map<string, LocalTypeId>();
  private readonly projector: SuperTypeArgProjector<LocalTypeId>;
  /** The segment being expanded: a literal class a macro made (TirEditor.object) is in its SEC_DECLS, not in the frozen class tree. */
  private readonly localSeg: ReadableSeg | undefined;

  constructor(source: ProgramTypeSource, table: TypeTable, onModule?: (mod: ModuleKey) => void, localSeg?: ReadableSeg) {
    this.source = source;
    this.table = table;
    this.localSeg = localSeg;
    this.importer = new ForeignTypeImporter(source, table);
    this.onModule = onModule;
    this.projector = {
      resolveConstType: (mod, lid) => {
        const t = this.importType(mod, lid);
        return t === NO_TYPE ? undefined : t;
      },
      instantiateTemplateType: (mod, lid, ownerClassDef, classArgs) => {
        const base = this.importType(mod, lid);
        if (base === NO_TYPE) return undefined;
        const owner = this.canonDef(ownerClassDef);
        const subst = new Map<string, LocalTypeId>();
        for (let i = 0; i < classArgs.length; i++) subst.set(`${owner}#${i}`, classArgs[i]!);
        return substituteLocalType(this.table, base, NO_IDS, subst);
      },
    };
  }

  /** Imports type lid of module mod's TIR segment into the local table */
  importType(mod: ModuleKey, lid: LocalTypeId): LocalTypeId {
    if ((lid as number) <= 0) return NO_TYPE;
    this.onModule?.(mod);
    return this.importer.importType(mod, lid);
  }

  /** Canonical DefKey (also records the modules of the original and canonical keys) */
  canonDef(def: DefKey): DefKey {
    const canon = this.source.decls.canonicalDefKey(def);
    if (this.onModule !== undefined) {
      this.onModule(moduleOfDef(def));
      this.onModule(moduleOfDef(canon));
    }
    return canon;
  }

  /** Canonical key of a class / interface; records the modules of the class and all ancestors */
  canonNominal(def: DefKey): DefKey {
    const canon = this.canonDef(def);
    const classes = this.source.classes;
    const cls = classes.getClass(canon);
    if (cls !== undefined) {
      this.onModule?.(cls.moduleKey);
      for (const anc of cls.ancestorChain) {
        this.onModule?.(moduleOfDef(anc));
        const ancCls = classes.getClass(anc);
        if (ancCls !== undefined) this.onModule?.(ancCls.moduleKey);
      }
    } else {
      const iface = classes.getIface(canon);
      if (iface !== undefined) this.onModule?.(iface.moduleKey);
    }
    return canon;
  }

  getType(id: LocalTypeId): TypeEntry<LocalTypeId> | undefined {
    return this.table.getType(id);
  }

  isSubclassOf(subDef: DefKey, supDef: DefKey): boolean {
    return this.source.classes.isSubclassOf(this.canonNominal(subDef), this.canonNominal(supDef));
  }

  getTypeParamVariance(def: DefKey, paramIndex: number): VarianceKind {
    return this.source.classes.getTypeParamVariance(this.canonNominal(def), paramIndex);
  }

  projectSuperclassArgs(subDef: DefKey, subArgs: readonly LocalTypeId[], supDef: DefKey): readonly LocalTypeId[] | undefined {
    return this.source.classes.projectSuperclassArgs(this.canonNominal(subDef), subArgs, this.canonNominal(supDef), this.projector);
  }

  expandIface(def: DefKey, typeArgs: readonly LocalTypeId[]): LocalTypeId | undefined {
    const iface = this.source.classes.getIface(this.canonNominal(def));
    if (iface === undefined) return undefined;
    const body = this.importType(iface.moduleKey, iface.bodyLocalTypeId);
    if (body === NO_TYPE) return undefined;
    if (typeArgs.length === 0) return body;
    const memoKey = `I:${iface.defKey}:[${typeArgs.join(",")}]`;
    const hit = this.expansionMemo.get(memoKey);
    if (hit !== undefined) return hit;
    const subst = new Map<string, LocalTypeId>();
    for (let i = 0; i < typeArgs.length; i++) subst.set(`${iface.defKey}#${i}`, typeArgs[i]!);
    const out = substituteLocalType(this.table, body, NO_IDS, subst);
    this.expansionMemo.set(memoKey, out);
    return out;
  }

  /** Expands a class into a structural object of its public fields and virtual methods (ancestor type parameters are substituted along the chain) */
  expandNominalStructure(def: DefKey, typeArgs: readonly LocalTypeId[]): LocalTypeId | undefined {
    const classes = this.source.classes;
    const canon = this.canonNominal(def);
    const cls = classes.getClass(canon);
    if (cls === undefined) return this.expandIface(canon, typeArgs) ?? this.expandLocalLiteral(canon);
    const memoKey = `C:${cls.defKey}:[${typeArgs.join(",")}]`;
    const hit = this.expansionMemo.get(memoKey);
    if (hit !== undefined) return hit;

    const subst = new Map<string, LocalTypeId>();
    const chain = [cls.defKey, ...cls.ancestorChain];
    for (let c = 0; c < chain.length; c++) {
      const anc = chain[c]!;
      const args = c === 0 ? typeArgs : classes.projectSuperclassArgs(cls.defKey, typeArgs, anc, this.projector);
      if (args !== undefined) for (let i = 0; i < args.length; i++) subst.set(`${anc}#${i}`, args[i]!);
    }
    const inst = (mod: ModuleKey, lid: LocalTypeId): LocalTypeId => {
      const raw = this.importType(mod, lid);
      return raw !== NO_TYPE && subst.size > 0 ? substituteLocalType(this.table, raw, NO_IDS, subst) : raw;
    };

    // Public members only (TS structural typing ignores private / protected ones). A `declare` field is a member like any
    // other; a type-only field shadowed by a real field of the same name in a subclass is dropped.
    const fieldMembers = new Map<string, ObjectMemberInput<LocalTypeId>>();
    for (const f of cls.fields) {
      this.onModule?.(f.ownerModule);
      if (f.visibility !== "public") continue;
      const t = inst(f.ownerModule, f.localTypeId);
      if (t !== NO_TYPE) fieldMembers.set(f.name, { name: f.name, type: t, flags: f.readonly ? MEM_READONLY : MEM_NONE });
    }
    const parts: MemberPart[] = [];
    for (const vt of cls.vtableSlots) {
      this.onModule?.(vt.ownerModule);
      if (vt.visibility !== "public") continue;
      const t = inst(vt.ownerModule, vt.localTypeId);
      if (t !== NO_TYPE) parts.push({ name: vt.name, kind: vt.kind, type: t });
    }
    const accessors = this.accessorMembers(parts);
    if (accessors === undefined) return undefined;
    const members = [...fieldMembers.values(), ...accessors];
    const obj = this.table.internObject({ members, flags: 0 });
    this.expansionMemo.set(memoKey, obj);
    return obj;
  }

  /**
   * A literal class of the segment being expanded (DECL_FLAG_LITERAL, made by a macro after the class tree froze): its
   * fields and accessors (a getter without a setter is readonly) as a structural object, from its owned SEC_DECLS rows.
   */
  private expandLocalLiteral(def: DefKey): LocalTypeId | undefined {
    const seg = this.localSeg;
    const { moduleKey, declPath } = splitDefKey(def);
    if (seg === undefined || moduleKey !== seg.moduleKey) return undefined;
    let owner = -1;
    for (let i = 0; i < seg.declCount && owner < 0; i++) {
      const d = seg.getDecl(i);
      if (d.declPath === declPath && d.kind === DECL_CLASS && (d.flags & DECL_FLAG_LITERAL) !== 0) owner = i;
    }
    if (owner < 0) return undefined;
    const parts: MemberPart[] = [];
    const members: ObjectMemberInput<LocalTypeId>[] = [];
    for (let i = owner + 1; i < seg.declCount; i++) {
      const d = seg.getDecl(i);
      if (d.ownerDecl !== owner) continue;
      if (d.kind === DECL_FIELD) members.push({ name: d.name, type: d.typeId, flags: MEM_NONE });
      else if (d.kind === DECL_GETTER) parts.push({ name: d.name, kind: "getter", type: d.typeId });
      else if (d.kind === DECL_SETTER) parts.push({ name: d.name, kind: "setter", type: d.typeId });
    }
    const accessors = this.accessorMembers(parts);
    if (accessors === undefined) return undefined;
    pushAll(members, accessors);
    return this.table.internObject({ members, flags: 0 });
  }

  /**
   * The one place a class's methods and accessors become structural members: a method is a MEM_METHOD function member; a
   * getter / setter pair is one data property (the getter's return type, or the setter's parameter when there is no
   * getter; readonly without a setter). undefined when an accessor's type is not a function type.
   */
  private accessorMembers(parts: readonly MemberPart[]): ObjectMemberInput<LocalTypeId>[] | undefined {
    const getters = new Set<string>();
    const setters = new Set<string>();
    for (const p of parts) {
      if (p.kind === "getter") getters.add(p.name);
      else if (p.kind === "setter") setters.add(p.name);
    }
    const out: ObjectMemberInput<LocalTypeId>[] = [];
    for (const p of parts) {
      if (p.kind === "method") {
        out.push({ name: p.name, type: p.type, flags: MEM_METHOD });
        continue;
      }
      const fn = this.table.getType(p.type);
      const sig = fn?.tag === TY_FUNC ? fn.signatures[0] : undefined;
      if (p.kind === "getter") {
        if (sig === undefined) return undefined;
        out.push({ name: p.name, type: sig.returnType, flags: setters.has(p.name) ? MEM_NONE : MEM_READONLY });
      } else if (!getters.has(p.name)) {
        const param = sig?.params[0];
        if (param === undefined) return undefined;
        out.push({ name: p.name, type: param.type, flags: MEM_NONE });
      }
    }
    return out;
  }

}

function moduleOfDef(def: DefKey): ModuleKey {
  return splitDefKey(def).moduleKey;
}
