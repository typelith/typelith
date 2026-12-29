import { compareLex } from "../../hir/ids.ts";
import { entryOrders, evalRequests, moduleEvalOrder } from "./module-order.ts";
// @typelith/compiler/fe assemble step 1: resolve imports and exports across modules (through export * and renaming re-export
// chains, with cycle protection), module order initOrder (the one post-order DFS of module-order.ts: from the entry, module
// requests in source order plus dynamic import), entry exports and test collection.
// No host built-in modules, no enum syntax, no constructor parameter properties, no mutable module state.

import { asBindingId, asDefRef, asGlobalDeclId, asLocalTypeId, asNodeId, asStrId, makeDefKey, splitDefKey, type DefKey, type DefRef, type GlobalDeclId, type LocalTypeId, type ModuleKey, type NodeId } from "../../hir/ids.ts";
import { HK_EXPR_STMT, HK_LIT_STR, TK_ARROW_FN, TK_CALL, TK_FN_EXPR, TK_IDENT } from "../../hir/schema.ts";
import {
  EXP_STAR,
  EXP_TYPE_ONLY,
  DECL_IFACE,
  DECL_SHADOW,
  DECL_SUPER,
  DECL_FLAG_STATIC,
  defRefIndex,
  isImportDefRef,
  isLocalDefRef,
  type ExportRecord,
  type ReadableSeg,
  type ReadonlyStringTable,
  BIND_FUNC,
  BIND_IMPORT,
} from "../../hir/tree/segment.ts";
import type { StringInternerPort } from "../../hir/types/types.ts";
import { readCallArgAt, readCallArgCount } from "../../hir/tree/ops.ts";

// ---- 1. Extra declaration kinds and structured declaration flags (complements DECL_* in hir/tree/segment.ts; no guessing by name) ----

export const NO_GLOBAL_DECL = asGlobalDeclId(0);
export { DECL_SHADOW, DECL_SUPER };

/**
 * DECL_IFACE lives in the type namespace: its path is the interface's DefKey path (def of TY_IFACE), and the declaration
 * kind is the namespace. A value declaration of the same name (`const Foo` next to `interface Foo`) has the same path in the
 * value space. GlobalDeclTable has two indexes: values, resolveDef (every declaration but DECL_IFACE), and types, resolveIface.
 */

export interface GlobalDeclEntry {
  readonly id: GlobalDeclId;
  readonly defKey: DefKey;
  readonly moduleKey: ModuleKey;
  readonly declIndex: number;
  readonly declPath: string;
  readonly name: string;
  readonly kind: number;
  readonly localTypeId: LocalTypeId;
  readonly flags: number;
  readonly bodyNode: NodeId;
  /** Owning DECL_CLASS (ownerDecl in SEC_DECLS, same module) of a class member; NO_GLOBAL_DECL otherwise. */
  readonly ownerId: GlobalDeclId;
}

export interface TestCaseEntry {
  readonly moduleKey: ModuleKey;
  readonly name: string;
  readonly declId: GlobalDeclId;
  readonly defKey: DefKey;
}

export interface AssembleDeclsOptions {
  /** The single entry module (its runtime exports are collected first, main first). */
  readonly entryModule?: ModuleKey | undefined;
  /** Multiple entry modules (if given, their exports are collected in order, main first). */
  readonly entryModules?: readonly ModuleKey[] | undefined;
  /** Targets of static Worker edges; each gets its own program entry. */
  readonly workerModules?: readonly ModuleKey[] | undefined;
  /** Limits test collection to these modules (default: structured tests of all modules). */
  readonly testModules?: ReadonlySet<ModuleKey> | readonly ModuleKey[] | undefined;
  /**
   * std implementation modules in the program (collected by stdClosure, role std). Other code modules use them through lib declarations without an import edge.
   * User code initializes after its standard library.
   */
  readonly stdModules?: ReadonlySet<ModuleKey> | undefined;
  /**
   * lib class → std class that implements it (`libClassAliasesOfSeg` in stdlib.ts). When the implementation is in the program it is
   * assembled as the canonical alias; `canonicalDefKey`, the type pool and the class table all use the implementation class.
   */
  readonly libClassImpls?: ReadonlyMap<DefKey, DefKey> | undefined;
  /**
   * Modules the main entry initialises before every other module (macro finalize modules), each after its
   * own dependencies, and so does every Worker that runs a module they refer to (module-order.ts `entryOrders`). Nothing imports them.
   */
  readonly preludeModules?: readonly ModuleKey[] | undefined;
  /**
   * The source segments (the checker's TIR) whose module requests order the modules, when the assembled segments are later ones (the
   * session re-assembles the index from the HIR for a finalize prelude or macro-added imports): t2..t6 append imports to
   * SEC_IMPORTS that are definition references, not module requests. Absent: the assembled segments are TIR.
   */
  readonly evalSources?: ReadonlyMap<ModuleKey, ReadableSeg> | undefined;
}

/** What a new round takes over from the index of the last one (--watch): only what was read from a segment that is still the same. */
export interface PreviousDecls {
  readonly segments: ReadonlyMap<ModuleKey, ReadableSeg>;
  readonly evalEdges: ReadonlyMap<ModuleKey, readonly ModuleKey[]>;
  readonly exportSummaries: ReadonlyMap<ModuleKey, ModuleExportSummary>;
  readonly decls: GlobalDeclTable;
}

export interface AssembleDeclsResult {
  readonly initOrder: readonly ModuleKey[];
  readonly entryModules: readonly ModuleKey[];
  readonly entryInitOrders: readonly (readonly ModuleKey[])[];
  readonly evalEdges: ReadonlyMap<ModuleKey, readonly ModuleKey[]>;
  readonly exportSummaries: ReadonlyMap<ModuleKey, ModuleExportSummary>;
  readonly decls: GlobalDeclTable;
  readonly entryExports: readonly GlobalDeclId[];
  readonly testCases: readonly TestCaseEntry[];
}

// ---- 2. String ordering and segment set normalization ----


export function normalizeSegmentMap(
  segments: ReadonlyMap<ModuleKey, ReadableSeg> | readonly ReadableSeg[],
): Map<ModuleKey, ReadableSeg> {
  const map = new Map<ModuleKey, ReadableSeg>();
  if (Array.isArray(segments)) {
    const list = segments as readonly ReadableSeg[];
    for (let i = 0; i < list.length; i++) {
      const seg = list[i]!;
      map.set(seg.moduleKey, seg);
    }
  } else {
    const roMap = segments as ReadonlyMap<ModuleKey, ReadableSeg>;
    for (const [k, seg] of roMap) {
      map.set(k, seg);
    }
  }
  return map;
}

// ---- 3. Dynamic import() scan and module order ----

function isDtsModuleKey(mod: ModuleKey): boolean {
  return mod.endsWith(".d.ts") || mod.endsWith(".d.mts") || mod.endsWith(".d.cts");
}

interface ModuleOrders {
  readonly evalEdges: ReadonlyMap<ModuleKey, readonly ModuleKey[]>;
  readonly initOrder: readonly ModuleKey[];
  readonly entryMods: readonly ModuleKey[];
  readonly entryModules: readonly ModuleKey[];
  readonly entryInitOrders: readonly (readonly ModuleKey[])[];
}

/**
 * Module order of the assembly index (the numbering order of GlobalDeclId; programs that run no reachability also use it as
 * evaluation order): the same `moduleEvalOrder` (module-order.ts), from entry and Worker entry modules, over module requests in
 * source order of the source segments (`evalSources`, default: the assembled segments) plus dynamic `import()`. Modules no
 * entry reaches (the whole std universe of StdIndex, ambient `.d.ts`) only need a numbering order independent of segment table
 * insertion order, so they are appended by module key; they are in no entry's evaluation order.
 */
function computeModuleOrders(
  segMap: ReadonlyMap<ModuleKey, ReadableSeg>,
  opts: AssembleDeclsOptions | undefined,
  prev: PreviousDecls | undefined,
): ModuleOrders {
  const codeEdges = new Map<ModuleKey, readonly ModuleKey[]>(); // detour-ok: a fold over the segments, unchanged modules keep the entry of the previous index
  // a request counts only while its target is in the program
  const sameModules = prev !== undefined && prev.segments.size === segMap.size && [...segMap.keys()].every((m) => prev.segments.has(m));
  const sources = opts?.evalSources;
  for (const [mod, seg] of segMap) {
    const source = sources === undefined ? seg : sources.get(mod);
    if (source === undefined) throw new Error(`[ICE] assembleDecls: module ${mod} has no source segment for its module requests`);
    codeEdges.set(mod, (sameModules && prev.segments.get(mod) === source ? prev.evalEdges.get(mod) : undefined) ?? evalRequests(source, segMap));
  }
  const depsOf = (mod: ModuleKey): readonly ModuleKey[] => codeEdges.get(mod) ?? [];
  const admit = (mod: ModuleKey): boolean => segMap.has(mod);
  const entryMods = collectEntryModules(codeEdges, opts);
  const main = entryMods[0];
  const workers = [...new Set((opts?.workerModules ?? []).filter((m) => segMap.has(m) && m !== main))];
  const mainEntries = entryMods.filter((m) => !workers.includes(m));
  const unreached = [...segMap.keys()].sort(compareLex);
  const prelude = (opts?.preludeModules ?? []).filter((m) => segMap.has(m));
  const initOrder = moduleEvalOrder([...prelude, ...mainEntries, ...workers, ...unreached], depsOf, admit);
  const entryModules = [main ?? (initOrder[initOrder.length - 1] ?? ("" as ModuleKey)), ...workers];
  const entryInitOrders = entryOrders(entryModules, main === undefined ? [...workers, ...unreached] : mainEntries, prelude, depsOf, (starts) => moduleEvalOrder(starts, depsOf, admit));
  return { evalEdges: codeEdges, initOrder, entryMods, entryModules, entryInitOrders };
}

// ---- 4. GlobalDeclTable (per-module chunks in memory, or a zero-copy read-only SharedArrayBuffer view) ----

const DECL_ROW_STRIDE = 10; // [defKeyStr, modStr, declIndex, declPathStr, nameStr, kind, localTypeId, flags, bodyNode, ownerId]
const TEST_ROW_STRIDE = 4; // [modStr, nameStr, declId, defKeyStr]
const PAIR_STRIDE = 2;
const MOD_EXP_STRIDE = 3;  // [modStr, exportNameStr, targetDefKeyStr]

/**
 * A DefKey only names a declaration (`module#declaration path`). Public export names are another namespace, looked up only in
 * `exports` by (module, name): a local declaration `A` can exist next to `export { B as A }`.
 */
interface DeclNames {
  /** lib class → implementing std class (the entries of AssembleDeclsOptions.libClassImpls whose implementation is in the program). */
  readonly aliases: ReadonlyMap<DefKey, DefKey>;
  /** module → public export name → declaration key after the re-export chain (recorded also for targets without a SEC_DECLS entry, e.g. type-only or unloaded modules). */
  readonly exports: ReadonlyMap<ModuleKey, ReadonlyMap<string, DefKey>>;
}

interface GlobalDeclBackingView {
  readonly strings: ReadonlyStringTable;
  readonly words: Int32Array;
  readonly resolvedPairCount: number;
  readonly moduleExportCount: number;
  readonly declRowsOff: number;
  readonly resolvedPairsOff: number;
  readonly moduleExportsOff: number;
  readonly entryCache: (GlobalDeclEntry | undefined)[];
  readonly resolvedCache: Map<DefKey, GlobalDeclId | null>;
}

function binarySearchStrPair(
  strings: ReadonlyStringTable,
  words: Int32Array,
  startOff: number,
  pairCount: number,
  targetKey: string,
): number {
  let lo = 0;
  let hi = pairCount - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const keyStrId = asStrId(words[startOff + mid * PAIR_STRIDE]!);
    const key = strings.get(keyStrId);
    if (key === targetKey) {
      return words[startOff + mid * PAIR_STRIDE + 1]!;
    }
    if (key < targetKey) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

interface RawModuleDecl {
  readonly declIndex: number;
  readonly defKey: DefKey;
  readonly declPath: string;
  readonly name: string;
  readonly kind: number;
  readonly localTypeId: LocalTypeId;
  readonly flags: number;
  readonly bodyNode: NodeId;
  readonly ownerDecl: number;
}

interface ModuleDeclChunk {
  readonly seg: ReadableSeg;
  readonly moduleKey: ModuleKey;
  readonly decls: readonly RawModuleDecl[];
  readonly localDefIndex: ReadonlyMap<DefKey, number>;
  readonly ifaces: ReadonlyMap<DefKey, number>;
  readonly membersByOwnerDecl: ReadonlyMap<number, readonly number[]>;
}

interface PositionedDeclChunk {
  readonly chunk: ModuleDeclChunk;
  readonly baseId: number;
  readonly endId: number;
  entries: (GlobalDeclEntry | undefined)[] | undefined;
  ids: GlobalDeclId[] | undefined;
}

interface GlobalDeclChunks {
  readonly totalSize: number;
  readonly nonEmptySlots: readonly PositionedDeclChunk[];
  readonly byModule: ReadonlyMap<ModuleKey, PositionedDeclChunk>;
}

function buildModuleDeclChunk(mod: ModuleKey, seg: ReadableSeg): ModuleDeclChunk {
  const count = seg.declCount;
  const decls: RawModuleDecl[] = [];
  const localDefIndex = new Map<DefKey, number>(); // detour-ok: immutable per-segment decl index in GlobalDeclTable
  const ifaces = new Map<DefKey, number>(); // detour-ok: immutable per-segment iface index in GlobalDeclTable
  const membersByOwnerDecl = new Map<number, number[]>(); // detour-ok: immutable per-segment owner index in GlobalDeclTable
  for (let i = 0; i < count; i++) {
    const d = seg.getDecl(i);
    const defKey = makeDefKey(mod, d.declPath);
    decls.push({
      declIndex: i, defKey, declPath: d.declPath, name: d.name, kind: d.kind,
      localTypeId: d.typeId, flags: d.flags, bodyNode: d.bodyNode, ownerDecl: d.ownerDecl,
    });
    if (d.kind !== DECL_IFACE) localDefIndex.set(defKey, i);
    else ifaces.set(defKey, i);
    if (d.ownerDecl >= 0) {
      let list = membersByOwnerDecl.get(d.ownerDecl);
      if (list === undefined) membersByOwnerDecl.set(d.ownerDecl, (list = []));
      list.push(i);
    }
  }
  return { seg, moduleKey: mod, decls, localDefIndex, ifaces, membersByOwnerDecl };
}

function sameDefKeyMap(a: ReadonlyMap<DefKey, DefKey>, b: ReadonlyMap<DefKey, DefKey>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
}

/** Assembly index facts that GlobalDeclTable.assembleFinal reads. */
export interface FinalDeclsIndex {
  readonly initOrder: readonly ModuleKey[];
  readonly decls: GlobalDeclTable;
  readonly entryExports: readonly GlobalDeclId[];
  readonly testCases: readonly TestCaseEntry[];
}

/** Assigns GlobalDeclIds to all declarations module by module in `order`; a module whose segment is the same as in `prev` reuses its chunk zero-copy. */
function chunkModules(
  order: readonly ModuleKey[],
  segments: ReadonlyMap<ModuleKey, ReadableSeg>,
  prev?: ReadonlyMap<ModuleKey, PositionedDeclChunk>,
): GlobalDeclChunks {
  const nonEmptySlots: PositionedDeclChunk[] = [];
  const byModule = new Map<ModuleKey, PositionedDeclChunk>(); // detour-ok: module-indexed chunk storage for GlobalDeclTable
  let cursor = 0;
  for (const mod of order) {
    const seg = segments.get(mod);
    if (seg === undefined) continue;
    const old = prev?.get(mod);
    const chunk = old?.chunk.seg === seg ? old.chunk : buildModuleDeclChunk(mod, seg);
    const slot = old?.chunk === chunk && old.baseId === cursor
      ? old
      : { chunk, baseId: cursor, endId: cursor + chunk.decls.length, entries: undefined, ids: undefined };
    cursor = slot.endId;
    byModule.set(mod, slot);
    if (chunk.decls.length > 0) nonEmptySlots.push(slot);
  }
  return { totalSize: cursor, nonEmptySlots, byModule };
}

export class GlobalDeclTable {
  readonly size: number;
  private readonly chunks: GlobalDeclChunks | undefined;
  private readonly view: GlobalDeclBackingView | undefined;
  private readonly aliases: ReadonlyMap<DefKey, DefKey>;
  private exportsMemo: DeclNames["exports"] | undefined;
  /** Class → members it declares itself (by ownerId, built on first use). */
  private membersByOwner: Map<GlobalDeclId, GlobalDeclId[]> | undefined;
  /** Type namespace index of the view form: interface DefKey → its DECL_IFACE (built on first use). */
  private ifaceByKey: Map<DefKey, GlobalDeclId> | undefined;
  private chunkedEntryCache: (GlobalDeclEntry | undefined)[] | undefined;
  /** module → decl ids, view form (built on first use). */
  private viewIdsByModule: Map<ModuleKey, GlobalDeclId[]> | undefined;

  private constructor(
    size: number,
    chunks: GlobalDeclChunks | undefined,
    view: GlobalDeclBackingView | undefined,
    aliases: ReadonlyMap<DefKey, DefKey>,
    exports: DeclNames["exports"] | undefined,
  ) {
    this.size = size;
    this.chunks = chunks;
    this.view = view;
    this.aliases = aliases;
    this.exportsMemo = exports;
    this.membersByOwner = undefined;
    this.ifaceByKey = undefined;
    this.chunkedEntryCache = undefined;
  }

  /** Declaration table of the assembly stage, numbered in `order`; `libClassImpls` keeps only implementations in the program. */
  static assembleIndex(
    order: readonly ModuleKey[],
    segments: ReadonlyMap<ModuleKey, ReadableSeg>,
    exports: DeclNames["exports"],
    libClassImpls: ReadonlyMap<DefKey, DefKey> | undefined,
    prev?: GlobalDeclTable,
  ): GlobalDeclTable {
    const chunks = chunkModules(order, segments, prev?.chunks?.byModule);
    const aliases = new Map<DefKey, DefKey>(); // detour-ok: the program's lib class aliases, immutable once the table is built
    for (const [lib, impl] of libClassImpls ?? []) {
      if (chunks.byModule.get(splitDefKey(impl).moduleKey)?.chunk.localDefIndex.has(impl)) aliases.set(lib, impl);
    }
    return new GlobalDeclTable(chunks.totalSize, chunks, undefined, aliases, exports);
  }

  /** Restores a GlobalDeclTable from SharedArrayBuffer / AlignedBuffer8 section views, zero-copy. */
  static fromViews(strings: ReadonlyStringTable, words: Int32Array): {
    readonly decls: GlobalDeclTable;
    readonly entryExports: readonly GlobalDeclId[];
    readonly testCases: readonly TestCaseEntry[];
  } {
    if (words.length < 6) {
      throw new Error("LPRG decode: corrupt PSEC_DECLS header");
    }
    const declCount = words[0]!;
    const entryExportCount = words[1]!;
    const testCaseCount = words[2]!;
    const resolvedPairCount = words[3]!;
    const aliasCount = words[4]!;
    const moduleExportCount = words[5]!;

    const declRowsOff = 6;
    const entryExportsOff = declRowsOff + declCount * DECL_ROW_STRIDE;
    const testCasesOff = entryExportsOff + entryExportCount;
    const resolvedPairsOff = testCasesOff + testCaseCount * TEST_ROW_STRIDE;
    const aliasesOff = resolvedPairsOff + resolvedPairCount * PAIR_STRIDE;
    const moduleExportsOff = aliasesOff + aliasCount * PAIR_STRIDE;
    const totalNeeded = moduleExportsOff + moduleExportCount * MOD_EXP_STRIDE;

    if (totalNeeded > words.length) {
      throw new Error(`LPRG decode: PSEC_DECLS truncated (${words.length} < ${totalNeeded})`);
    }

    const entryExports: GlobalDeclId[] = new Array<GlobalDeclId>(entryExportCount);
    for (let i = 0; i < entryExportCount; i++) {
      entryExports[i] = asGlobalDeclId(words[entryExportsOff + i]!);
    }

    const testCases: TestCaseEntry[] = new Array<TestCaseEntry>(testCaseCount);
    for (let i = 0; i < testCaseCount; i++) {
      const base = testCasesOff + i * TEST_ROW_STRIDE;
      testCases[i] = {
        moduleKey: strings.get(asStrId(words[base]!)) as ModuleKey,
        name: strings.get(asStrId(words[base + 1]!)),
        declId: asGlobalDeclId(words[base + 2]!),
        defKey: strings.get(asStrId(words[base + 3]!)) as DefKey,
      };
    }

    const aliases = new Map<DefKey, DefKey>(); // detour-ok: the program's lib class aliases, decoded once
    for (let i = 0; i < aliasCount; i++) {
      const base = aliasesOff + i * PAIR_STRIDE;
      aliases.set(strings.get(asStrId(words[base]!)) as DefKey, strings.get(asStrId(words[base + 1]!)) as DefKey);
    }

    const decls = new GlobalDeclTable(declCount, undefined, {
      strings, words, resolvedPairCount, moduleExportCount, declRowsOff, resolvedPairsOff, moduleExportsOff,
      entryCache: new Array<GlobalDeclEntry | undefined>(declCount + 1),
      resolvedCache: new Map<DefKey, GlobalDeclId | null>(), // detour-ok: lazy O(1) DefKey resolution cache on immutable PSEC_DECLS view
    }, aliases, undefined);

    return { decls, entryExports, testCases };
  }

  private findChunkForId(idx: number): PositionedDeclChunk | undefined {
    const slots = this.chunks!.nonEmptySlots;
    let lo = 0;
    let hi = slots.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const slot = slots[mid]!;
      if (idx <= slot.baseId) hi = mid - 1;
      else if (idx > slot.endId) lo = mid + 1;
      else return slot;
    }
    return undefined;
  }

  /** Value-space declaration whose key is exactly `defKey` (not through a lib class alias). */
  private declaredAs(defKey: DefKey): GlobalDeclId | undefined {
    if (this.chunks !== undefined) {
      const slot = this.chunks.byModule.get(splitDefKey(defKey).moduleKey);
      const localIdx = slot?.chunk.localDefIndex.get(defKey);
      return localIdx === undefined ? undefined : asGlobalDeclId(slot!.baseId + 1 + localIdx);
    }
    const v = this.view!;
    const hit = v.resolvedCache.get(defKey);
    if (hit !== undefined) return hit ?? undefined;
    const raw = binarySearchStrPair(v.strings, v.words, v.resolvedPairsOff, v.resolvedPairCount, defKey);
    const resolved = raw > 0 ? asGlobalDeclId(raw) : null;
    v.resolvedCache.set(defKey, resolved);
    return resolved ?? undefined;
  }

  /** Declaration metadata by GlobalDeclId (1..size). */
  getDecl(id: GlobalDeclId): GlobalDeclEntry | undefined {
    const idx = id as number;
    if (idx <= 0 || idx > this.size) return undefined;
    if (this.chunks !== undefined) {
      let flat = this.chunkedEntryCache;
      if (flat !== undefined) {
        const flatHit = flat[idx];
        if (flatHit !== undefined) return flatHit;
      } else {
        flat = new Array<GlobalDeclEntry | undefined>(this.size + 1); // detour-ok: flat O(1) GlobalDeclEntry cache avoiding per-call chunk binary search
        this.chunkedEntryCache = flat;
      }
      const slot = this.findChunkForId(idx);
      if (slot === undefined) return undefined;
      const localIdx = idx - slot.baseId - 1;
      let cache = slot.entries;
      if (cache !== undefined) {
        const hit = cache[localIdx];
        if (hit !== undefined) {
          flat[idx] = hit;
          return hit;
        }
      } else {
        cache = new Array<GlobalDeclEntry | undefined>(slot.chunk.decls.length); // detour-ok: lazy GlobalDeclEntry cache per module chunk
        slot.entries = cache;
      }
      const d = slot.chunk.decls[localIdx]!;
      const entry: GlobalDeclEntry = {
        id: asGlobalDeclId(idx),
        defKey: d.defKey,
        moduleKey: slot.chunk.moduleKey,
        declIndex: d.declIndex,
        declPath: d.declPath,
        name: d.name,
        kind: d.kind,
        localTypeId: d.localTypeId,
        flags: d.flags,
        bodyNode: d.bodyNode,
        ownerId: d.ownerDecl < 0 ? NO_GLOBAL_DECL : asGlobalDeclId(slot.baseId + 1 + d.ownerDecl),
      };
      cache[localIdx] = entry;
      flat[idx] = entry;
      return entry;
    }
    const v = this.view!;
    const cache = v.entryCache;
    const hit = cache[idx];
    if (hit !== undefined) return hit;

    const base = v.declRowsOff + (idx - 1) * DECL_ROW_STRIDE;
    const entry: GlobalDeclEntry = {
      id: asGlobalDeclId(idx),
      defKey: v.strings.get(asStrId(v.words[base]!)) as DefKey,
      moduleKey: v.strings.get(asStrId(v.words[base + 1]!)) as ModuleKey,
      declIndex: v.words[base + 2]!,
      declPath: v.strings.get(asStrId(v.words[base + 3]!)),
      name: v.strings.get(asStrId(v.words[base + 4]!)),
      kind: v.words[base + 5]!,
      localTypeId: asLocalTypeId(v.words[base + 6]!),
      flags: v.words[base + 7]!,
      bodyNode: asNodeId(v.words[base + 8]!),
      ownerId: asGlobalDeclId(v.words[base + 9]!),
    };
    cache[idx] = entry;
    return entry;
  }

  /**
   * DefKey -> GlobalDeclId (value space; a lib class resolves to its std implementation). A public export name is not a
   * declaration key: use resolveExport / publicKey. Class members are found through the class's ownerDecl member table
   * (membersOf / ownMember), not by building a path.
   */
  resolveDef(defKey: DefKey): GlobalDeclId | undefined {
    return this.declaredAs(this.canonicalDefKey(defKey));
  }

  /** Type space: interface DefKey (def of TY_IFACE, a declaration path in this module) → its DECL_IFACE. Same-named value declarations are not here. */
  resolveIface(defKey: DefKey): GlobalDeclId | undefined {
    if (this.chunks !== undefined) {
      const slot = this.chunks.byModule.get(splitDefKey(defKey).moduleKey);
      const idx = slot?.chunk.ifaces.get(defKey);
      return idx === undefined ? undefined : asGlobalDeclId(slot!.baseId + 1 + idx);
    }
    if (this.ifaceByKey === undefined) {
      const map = new Map<DefKey, GlobalDeclId>();
      for (let id = 1; id <= this.size; id++) {
        const d = this.getDecl(asGlobalDeclId(id))!;
        if (d.kind === DECL_IFACE) map.set(d.defKey, d.id);
      }
      this.ifaceByKey = map;
    }
    return this.ifaceByKey.get(defKey);
  }

  resolveAndGet(defKey: DefKey): GlobalDeclEntry | undefined {
    const id = this.resolveDef(defKey);
    return id !== undefined ? this.getDecl(id) : undefined;
  }

  /** Declaration key that export name `exportName` of module `moduleKey` refers to; undefined if it is not an export (or the module has no segment). */
  exportKey(moduleKey: ModuleKey, exportName: string): DefKey | undefined {
    return this.exportTable().get(moduleKey)?.get(exportName);
  }

  /** The names under which the module exports a whole module (`import * as N; export { N }`), each with that module, in lexical order. */
  exportedNamespaces(moduleKey: ModuleKey): ReadonlyArray<readonly [string, ModuleKey]> {
    const out: Array<readonly [string, ModuleKey]> = [];
    for (const [name, target] of this.exportTable().get(moduleKey) ?? []) {
      const { moduleKey: whole, declPath } = splitDefKey(target);
      if (declPath === "") out.push([name, whole]);
    }
    return out.sort((a, b) => compareLex(a[0], b[0]));
  }

  resolveExport(moduleKey: ModuleKey, exportName: string): GlobalDeclId | undefined {
    const target = this.exportKey(moduleKey, exportName);
    return target !== undefined ? this.declaredAs(target) : undefined;
  }

  /** Canonical form of a declaration key: a lib class becomes its std implementation class; others are unchanged. */
  canonicalDefKey(defKey: DefKey): DefKey {
    return this.aliases.get(defKey) ?? defKey;
  }

  /**
   * A `module#name` written from outside the module (import records of TIR, namespace members, macro trigger points) → canonical
   * declaration key. If it is not an export name of that module, it already is a declaration key (ambient global, unloaded module, private declaration named by a macro).
   */
  publicKey(key: DefKey): DefKey {
    const { moduleKey, declPath } = splitDefKey(key);
    return this.canonicalDefKey(this.exportKey(moduleKey, declPath) ?? key);
  }

  /** Key a macro uses to look up a declaration → canonical key: a DefKey names a declaration; only if there is none is it treated as a public name (a macro may write a re-export name of the entry module). */
  authoredKey(key: DefKey): DefKey {
    const canon = this.canonicalDefKey(key);
    return this.declares(canon) ? canon : this.publicKey(key);
  }

  declares(defKey: DefKey): boolean {
    return this.declaredAs(defKey) !== undefined || this.resolveIface(defKey) !== undefined;
  }

  /** Public export names of the module that have a declaration entry, in lexicographic order. */
  moduleExportNames(moduleKey: ModuleKey): readonly string[] {
    const names: string[] = []; // detour-ok: return array for moduleExportNames
    for (const [name, target] of this.exportTable().get(moduleKey) ?? []) if (this.declaredAs(target) !== undefined) names.push(name);
    return names.sort(compareLex);
  }

  exportTable(): DeclNames["exports"] {
    if (this.exportsMemo !== undefined) return this.exportsMemo;
    const v = this.view!;
    const table = new Map<ModuleKey, Map<string, DefKey>>(); // detour-ok: decoded export table of an immutable PSEC_DECLS view
    for (let i = 0; i < v.moduleExportCount; i++) {
      const base = v.moduleExportsOff + i * MOD_EXP_STRIDE;
      const mod = v.strings.get(asStrId(v.words[base]!)) as ModuleKey;
      let names = table.get(mod);
      if (names === undefined) table.set(mod, (names = new Map<string, DefKey>())); // detour-ok: the export table itself, one map per module
      names.set(v.strings.get(asStrId(v.words[base + 1]!)), v.strings.get(asStrId(v.words[base + 2]!)) as DefKey);
    }
    return (this.exportsMemo = table);
  }

  /** Members declared by class classId itself (fields, constructors, methods, accessors, DECL_SUPER; ownerDecl in SEC_DECLS), in declaration order. */
  membersOf(classId: GlobalDeclId): readonly GlobalDeclId[] {
    if (this.chunks !== undefined) {
      const hit = this.membersByOwner?.get(classId);
      if (hit !== undefined) return hit;
      const idx = classId as number;
      if (idx <= 0 || idx > this.size) return [];
      const slot = this.findChunkForId(idx);
      if (slot === undefined) return [];
      const localMembers = slot.chunk.membersByOwnerDecl.get(idx - slot.baseId - 1);
      if (localMembers === undefined) return [];
      const ids: GlobalDeclId[] = [];
      for (let i = 0; i < localMembers.length; i++) ids.push(asGlobalDeclId(slot.baseId + 1 + localMembers[i]!));
      if (this.membersByOwner === undefined) this.membersByOwner = new Map<GlobalDeclId, GlobalDeclId[]>(); // detour-ok: lazy per-class member id cache on GlobalDeclTable
      this.membersByOwner.set(classId, ids);
      return ids;
    }
    if (this.membersByOwner === undefined) {
      const map = new Map<GlobalDeclId, GlobalDeclId[]>();
      for (let id = 1; id <= this.size; id++) {
        const owner = this.getDecl(asGlobalDeclId(id))!.ownerId;
        if (owner === NO_GLOBAL_DECL) continue;
        let list = map.get(owner);
        if (list === undefined) map.set(owner, (list = []));
        list.push(asGlobalDeclId(id));
      }
      this.membersByOwner = map;
    }
    return this.membersByOwner.get(classId) ?? [];
  }

  /**
   * Member declared by class classDef (DefKey, canonicalized first): name `name`, kind in `kinds`, static-ness matching `side`
   * ("any" searches both, instance first). requiredFlags filters first, so a same-named member of the other side does not hide a
   * private declaration. Searches by ownerDecl and structural fields; does not build member paths.
   */
  ownMember(classDef: DefKey, name: string, kinds: readonly number[], side: "instance" | "static" | "any", requiredFlags = 0): GlobalDeclEntry | undefined {
    const cls = this.resolveDef(this.canonicalDefKey(classDef));
    if (cls === undefined) return undefined;
    let fallback: GlobalDeclEntry | undefined;
    for (const id of this.membersOf(cls)) {
      const d = this.getDecl(id)!;
      if (d.name !== name || !kinds.includes(d.kind) || (d.flags & requiredFlags) !== requiredFlags) continue;
      const isStatic = (d.flags & DECL_FLAG_STATIC) !== 0;
      if (side === "any" ? !isStatic : isStatic === (side === "static")) return d;
      if (side === "any" && fallback === undefined) fallback = d;
    }
    return fallback;
  }

  declsOfModule(moduleKey: ModuleKey): readonly GlobalDeclId[] {
    if (this.chunks !== undefined) {
      const slot = this.chunks.byModule.get(moduleKey);
      if (slot === undefined) return [];
      if (slot.ids === undefined) {
        const count = slot.chunk.decls.length;
        const ids: GlobalDeclId[] = [];
        for (let i = 0; i < count; i++) ids.push(asGlobalDeclId(slot.baseId + 1 + i));
        slot.ids = ids;
      }
      return slot.ids;
    }
    if (this.viewIdsByModule === undefined) {
      const v = this.view!;
      this.viewIdsByModule = new Map();
      for (let id = 1; id <= this.size; id++) {
        const mKey = v.strings.get(asStrId(v.words[v.declRowsOff + (id - 1) * DECL_ROW_STRIDE + 1]!)) as ModuleKey;
        const ids = this.viewIdsByModule.get(mKey);
        if (ids === undefined) this.viewIdsByModule.set(mKey, [asGlobalDeclId(id)]);
        else ids.push(asGlobalDeclId(id));
      }
    }
    return this.viewIdsByModule.get(moduleKey) ?? [];
  }

  /** Starting GlobalDeclId offset of an assembled module (0-based; its first decl is baseId + 1). */
  moduleBaseId(moduleKey: ModuleKey): number {
    const slot = this.chunks?.byModule.get(moduleKey);
    if (slot === undefined) throw new Error(`[ICE] moduleBaseId: ${moduleKey} is not an assembled module of this table`);
    return slot.baseId;
  }

  /** True iff both tables give every declaration key the same canonical key. */
  hasSameCanonicalAliases(other: GlobalDeclTable): boolean {
    return sameDefKeyMap(this.aliases, other.aliases);
  }

  /**
   * Final declaration table (built once, after all modules have passed t6): assigns GlobalDeclIds, in the assembly initOrder, to
   * all SEC_DECLS declarations of the HIR segments (including closure bodies, constructors and capture fields made by t3..t6).
   * Public name resolution (canonical aliases, module export tables), entry exports and tests are TIR-stage import/export facts:
   * they come from the assembly `index` and are renumbered by DefKey. `prevDecls` (--watch): unchanged HIR segments reuse their chunks.
   */
  static assembleFinal(
    index: FinalDeclsIndex,
    segments: ReadonlyMap<ModuleKey, ReadableSeg>,
    prevDecls?: GlobalDeclTable,
  ): { readonly decls: GlobalDeclTable; readonly entryExports: readonly GlobalDeclId[]; readonly testCases: readonly TestCaseEntry[] } {
    const prev = index.decls;
    const chunks = chunkModules(index.initOrder, segments, prevDecls?.chunks?.byModule);
    const decls = new GlobalDeclTable(chunks.totalSize, chunks, undefined, prev.aliases, prev.exportTable());

    const entryExports: GlobalDeclId[] = [];
    for (const id of index.entryExports) {
      const e = prev.getDecl(id);
      const next = e && decls.declaredAs(e.defKey);
      if (next !== undefined) entryExports.push(next);
    }
    const testCases: TestCaseEntry[] = [];
    for (const tc of index.testCases) {
      const next = decls.declaredAs(tc.defKey);
      if (next !== undefined) testCases.push({ ...tc, declId: next });
    }
    return { decls, entryExports, testCases };
  }

  /** Encodes GlobalDeclTable + entryExports + testCases as a flat Int32Array for SharedArrayBuffer packing. */
  encodeWords(
    interner: StringInternerPort,
    entryExports: readonly GlobalDeclId[],
    testCases: readonly TestCaseEntry[],
  ): Int32Array {
    const declCount = this.size;
    const resolved = new Map<string, number>(); // detour-ok: value-space keys of this table, sorted into the wire rows below
    for (let id = 1; id <= declCount; id++) {
      const d = this.getDecl(asGlobalDeclId(id))!;
      if (d.kind !== DECL_IFACE) resolved.set(d.defKey, id);
    }
    const resolvedList = [...resolved].sort((a, b) => compareLex(a[0], b[0]));
    const aliasList = [...this.aliases].sort((a, b) => compareLex(a[0], b[0]));
    const modExpList: Array<readonly [string, string, string]> = [];
    for (const [mod, names] of this.exportTable()) for (const [name, target] of names) modExpList.push([mod, name, target]);
    modExpList.sort((a, b) => compareLex(a[0], b[0]) || compareLex(a[1], b[1]));

    const totalWords =
      6 +
      declCount * DECL_ROW_STRIDE +
      entryExports.length +
      testCases.length * TEST_ROW_STRIDE +
      resolvedList.length * PAIR_STRIDE +
      aliasList.length * PAIR_STRIDE +
      modExpList.length * MOD_EXP_STRIDE;

    const out = new Int32Array(totalWords);
    out[0] = declCount;
    out[1] = entryExports.length;
    out[2] = testCases.length;
    out[3] = resolvedList.length;
    out[4] = aliasList.length;
    out[5] = modExpList.length;

    let pos = 6;
    for (let id = 1; id <= declCount; id++) {
      const d = this.getDecl(asGlobalDeclId(id))!;
      out[pos++] = interner.intern(d.defKey) as number;
      out[pos++] = interner.intern(d.moduleKey) as number;
      out[pos++] = d.declIndex;
      out[pos++] = interner.intern(d.declPath) as number;
      out[pos++] = interner.intern(d.name) as number;
      out[pos++] = d.kind;
      out[pos++] = d.localTypeId as number;
      out[pos++] = d.flags;
      out[pos++] = d.bodyNode as number;
      out[pos++] = d.ownerId as number;
    }

    for (let i = 0; i < entryExports.length; i++) {
      out[pos++] = entryExports[i]! as number;
    }

    for (let i = 0; i < testCases.length; i++) {
      const tc = testCases[i]!;
      out[pos++] = interner.intern(tc.moduleKey) as number;
      out[pos++] = interner.intern(tc.name) as number;
      out[pos++] = tc.declId as number;
      out[pos++] = interner.intern(tc.defKey) as number;
    }

    for (let i = 0; i < resolvedList.length; i++) {
      const pair = resolvedList[i]!;
      out[pos++] = interner.intern(pair[0]) as number;
      out[pos++] = pair[1];
    }

    for (let i = 0; i < aliasList.length; i++) {
      const pair = aliasList[i]!;
      out[pos++] = interner.intern(pair[0]) as number;
      out[pos++] = interner.intern(pair[1]) as number;
    }

    for (let i = 0; i < modExpList.length; i++) {
      const triple = modExpList[i]!;
      out[pos++] = interner.intern(triple[0]) as number;
      out[pos++] = interner.intern(triple[1]) as number;
      out[pos++] = interner.intern(triple[2]) as number;
    }

    return out;
  }
}

// ---- 5. Re-export chain resolver (export { x as y } from, export * from, diamonds, ambiguity rejection, cycle protection) ----

interface DirectExportBinding {
  readonly flags: number;
  readonly targetMod: ModuleKey;
  /** The declaration path in `targetMod`; for a re-export, a public export name of `targetMod`. */
  readonly targetName: string;
  readonly isLocalTerminal: boolean;
}

/** What the export lookup reads of one module; `source` is the segment it was read from. */
export interface ModuleExportSummary {
  readonly source: ReadableSeg;
  readonly directByName: ReadonlyMap<string, DirectExportBinding>;
  readonly starTargets: readonly ModuleKey[];
}

type ExportResolution = DefKey | "not_found" | "ambiguous";

function isWildcardStarExport(exp: ExportRecord): boolean {
  if ((exp.flags & EXP_STAR) === 0) return false;
  return exp.exportName === "" || exp.exportName === "*";
}

function summarizeExports(mod: ModuleKey, seg: ReadableSeg): ModuleExportSummary {
  const directByName = new Map<string, DirectExportBinding>(); // detour-ok: one module, dropped once its export rows are written
  const starTargets = new Set<ModuleKey>(); // detour-ok: the same module, duplicate export stars

  for (let i = 0; i < seg.exportCount; i++) {
    const { exportName, flags, targetDef, reexportModule } = seg.getExport(i);
    const imp = isImportDefRef(targetDef) ? seg.getImport(defRefIndex(targetDef)) : undefined;
    if (isWildcardStarExport(seg.getExport(i))) {
      const targetMod = reexportModule ?? imp?.moduleKey;
      if (targetMod !== undefined && targetMod !== mod) starTargets.add(targetMod);
      continue;
    }
    if (exportName === "") continue;
    if (imp !== undefined) {
      directByName.set(exportName, { flags, targetMod: imp.moduleKey, targetName: imp.declPath, isLocalTerminal: false });
    } else if (isLocalDefRef(targetDef)) {
      directByName.set(exportName, { flags, targetMod: mod, targetName: seg.getDecl(defRefIndex(targetDef)).declPath, isLocalTerminal: true });
    } else {
      // targetDef === NO_DEF: with reexportModule it is a same-name re-export `export { x } from "./other"`; without it, a type-only export of this module.
      const targetMod = reexportModule ?? mod;
      directByName.set(exportName, { flags, targetMod, targetName: exportName, isLocalTerminal: targetMod === mod });
    }
  }
  return { source: seg, directByName, starTargets: [...starTargets] };
}

function sameSummary(a: ModuleExportSummary, b: ModuleExportSummary): boolean {
  return a.directByName.size === b.directByName.size && a.starTargets.length === b.starTargets.length &&
    a.starTargets.every((m, i) => m === b.starTargets[i]) &&
    [...a.directByName].every(([name, x]) => {
      const y = b.directByName.get(name);
      return y !== undefined && x.flags === y.flags && x.targetMod === y.targetMod && x.targetName === y.targetName && x.isLocalTerminal === y.isLocalTerminal;
    });
}

/**
 * Every module's public names. A module's names are read from its own summary and from those of the modules it re-exports from, and
 * so on: `prev` gives the names of a module none of whose summaries says anything new (a module that came or went is one that does).
 */
function exportTableOf(summaries: ReadonlyMap<ModuleKey, ModuleExportSummary>, prev: PreviousDecls | undefined): DeclNames["exports"] {
  const stale = prev === undefined ? undefined : staleExports(summaries, prev.exportSummaries);
  const old = prev?.decls.exportTable();
  if (stale?.size === 0) return old!;
  const exports = new Map<ModuleKey, ReadonlyMap<string, DefKey>>(); // detour-ok: the program's export table, immutable once built
  for (const mod of summaries.keys()) {
    const kept = stale === undefined || stale.has(mod) ? undefined : old!.get(mod);
    if (kept !== undefined) {
      exports.set(mod, kept);
      continue;
    }
    const names = new Map<string, DefKey>(); // detour-ok: one module of the export table
    for (const name of collectCandidateExportNames(mod, summaries)) {
      const target = resolveExportRecursive(mod, name, summaries, new Set<string>()); // detour-ok: the modules one lookup has asked
      if (target !== "not_found" && target !== "ambiguous") names.set(name, target);
    }
    exports.set(mod, names);
  }
  return exports;
}

/** The modules whose summary is not the one in `old`, or that re-export from one, directly or not. */
function staleExports(summaries: ReadonlyMap<ModuleKey, ModuleExportSummary>, old: ReadonlyMap<ModuleKey, ModuleExportSummary>): Set<ModuleKey> {
  const stale = new Set<ModuleKey>(); // detour-ok: the worklist of this comparison
  for (const [mod, s] of summaries) {
    const o = old.get(mod);
    if (o !== s && (o === undefined || !sameSummary(s, o))) stale.add(mod);
  }
  for (const mod of old.keys()) if (!summaries.has(mod)) stale.add(mod);
  if (stale.size === 0) return stale;
  const users = new Map<ModuleKey, ModuleKey[]>(); // detour-ok: the re-export edges of this comparison, turned round
  const use = (from: ModuleKey, to: ModuleKey): void => {
    const list = users.get(to);
    if (list === undefined) users.set(to, [from]); else list.push(from);
  };
  for (const [mod, s] of summaries) {
    for (const to of s.starTargets) use(mod, to);
    for (const d of s.directByName.values()) if (!d.isLocalTerminal) use(mod, d.targetMod);
  }
  for (const mod of stale) for (const user of users.get(mod) ?? []) stale.add(user);
  return stale;
}

/**
 * Standard ESM ResolveExport graph walk (explicit exports first, export * excludes default, diamonds to one source merge,
 * conflicting sources are rejected, cycle protection). A declaration the module does not export does not count (ESM: it neither hides nor enters export *).
 * `visited` spans the whole lookup, as ES ResolveExport has it: what a module gave once adds nothing the second time.
 */
function resolveExportRecursive(
  mod: ModuleKey,
  exportName: string,
  summaries: ReadonlyMap<ModuleKey, ModuleExportSummary>,
  visited: Set<string>,
): ExportResolution {
  const summary = summaries.get(mod);
  // Reference to a declaration in an unloaded module: keep itself as the canonical target.
  if (summary === undefined) return makeDefKey(mod, exportName);
  const visitKey = `${mod}#${exportName}`;
  if (visited.has(visitKey)) return "not_found";

  const direct = summary.directByName.get(exportName);
  if (direct?.isLocalTerminal === true) return makeDefKey(direct.targetMod, direct.targetName);
  let result: ExportResolution = "not_found";
  visited.add(visitKey);
  if (direct !== undefined) {
    // `import * as N; export { N }` names a whole module: its key has no declaration path
    result = direct.targetName === "" && (direct.flags & EXP_TYPE_ONLY) !== 0 ? "not_found" : direct.targetName === "" ? makeDefKey(direct.targetMod, "") : resolveExportRecursive(direct.targetMod, direct.targetName, summaries, visited);
  } else if (exportName !== "default") {
    for (const targetMod of summary.starTargets) {
      const sub = resolveExportRecursive(targetMod, exportName, summaries, visited);
      if (sub === "not_found" || sub === result) continue;
      // Two sources expose the same name through export * for different declarations: rejected as ambiguous, as in ESM.
      if (sub === "ambiguous" || result !== "not_found") {
        result = "ambiguous";
        break;
      }
      result = sub;
    }
  }
  return result;
}

function collectCandidateExportNames(
  mod: ModuleKey,
  summaries: ReadonlyMap<ModuleKey, ModuleExportSummary>,
): Set<string> {
  const names = new Set<string>();
  const visitedMods = new Set<ModuleKey>();
  const queue: ModuleKey[] = [mod];
  visitedMods.add(mod);

  while (queue.length > 0) {
    const cur = queue.pop()!;
    const sum = summaries.get(cur);
    if (sum === undefined) continue;
    for (const expName of sum.directByName.keys()) {
      if (cur === mod || expName !== "default") {
        names.add(expName);
      }
    }
    for (let i = 0; i < sum.starTargets.length; i++) {
      const nextMod = sum.starTargets[i]!;
      if (!visitedMods.has(nextMod)) {
        visitedMods.add(nextMod);
        queue.push(nextMod);
      }
    }
  }
  return names;
}

// ---- 6. Entry export and test case collection ----

function collectEntryModules(
  codeEdges: ReadonlyMap<ModuleKey, readonly ModuleKey[]>,
  opts: AssembleDeclsOptions | undefined,
): ModuleKey[] {
  if (opts?.entryModules !== undefined && opts.entryModules.length > 0) {
    return opts.entryModules.slice();
  }
  if (opts?.entryModule !== undefined) {
    return [opts.entryModule];
  }
  if (codeEdges.size <= 1) return [...codeEdges.keys()];

  // Without an explicit entryModule, use the unique root (no incoming edge) of the code graph if there is one.
  const imported = new Set<ModuleKey>();
  for (const deps of codeEdges.values()) {
    for (let i = 0; i < deps.length; i++) imported.add(deps[i]!);
  }
  const roots = [...codeEdges.keys()].filter((m) => !imported.has(m) && !isDtsModuleKey(m));
  return roots.length === 1 ? roots : [];
}

function collectEntryExports(
  entryMods: readonly ModuleKey[],
  segMap: ReadonlyMap<ModuleKey, ReadableSeg>,
  summaries: ReadonlyMap<ModuleKey, ModuleExportSummary>,
  decls: GlobalDeclTable,
): GlobalDeclId[] {
  const namedPairs: Array<{ readonly name: string; readonly id: GlobalDeclId }> = [];

  for (let m = 0; m < entryMods.length; m++) {
    const mod = entryMods[m]!;
    if (!segMap.has(mod)) continue;
    const directMap = summaries.get(mod)?.directByName;

    for (const expName of decls.moduleExportNames(mod)) {
      const direct = directMap?.get(expName);
      if (direct !== undefined && (direct.flags & EXP_TYPE_ONLY) !== 0) continue;
      namedPairs.push({ name: expName, id: decls.resolveExport(mod, expName)! });
    }
  }

  // `main` first, then by export name in lexicographic order; deduplicate by GlobalDeclId.
  namedPairs.sort((a, b) => {
    const aMain = a.name === "main";
    const bMain = b.name === "main";
    if (aMain !== bMain) return aMain ? -1 : 1;
    return compareLex(a.name, b.name);
  });

  const result: GlobalDeclId[] = [];
  const seen = new Set<GlobalDeclId>();
  for (let i = 0; i < namedPairs.length; i++) {
    const id = namedPairs[i]!.id;
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function isKnownTestCalleeKey(key: string): boolean {
  return key === "std:test#test" || key === "std:test.ts#test" || key === "lith:test#test";
}

function collectTestCases(
  initOrder: readonly ModuleKey[],
  segMap: ReadonlyMap<ModuleKey, ReadableSeg>,
  decls: GlobalDeclTable,
  opts: AssembleDeclsOptions | undefined,
): TestCaseEntry[] {
  let allowedMods: Set<ModuleKey> | undefined;
  if (opts?.testModules !== undefined) {
    allowedMods = Array.isArray(opts.testModules)
      ? new Set<ModuleKey>(opts.testModules as readonly ModuleKey[])
      : new Set<ModuleKey>(opts.testModules as ReadonlySet<ModuleKey>);
  }

  const out: TestCaseEntry[] = [];
  const seenDecl = new Set<GlobalDeclId>();

  for (let m = 0; m < initOrder.length; m++) {
    const mod = initOrder[m]!;
    if (allowedMods !== undefined && !allowedMods.has(mod)) continue;
    const seg = segMap.get(mod)!;
    const written = (ref: DefRef): DefKey => {
      const key = seg.resolveDefKey(ref);
      return isImportDefRef(ref) ? decls.publicKey(key) : key;
    };

    // std:test#test("name", fn) registrations among the top-level roots.
    for (let r = 0; r < seg.roots.length; r++) {
      const rootId = asNodeId(seg.roots[r]!);
      if (!seg.is(rootId, HK_EXPR_STMT)) continue;
      const callId = asNodeId(seg.slotA(rootId));
      if (!seg.is(callId, TK_CALL) || readCallArgCount(seg, callId) < 2) continue;

      const calleeNode = asNodeId(seg.slotA(callId));
      // TK_IDENT -> bind -> the DefRef it names
      const refOf = (node: NodeId): number => {
        if (!seg.is(node, TK_IDENT)) return 0;
        const bindIdx = seg.slotA(node);
        if (bindIdx <= 0 || bindIdx > seg.bindCount) return 0;
        const bind = seg.getBind(asBindingId(bindIdx));
        const kind = bind.kindAndFlags & 0xff;
        return kind === BIND_FUNC || kind === BIND_IMPORT ? bind.ownerOrDef : 0;
      };
      const calleeBound = refOf(calleeNode);
      if (calleeBound <= 0) continue;
      const calleeRef = asDefRef(calleeBound);
      const calleeCanon = written(calleeRef);
      if (!isKnownTestCalleeKey(calleeCanon)) continue;

      const titleArg = readCallArgAt(seg, callId, 0);
      const fnArg = readCallArgAt(seg, callId, 1);
      if (!seg.is(titleArg, HK_LIT_STR)) continue;
      const title = seg.strings.get(asStrId(seg.slotA(titleArg)));
      const fnDefRaw = seg.is(fnArg, TK_ARROW_FN) || seg.is(fnArg, TK_FN_EXPR) ? seg.slotA(fnArg) : refOf(fnArg);
      if (fnDefRaw <= 0) continue;
      const fnDeclId = decls.resolveDef(written(asDefRef(fnDefRaw)));
      if (fnDeclId !== undefined && !seenDecl.has(fnDeclId)) {
        const entry = decls.getDecl(fnDeclId)!;
        seenDecl.add(fnDeclId);
        out.push({
          moduleKey: mod,
          name: title,
          declId: fnDeclId,
          defKey: entry.defKey,
        });
      }
    }
  }

  return out;
}

// ---- 7. Top-level entry: assembleDecls ----

export function assembleDecls(
  segments: ReadonlyMap<ModuleKey, ReadableSeg> | readonly ReadableSeg[],
  opts?: AssembleDeclsOptions,
  prev?: PreviousDecls,
): AssembleDeclsResult {
  const segMap = normalizeSegmentMap(segments);
  const { evalEdges, initOrder, entryMods, entryModules, entryInitOrders } = computeModuleOrders(segMap, opts, prev);

  // Exports are a source fact: when reassembling from HIR the TIR segments are read too (HIR import records point at declarations, not export names).
  const exportSummaries = new Map<ModuleKey, ModuleExportSummary>(); // detour-ok: the summaries export stars resolve through; the next round takes over those of unchanged segments
  for (const mod of initOrder) {
    const source = opts?.evalSources?.get(mod) ?? segMap.get(mod)!;
    const old = prev?.exportSummaries.get(mod);
    exportSummaries.set(mod, old?.source === source ? old : summarizeExports(mod, source));
  }
  const exports = exportTableOf(exportSummaries, prev);

  const decls = GlobalDeclTable.assembleIndex(initOrder, segMap, exports, opts?.libClassImpls, prev?.decls);
  const entryExports = collectEntryExports(entryMods, segMap, exportSummaries, decls);
  const testCases = collectTestCases(initOrder, segMap, decls, opts);
  return { evalEdges, exportSummaries, initOrder, entryModules, entryInitOrders, decls, entryExports, testCases };
}
