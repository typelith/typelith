import { compareLex } from "../../hir/ids.ts";
// @typelith/compiler/fe assemble step 3: ProgramTypePool, the cross-module type merge pool.
// Merges anonymous structural types and isomorphic recursive cycles by bisimulation partition refinement with Int32Array
// integer hash buckets; nominal types are identified by the canonical DefKey from GlobalDeclTable; extendFromBase interns
// --watch increments in O(types of dirty modules); a zero-copy lazy view over SharedArrayBuffer is supported.
// No host built-in modules, no enum syntax, no constructor parameter properties, no mutable module state.

import {
  asLocalTypeId, asProgramTypeId, asStrId,
  type DefKey, type LocalTypeId, type ModuleKey, type ProgramTypeId,
} from "../../hir/ids.ts";
import { IntVec, IntTupleInterner, LocalStringTable, sortAndDedupIntVec } from "../../hir/types/int-tuples.ts";
import { stronglyConnected } from "../../hir/shared/scc.ts";
import type { ReadableSeg, ReadonlyStringTable } from "../../hir/tree/segment.ts";
import { writeTypeStructure, remapTypeEntryIds, readTypeEntryWords, writeTypeEntryWords } from "../../hir/wire/type-wire.ts";
import {
  TY_CLASS, TY_ENUM, TY_IFACE, TY_INTERSECTION, TY_NEVER, TY_POLY_THIS, TY_TPARAM, TY_UNION,
  type StringInternerPort, type TypeEntry,
} from "../../hir/types/types.ts";
import { NO_PROGRAM_TYPE } from "./classes.ts";
import { normalizeSegmentMap, type GlobalDeclTable } from "./decls.ts";

// ---- 3. Shallow signature, subtype edges and remapping of type nodes ----

export function canonicalizeNominalInEntry<Id extends number>(
  entry: TypeEntry<Id>,
  canonDef: (def: DefKey) => DefKey,
): TypeEntry<Id> {
  switch (entry.tag) {
    case TY_POLY_THIS: {
      const owner = canonDef(entry.owner);
      return owner === entry.owner ? entry : { tag: TY_POLY_THIS, owner };
    }
    case TY_CLASS:
    case TY_IFACE: {
      const def = canonDef(entry.def);
      return def === entry.def ? entry : { ...entry, def };
    }
    case TY_TPARAM: {
      const sep = entry.owner.indexOf("$");
      const base = sep < 0 ? entry.owner : (entry.owner.slice(0, sep) as DefKey);
      const canon = canonDef(base);
      const owner = (sep < 0 ? canon : `${canon}${entry.owner.slice(sep)}`) as DefKey;
      return owner === entry.owner ? entry : { ...entry, owner };
    }
    case TY_ENUM: {
      const def = canonDef(entry.def);
      return def === entry.def ? entry : { ...entry, def };
    }
    default:
      return entry;
  }
}

function decomposeTypeEntry<Id extends number>(
  entry: TypeEntry<Id>, strings: LocalStringTable, mapChild: (id: Id) => number, words: IntVec, children: IntVec,
): boolean {
  words.clear();
  children.clear();
  writeTypeStructure({ words, child: id => children.push(mapChild(id)), internStr: text => strings.intern(text), unorderedSets: true }, entry);
  return entry.tag === TY_UNION || entry.tag === TY_INTERSECTION;
}

function buildRawTypeGraph(
  segments: ReadonlyMap<ModuleKey, ReadableSeg>, order: readonly ModuleKey[], canon: (def: DefKey) => DefKey,
  strTbl = new LocalStringTable(), shared?: IntTupleInterner,
) {
  const entries: (TypeEntry<LocalTypeId> | undefined)[] = [undefined];
  const modules = order.map(mod => {
    const table = segments.get(mod)!.types;
    const startRaw = entries.length - 1;
    for (let id = 1; id <= table.size; id++) entries.push(canonicalizeNominalInEntry(table.getType(asLocalTypeId(id))!, canon));
    return { mod, startRaw, size: table.size };
  });
  const count = entries.length - 1;
  const shallowInterner = shared ?? new IntTupleInterner(Math.max(16, count));
  const classes = new Int32Array(count + 1), bases = new Int32Array(count + 1);
  const offsets = new Int32Array(count + 2), edges = new IntVec(count * 2 + 8), sets = new Uint8Array(count + 1);
  const words = new IntVec(24), children = new IntVec(16);
  for (const { startRaw, size } of modules) {
    const map = (id: LocalTypeId) => id === 0 ? 0 : startRaw + id;
    for (let u = startRaw + 1; u <= startRaw + size; u++) {
      bases[u] = startRaw;
      sets[u] = decomposeTypeEntry(entries[u]!, strTbl, map, words, children) ? 1 : 0;
      classes[u] = shallowInterner.intern(words.buf, 0, words.len);
      offsets[u] = edges.len;
      for (let k = 0; k < children.len; k++) edges.push(children.buf[k]!);
    }
  }
  offsets[count + 1] = edges.len;
  return { modules, entries, count, bases, classes, sets, offsets, edges, strTbl, shallowInterner };
}

// ---- 4. Bisimulation partition refinement over Int32Array ----

/**
 * Partition refinement on a flat directed type graph (1..nodeCount):
 * - round 0 blocks by the shallow signature initialClass[u];
 * - round r >= 1 builds for each node u the integer tuple [cls[u], childCls_0, ...] and hashes it with IntTupleInterner to a new class;
 *   cls[u] is the first item, so round r strictly refines round r-1, |π_r| never decreases, and |π_r| === |π_{r-1}| is the coarsest bisimulation.
 */
function runBisimulationRefinement(
  nodeCount: number,
  initialClass: Int32Array,
  initialClassCount: number,
  edgeOffsets: Int32Array,
  edgeTargets: Int32Array,
  isSetNode: Uint8Array,
): Int32Array {
  if (nodeCount === 0) return new Int32Array(1);

  const cls = new Int32Array(initialClass);
  const head = new Int32Array(nodeCount + 1);
  const next = new Int32Array(nodeCount + 1);
  const incoming = new Int32Array(nodeCount + 1);
  const parent = new Int32Array(edgeOffsets[nodeCount + 1]! + 1);
  const link = new Int32Array(parent.length);
  for (let u = nodeCount; u > 0; u--) {
    const c = cls[u]!;
    next[u] = head[c]!;
    head[c] = u;
    for (let k = edgeOffsets[u]!; k < edgeOffsets[u + 1]!; k++) {
      const v = edgeTargets[k]!;
      if (v <= 0) continue;
      parent[k + 1] = u;
      link[k + 1] = incoming[v]!;
      incoming[v] = k + 1;
    }
  }

  const roundInterner = new IntTupleInterner(nodeCount);
  const sigScratch = new IntVec(32);
  const setScratch = new IntVec(16);
  const assigned = new Int32Array(nodeCount + 1);
  const targetClass = new Int32Array(nodeCount + 1);
  const queued = new Uint8Array(nodeCount + 1);
  const pending: number[] = []; // detour-ok: local queue of partitions requiring refinement
  const enqueue = (c: number): void => {
    if (!queued[c] && next[head[c]!] !== 0) {
      pending.push(c);
      queued[c] = 1;
    }
  };
  let count = initialClassCount;
  for (let c = 1; c <= count; c++) enqueue(c);
  while (pending.length > 0) {
    roundInterner.reset();
    const batch = pending.splice(0);
    const moved: number[] = []; // detour-ok: changed node ids for this simultaneous split only
    for (const c of batch) {
      queued[c] = 0;
      for (let u = head[c]!; u !== 0; u = next[u]!) {
        const eStart = edgeOffsets[u]!;
        const eEnd = edgeOffsets[u + 1]!;
        const eLen = eEnd - eStart;

        sigScratch.clear();
        sigScratch.push(cls[u]!);

        if (eLen > 0) {
          if (isSetNode[u] !== 0) {
            setScratch.clear();
            for (let k = eStart; k < eEnd; k++) {
              const target = edgeTargets[k]!;
              setScratch.push(target > 0 ? cls[target]! : 0);
            }
            sortAndDedupIntVec(setScratch);
            for (let k = 0; k < setScratch.len; k++) {
              sigScratch.push(setScratch.buf[k]!);
            }
          } else {
            for (let k = eStart; k < eEnd; k++) {
              const target = edgeTargets[k]!;
              sigScratch.push(target > 0 ? cls[target]! : 0);
            }
          }
        }

        const before = roundInterner.size;
        const signature = roundInterner.intern(sigScratch.buf, 0, sigScratch.len);
        if (signature > before) targetClass[signature] = u === head[c] ? c : ++count;
        assigned[u] = targetClass[signature]!;
      }
    }
    // Apply the splits simultaneously, including self edges. Only predecessors
    // of a node whose class changed can see a different signature next round.
    for (const c of batch) {
      let u = head[c]!;
      head[c] = 0;
      while (u !== 0) {
        const successor = next[u]!;
        const dest = assigned[u]!;
        if (dest !== c) moved.push(u);
        cls[u] = dest;
        next[u] = head[dest]!;
        head[dest] = u;
        u = successor;
      }
    }
    for (const u of moved) {
      for (let k = incoming[u]!; k !== 0; k = link[k]!) enqueue(cls[parent[k]!]!);
    }
  }
  return cls;
}

// ---- 5. Incremental intern index and ProgramTypePool (word layout of one type entry is in hir/wire/type-wire.ts) ----

interface StructuralTypeIndex {
  readonly strTbl: LocalStringTable;
  readonly shallowInterner: IntTupleInterner;
  /** Maps [shallowCls, gChild_0, ...] to internal slot 1..K, which slotToGlobalId maps to the ProgramTypeId */
  readonly structInterner: IntTupleInterner;
  readonly slotToGlobalId: number[]; // 1-based slot -> ProgramTypeId
  /** Indexes only ProgramTypeIds on recursive cycles (bucketed by shallowCls), to fetch candidates in O(1) when a dirty segment has cycles */
  readonly cyclicByShallowCls: Map<number, ProgramTypeId[]>;
}

/** The structural key of one global entry: `key` = [shallow class, children…] (a set's children sorted), `children` = its tail. */
function structuralKey(
  entry: TypeEntry<ProgramTypeId>, strTbl: LocalStringTable, shallowInterner: IntTupleInterner, shallow: IntVec, children: IntVec, key: IntVec,
): number {
  const isSet = decomposeTypeEntry(entry, strTbl, (c) => c as number, shallow, children);
  const cls = shallowInterner.intern(shallow.buf, 0, shallow.len);
  if (isSet) sortAndDedupIntVec(children);
  key.clear();
  key.push(cls);
  for (let k = 0; k < children.len; k++) key.push(children.buf[k]!);
  return cls;
}

/** Files `gid` under `key`. The first representative of a structure stays: nothing filed later may take its place. */
function fileStructure(interner: IntTupleInterner, slotToGid: number[], key: IntVec, gid: number): void {
  const slot = interner.intern(key.buf, 0, key.len);
  while (slotToGid.length <= slot) slotToGid.push(0);
  if (slotToGid[slot] === 0) slotToGid[slot] = gid;
}

function buildStructuralTypeIndex(
  size: number, get: (id: ProgramTypeId) => TypeEntry<ProgramTypeId>,
  strTbl = new LocalStringTable(), shallowInterner = new IntTupleInterner(Math.max(16, size)),
): StructuralTypeIndex {
  const structInterner = new IntTupleInterner(Math.max(16, size));
  const slotToGlobalId: number[] = [0];
  const cyclicByShallowCls = new Map<number, ProgramTypeId[]>();

  const shallowVec = new IntVec(24);
  const childVec = new IntVec(16);
  const sigVec = new IntVec(24);

  const edgeOffsets = new Int32Array(size + 2);
  const allEdges = new IntVec(size * 2 + 8);
  const shallowClsByGid = new Int32Array(size + 1);

  for (let gid = 1; gid <= size; gid++) {
    shallowClsByGid[gid] = structuralKey(get(asProgramTypeId(gid))!, strTbl, shallowInterner, shallowVec, childVec, sigVec);
    edgeOffsets[gid] = allEdges.len;
    for (let k = 0; k < childVec.len; k++) allEdges.push(childVec.buf[k]!);
    fileStructure(structInterner, slotToGlobalId, sigVec, gid);
  }
  edgeOffsets[size + 1] = allEdges.len;

  const { inCycle } = stronglyConnected(size, edgeOffsets, allEdges.buf);
  for (let gid = 1; gid <= size; gid++) {
    if (inCycle[gid] !== 0) {
      const sc = shallowClsByGid[gid]!;
      let list = cyclicByShallowCls.get(sc);
      if (list === undefined) {
        list = [];
        cyclicByShallowCls.set(sc, list);
      }
      list.push(asProgramTypeId(gid));
    }
  }

  return { strTbl, shallowInterner, structInterner, slotToGlobalId, cyclicByShallowCls };
}

interface TypesBackingView {
  readonly strings: ReadonlyStringTable;
  readonly typesWords: Int32Array;
  readonly typeCount: number;
  readonly offsetsStart: number; // length = typeCount + 1
  readonly payloadStart: number;
  readonly modMapsWords: Int32Array;
  readonly modCount: number;
  readonly modDirStart: number;  // stride 3: [modStrId, mapOff, mapLen]
  readonly modPoolStart: number;
}

const MOD_DIR_STRIDE = 3;

export class ProgramTypePool {
  readonly size: number;
  /** Base pool of an incremental build (from extendFromBase; references the unchanged 1..rootBase.size zero-copy) */
  private readonly rootBase: ProgramTypePool | undefined;
  /** rootBase === undefined: entries 1..size (index 0 is a placeholder); otherwise only the added suffix (rootBase.size + 1 .. size) */
  private readonly ownEntries: readonly (TypeEntry<ProgramTypeId> | undefined)[];
  private readonly memMaps: ReadonlyMap<ModuleKey, Int32Array> | undefined;
  private readonly view: TypesBackingView | undefined;
  private readonly viewEntryCache: (TypeEntry<ProgramTypeId> | undefined)[] | undefined;
  private viewModMapsCache: Map<ModuleKey, Int32Array | null> | undefined;
  private lookupIdx: StructuralTypeIndex | undefined;

  private constructor(
    size: number,
    rootBase: ProgramTypePool | undefined,
    ownEntries: readonly (TypeEntry<ProgramTypeId> | undefined)[],
    memMaps: ReadonlyMap<ModuleKey, Int32Array> | undefined,
    view: TypesBackingView | undefined,
    lookupIdx: StructuralTypeIndex | undefined,
  ) {
    this.size = size;
    this.rootBase = rootBase;
    this.ownEntries = ownEntries;
    this.memMaps = memMaps;
    this.view = view;
    this.lookupIdx = lookupIdx;
    this.viewEntryCache = view !== undefined ? new Array<TypeEntry<ProgramTypeId> | undefined>(size + 1) : undefined;
    this.viewModMapsCache = undefined;
  }

  /** O(1) global type entry lookup (satisfies TypeContext<ProgramTypeId>.getType) */
  getType(id: ProgramTypeId): TypeEntry<ProgramTypeId> | undefined {
    const idx = id as number;
    if (idx <= 0 || idx > this.size) return undefined;

    if (this.rootBase !== undefined) {
      if (idx <= this.rootBase.size) {
        return this.rootBase.getType(id);
      }
      return this.ownEntries[idx - this.rootBase.size - 1];
    }

    if (this.view !== undefined) {
      const cache = this.viewEntryCache!;
      const hit = cache[idx];
      if (hit !== undefined) return hit;
      const v = this.view;
      const wordOff = v.typesWords[v.offsetsStart + (idx - 1)]!;
      const decoded = readTypeEntryWords<ProgramTypeId>(v.typesWords, { pos: v.payloadStart + wordOff }, (id) => v.strings.get(id));
      cache[idx] = decoded;
      return decoded;
    }

    return this.ownEntries[idx];
  }

  /** O(1) mapping of a module's LocalTypeId to the merged ProgramTypeId */
  toGlobalType(mod: ModuleKey, localId: LocalTypeId): ProgramTypeId {
    const lid = localId as number;
    if (lid <= 0) return NO_PROGRAM_TYPE;
    const arr = this.localToGlobalMapOf(mod);
    if (arr === undefined || lid >= arr.length) return NO_PROGRAM_TYPE;
    return asProgramTypeId(arr[lid]!);
  }

  /** O(1) localToGlobal Int32Array of a module (a zero-copy subarray view in SharedArrayBuffer mode) */
  localToGlobalMapOf(mod: ModuleKey): Int32Array | undefined {
    if (this.memMaps !== undefined) {
      return this.memMaps.get(mod);
    }
    let cache = this.viewModMapsCache;
    if (cache !== undefined) {
      const hit = cache.get(mod);
      if (hit !== undefined) return hit ?? undefined;
    } else {
      cache = new Map<ModuleKey, Int32Array | null>(); // detour-ok: lazy O(1) module type-map subarray cache on immutable PSEC_MOD_TYPE_MAPS view
      this.viewModMapsCache = cache;
    }
    const v = this.view!;
    let lo = 0;
    let hi = v.modCount - 1;
    let found: Int32Array | null = null;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const base = v.modDirStart + mid * MOD_DIR_STRIDE;
      const mKey = v.strings.get(asStrId(v.modMapsWords[base]!));
      if (mKey === mod) {
        const off = v.modPoolStart + v.modMapsWords[base + 1]!;
        const len = v.modMapsWords[base + 2]!;
        found = v.modMapsWords.subarray(off, off + len);
        break;
      }
      if (mKey < mod) lo = mid + 1;
      else hi = mid - 1;
    }
    cache.set(mod, found);
    return found ?? undefined;
  }

  moduleKeys(): readonly ModuleKey[] {
    if (this.memMaps !== undefined) {
      return Array.from(this.memMaps.keys());
    }
    const v = this.view!;
    const out: ModuleKey[] = new Array<ModuleKey>(v.modCount);
    for (let i = 0; i < v.modCount; i++) {
      const base = v.modDirStart + i * MOD_DIR_STRIDE;
      out[i] = v.strings.get(asStrId(v.modMapsWords[base]!)) as ModuleKey;
    }
    return out;
  }

  private ensureLookupIndex(): StructuralTypeIndex {
    return this.lookupIdx ??= buildStructuralTypeIndex(this.size, id => this.getType(id)!);
  }

  /**
   * Cold whole-program build:
   * scans SEC_TYPES of all modules and merges isomorphic structural types and anonymous recursive cycles by bisimulation refinement.
   */
  static build(
    segments: ReadonlyMap<ModuleKey, ReadableSeg> | readonly ReadableSeg[],
    decls?: GlobalDeclTable,
    moduleOrder?: readonly ModuleKey[],
  ): ProgramTypePool {
    const segMap = normalizeSegmentMap(segments);
    const orderedMods =
      moduleOrder !== undefined
        ? moduleOrder.filter((m) => segMap.has(m))
        : Array.from(segMap.keys()).sort(compareLex);

    const canonDef = (d: DefKey): DefKey => (decls !== undefined ? decls.canonicalDefKey(d) : d);

    const { modules: modTables, entries: rawEntries, count: totalRawNodes, bases: rawModOffset,
      classes: initialClass, sets: isSetNode, offsets: edgeOffsets, edges: edgeTargetsVec, shallowInterner,
    } = buildRawTypeGraph(segMap, orderedMods, canonDef);

    // 3. Refine to a fixed point.
    const finalClasses = runBisimulationRefinement(
      totalRawNodes,
      initialClass,
      shallowInterner.size,
      edgeOffsets,
      edgeTargetsVec.buf,
      isSetNode,
    );

    // 4. Give each equivalence class one ProgramTypeId (1..G) in deterministic first-appearance order.
    const maxClassId = totalRawNodes + shallowInterner.size + 1;
    const classToGlobal = new Int32Array(maxClassId);
    const rawToGlobal = new Int32Array(totalRawNodes + 1);
    const repRawNode: number[] = [0]; // ProgramTypeId -> representative raw node id u

    for (let u = 1; u <= totalRawNodes; u++) {
      const eqCls = finalClasses[u]!;
      let gid = classToGlobal[eqCls]!;
      if (gid === 0) {
        gid = repRawNode.length;
        classToGlobal[eqCls] = gid;
        repRawNode.push(u);
      }
      rawToGlobal[u] = gid;
    }

    const globalCount = repRawNode.length - 1;
    const globalEntries: (TypeEntry<ProgramTypeId> | undefined)[] = new Array<TypeEntry<ProgramTypeId> | undefined>(globalCount + 1);

    // 5. Build the merged TypeEntry<ProgramTypeId> table.
    for (let gid = 1; gid <= globalCount; gid++) {
      const repU = repRawNode[gid]!;
      const base = rawModOffset[repU]!;
      const localEntry = rawEntries[repU]!;
      const gEntry = remapTypeEntryIds(
        localEntry,
        (lid) => asProgramTypeId(rawToGlobal[base + (lid as number)]!),
        NO_PROGRAM_TYPE,
      );
      globalEntries[gid] = gEntry;

    }

    // 6. Build the localToGlobal Int32Array of each module.
    const localToGlobalByMod = new Map<ModuleKey, Int32Array>();
    for (let m = 0; m < modTables.length; m++) {
      const mt = modTables[m]!;
      const mapArr = new Int32Array(mt.size + 1);
      const base = mt.startRaw;
      for (let lid = 1; lid <= mt.size; lid++) {
        mapArr[lid] = rawToGlobal[base + lid]!;
      }
      localToGlobalByMod.set(mt.mod, mapArr);
    }

    return new ProgramTypePool(
      globalCount,
      undefined,
      globalEntries,
      localToGlobalByMod,
      undefined,
      undefined, // ensureLookupIndex builds the reverse index on the first incremental edit.
    );
  }

  /**
   * `--watch` incremental fast path:
   * - the base pool (1..rootBase.size) and localToGlobal arrays of unchanged modules are reused zero-copy; std and unchanged modules are not rescanned;
   * - only SEC_TYPES of dirtySegments are scanned: acyclic types intern by O(1) hash lookup, a recursive cycle is merged only with base cycle candidates of the same shallow signature.
   */
  static extendFromBase(
    basePool: ProgramTypePool,
    dirtySegments: ReadonlyMap<ModuleKey, ReadableSeg> | readonly ReadableSeg[],
    decls?: GlobalDeclTable,
    activeModules?: ReadonlyMap<ModuleKey, ReadableSeg>,
  ): ProgramTypePool {
    const dirtyMap = normalizeSegmentMap(dirtySegments);
    const prevModKeys = basePool.moduleKeys();
    const hasRemoved = activeModules !== undefined && prevModKeys.some((mk) => !activeModules.has(mk));
    if (dirtyMap.size === 0 && !hasRemoved) return basePool;

    const root = basePool.rootBase ?? basePool;
    const baseIdx = root.ensureLookupIndex();
    const canonDef = (d: DefKey): DefKey => (decls !== undefined ? decls.canonicalDefKey(d) : d);

    // Carry over the earlier overlay entries, if any; root (1..root.size) is shared zero-copy.
    const overlayEntries: TypeEntry<ProgramTypeId>[] = [];
    if (basePool.rootBase !== undefined) {
      for (let i = 0; i < basePool.ownEntries.length; i++) {
        const e = basePool.ownEntries[i];
        if (e !== undefined) overlayEntries.push(e);
      }
    }

    const deltaInterner = new IntTupleInterner(Math.max(16, overlayEntries.length + dirtyMap.size * 8));
    const deltaSlotToGid: number[] = [0];
    const deltaCyclicByShallow = new Map<number, ProgramTypeId[]>();

    const shallowVec = new IntVec(24);
    const childVec = new IntVec(16);
    const sigVec = new IntVec(24);

    // Load the previous overlay into this round's delta index (size is only the number of new types; the std pool in root is not touched).
    for (let i = 0; i < overlayEntries.length; i++) {
      const gid = root.size + 1 + i;
      const sCls = structuralKey(overlayEntries[i]!, baseIdx.strTbl, baseIdx.shallowInterner, shallowVec, childVec, sigVec);
      fileStructure(deltaInterner, deltaSlotToGid, sigVec, gid);
      for (let k = 0; k < childVec.len; k++) {
        if (childVec.buf[k]! > root.size) {
          let cycList = deltaCyclicByShallow.get(sCls);
          if (cycList === undefined) {
            cycList = [];
            deltaCyclicByShallow.set(sCls, cycList);
          }
          cycList.push(asProgramTypeId(gid));
          break;
        }
      }
    }

    const getAnyType = (gid: ProgramTypeId): TypeEntry<ProgramTypeId> | undefined => {
      const n = gid as number;
      if (n <= 0) return undefined;
      if (n <= root.size) return root.getType(gid);
      return overlayEntries[n - root.size - 1];
    };

    // Collect local types of dirty modules (1..dirtyRawCount).
    const { modules: dirtyModsInfo, entries: dirtyEntries, count: dirtyRawCount, bases: dirtyModBase,
      classes: dirtyShallow, sets: dirtyIsSet, offsets: dirtyEdgeOff, edges: dirtyEdges,
    } = buildRawTypeGraph(dirtyMap, Array.from(dirtyMap.keys()).sort(compareLex), canonDef, baseIdx.strTbl, baseIdx.shallowInterner);

    // Copy only the module map dictionary (clean modules keep the same Int32Array; removed modules are left out).
    const nextMaps = new Map<ModuleKey, Int32Array>();
    for (let i = 0; i < prevModKeys.length; i++) {
      const mk = prevModKeys[i]!;
      if (activeModules !== undefined && !activeModules.has(mk)) continue;
      const existingArr = basePool.localToGlobalMapOf(mk);
      if (existingArr !== undefined) nextMaps.set(mk, existingArr);
    }

    if (dirtyRawCount === 0) {
      for (let m = 0; m < dirtyModsInfo.length; m++) {
        nextMaps.set(dirtyModsInfo[m]!.mod, new Int32Array(1));
      }
      return new ProgramTypePool(root.size + overlayEntries.length, root, overlayEntries, nextMaps, undefined, undefined);
    }

    const { inCycle, sccs } = stronglyConnected(dirtyRawCount, dirtyEdgeOff, dirtyEdges.buf);
    const dirtyToGlobal = new Int32Array(dirtyRawCount + 1);

    // Intern SCC by SCC in reverse topological order (all SCCs reached by out edges already have ProgramTypeIds).
    for (let s = 0; s < sccs.length; s++) {
      const comp = sccs[s]!;
      const firstU = comp[0]!;
      const isCyclicComp = comp.length > 1 || inCycle[firstU] !== 0;

      if (!isCyclicComp) {
        // Fast path (nearly all dirty types): an acyclic single node looks up its integer tuple in baseIdx -> deltaInterner.
        const sCls = dirtyShallow[firstU]!;
        const eStart = dirtyEdgeOff[firstU]!;
        const eEnd = dirtyEdgeOff[firstU + 1]!;

        childVec.clear();
        for (let k = eStart; k < eEnd; k++) {
          const targetU = dirtyEdges.buf[k]!;
          childVec.push(targetU > 0 ? dirtyToGlobal[targetU]! : 0);
        }
        if (dirtyIsSet[firstU] !== 0) sortAndDedupIntVec(childVec);

        sigVec.clear();
        sigVec.push(sCls);
        for (let k = 0; k < childVec.len; k++) sigVec.push(childVec.buf[k]!);

        let gid = 0;
        const baseSlot = baseIdx.structInterner.find(sigVec.buf, 0, sigVec.len);
        if (baseSlot > 0) {
          gid = baseIdx.slotToGlobalId[baseSlot] ?? 0;
        }
        if (gid === 0) {
          const dSlot = deltaInterner.find(sigVec.buf, 0, sigVec.len);
          if (dSlot > 0) gid = deltaSlotToGid[dSlot] ?? 0;
        }
        if (gid === 0) {
          const base = dirtyModBase[firstU]!;
          const gEntry = remapTypeEntryIds(
            dirtyEntries[firstU]!,
            (lid) => asProgramTypeId(dirtyToGlobal[base + (lid as number)]!),
            NO_PROGRAM_TYPE,
          );
          overlayEntries.push(gEntry);
          gid = root.size + overlayEntries.length;
          fileStructure(deltaInterner, deltaSlotToGid, sigVec, gid);
        }
        dirtyToGlobal[firstU] = gid;
        continue;
      }

      // Cyclic SCC: a small bisimulation over base cycle candidates with the same shallow signature plus this SCC; no full table scan.
      const compSet = new Set<number>(comp);
      const candidateGlobalSet = new Set<number>();
      const candQueue: number[] = [];

      const enqueueBaseCand = (g: number): void => {
        if (g > 0 && !candidateGlobalSet.has(g)) {
          candidateGlobalSet.add(g);
          candQueue.push(g);
        }
      };

      for (let i = 0; i < comp.length; i++) {
        const u = comp[i]!;
        const sc = dirtyShallow[u]!;
        const baseCands = baseIdx.cyclicByShallowCls.get(sc);
        if (baseCands !== undefined) {
          for (let j = 0; j < baseCands.length; j++) enqueueBaseCand(baseCands[j]! as number);
        }
        const deltaCands = deltaCyclicByShallow.get(sc);
        if (deltaCands !== undefined) {
          for (let j = 0; j < deltaCands.length; j++) enqueueBaseCand(deltaCands[j]! as number);
        }
        // Also add the already resolved external ProgramTypeIds of this SCC to the small graph as anchors.
        const eStart = dirtyEdgeOff[u]!;
        const eEnd = dirtyEdgeOff[u + 1]!;
        for (let k = eStart; k < eEnd; k++) {
          const targetU = dirtyEdges.buf[k]!;
          if (targetU > 0 && !compSet.has(targetU)) {
            enqueueBaseCand(dirtyToGlobal[targetU]!);
          }
        }
      }

      while (candQueue.length > 0) {
        const g = candQueue.pop()!;
        const ge = getAnyType(asProgramTypeId(g));
        if (ge === undefined) continue;
        decomposeTypeEntry(ge, baseIdx.strTbl, (c) => c as number, shallowVec, childVec);
        for (let k = 0; k < childVec.len; k++) {
          enqueueBaseCand(childVec.buf[k]!);
        }
      }

      // Small bisimulation graph: nodes 1..candList.length are existing global types, the next comp.length are the dirty cycle nodes.
      const candList = Array.from(candidateGlobalSet);
      const globalToMini = new Map<number, number>();
      for (let i = 0; i < candList.length; i++) globalToMini.set(candList[i]!, i + 1);
      const dirtyToMini = new Map<number, number>();
      for (let i = 0; i < comp.length; i++) dirtyToMini.set(comp[i]!, candList.length + 1 + i);

      const miniCount = candList.length + comp.length;
      const miniInitial = new Int32Array(miniCount + 1);
      const miniIsSet = new Uint8Array(miniCount + 1);
      const miniEdgeOff = new Int32Array(miniCount + 2);
      const miniEdges = new IntVec(miniCount * 3 + 8);
      const miniShallowInterner = new IntTupleInterner(miniCount);

      // Anchors (resolved external nodes) get unique identities; candidate cycle nodes are compared by their real shallow signature.
      for (let i = 0; i < candList.length; i++) {
        const miniId = i + 1;
        const g = candList[i]!;
        const ge = getAnyType(asProgramTypeId(g))!;
        const isSet = decomposeTypeEntry(
          ge,
          baseIdx.strTbl,
          (c) => ((c as number) === 0 ? 0 : (globalToMini.get(c as number) ?? 0)),
          shallowVec,
          childVec,
        );
        const sCls = baseIdx.shallowInterner.intern(shallowVec.buf, 0, shallowVec.len);
        sigVec.clear();
        sigVec.push(sCls);
        miniInitial[miniId] = miniShallowInterner.intern(sigVec.buf, 0, 1);
        miniIsSet[miniId] = isSet ? 1 : 0;
        miniEdgeOff[miniId] = miniEdges.len;
        for (let k = 0; k < childVec.len; k++) miniEdges.push(childVec.buf[k]!);
      }

      for (let i = 0; i < comp.length; i++) {
        const u = comp[i]!;
        const miniId = candList.length + 1 + i;
        sigVec.clear();
        sigVec.push(dirtyShallow[u]!);
        miniInitial[miniId] = miniShallowInterner.intern(sigVec.buf, 0, 1);
        miniIsSet[miniId] = dirtyIsSet[u]!;
        miniEdgeOff[miniId] = miniEdges.len;
        const eStart = dirtyEdgeOff[u]!;
        const eEnd = dirtyEdgeOff[u + 1]!;
        for (let k = eStart; k < eEnd; k++) {
          const targetU = dirtyEdges.buf[k]!;
          if (targetU <= 0) miniEdges.push(0);
          else if (compSet.has(targetU)) miniEdges.push(dirtyToMini.get(targetU)!);
          else miniEdges.push(globalToMini.get(dirtyToGlobal[targetU]!) ?? 0);
        }
      }
      miniEdgeOff[miniCount + 1] = miniEdges.len;

      const miniClasses = runBisimulationRefinement(
        miniCount,
        miniInitial,
        miniShallowInterner.size,
        miniEdgeOff,
        miniEdges.buf,
        miniIsSet,
      );

      const miniClassToGid = new Map<number, number>();
      for (let i = 0; i < candList.length; i++) {
        const eq = miniClasses[i + 1]!;
        if (!miniClassToGid.has(eq)) miniClassToGid.set(eq, candList[i]!);
      }

      const newlyAllocatedInComp: Array<{ readonly u: number; readonly gid: number }> = [];
      for (let i = 0; i < comp.length; i++) {
        const u = comp[i]!;
        const eq = miniClasses[candList.length + 1 + i]!;
        let gid = miniClassToGid.get(eq);
        if (gid === undefined) {
          // Reserve new global slots first so self and mutual recursion can be backfilled.
          overlayEntries.push({ tag: TY_NEVER });
          gid = root.size + overlayEntries.length;
          miniClassToGid.set(eq, gid);
          newlyAllocatedInComp.push({ u, gid });

          const sc = dirtyShallow[u]!;
          let list = deltaCyclicByShallow.get(sc);
          if (list === undefined) {
            list = [];
            deltaCyclicByShallow.set(sc, list);
          }
          list.push(asProgramTypeId(gid));
        }
        dirtyToGlobal[u] = gid;
      }

      for (let i = 0; i < newlyAllocatedInComp.length; i++) {
        const { u, gid } = newlyAllocatedInComp[i]!;
        const base = dirtyModBase[u]!;
        overlayEntries[gid - root.size - 1] = remapTypeEntryIds(
          dirtyEntries[u]!,
          (lid) => asProgramTypeId(dirtyToGlobal[base + (lid as number)]!),
          NO_PROGRAM_TYPE,
        );
      }
      // Complete only now: a type outside the cycle with the same shape over it is the same type.
      for (const { gid } of newlyAllocatedInComp) {
        structuralKey(overlayEntries[gid - root.size - 1]!, baseIdx.strTbl, baseIdx.shallowInterner, shallowVec, childVec, sigVec);
        fileStructure(deltaInterner, deltaSlotToGid, sigVec, gid);
      }
    }

    // Write new localToGlobal arrays for dirty modules.
    for (let m = 0; m < dirtyModsInfo.length; m++) {
      const info = dirtyModsInfo[m]!;
      const arr = new Int32Array(info.size + 1);
      for (let lid = 1; lid <= info.size; lid++) {
        arr[lid] = dirtyToGlobal[info.startRaw + lid]!;
      }
      nextMaps.set(info.mod, arr);
    }

    return new ProgramTypePool(
      root.size + overlayEntries.length,
      root,
      overlayEntries,
      nextMaps,
      undefined,
      undefined,
    );
  }

  extendFromBase(
    dirtySegments: ReadonlyMap<ModuleKey, ReadableSeg> | readonly ReadableSeg[],
    decls?: GlobalDeclTable,
  ): ProgramTypePool {
    return ProgramTypePool.extendFromBase(this, dirtySegments, decls);
  }

  /** Encodes the global type table section PSEC_TYPES (with an offset table for O(1) random access) */
  encodeTypesWords(interner: StringInternerPort): Int32Array {
    const count = this.size;
    const offsets = new Int32Array(count + 1);
    const payload = new IntVec(count * 4 + 16);

    for (let gid = 1; gid <= count; gid++) {
      offsets[gid - 1] = payload.len;
      const entry = this.getType(asProgramTypeId(gid))!;
      writeTypeEntryWords(payload, entry, interner.intern.bind(interner));
    }
    offsets[count] = payload.len;

    const out = new Int32Array(2 + offsets.length + payload.len);
    out[0] = count;
    out[1] = payload.len;
    out.set(offsets, 2);
    out.set(payload.buf.subarray(0, payload.len), 2 + offsets.length);
    return out;
  }

  /** Encodes the localToGlobal section PSEC_MOD_TYPE_MAPS (sorted by ModuleKey for zero-copy binary search) */
  encodeModuleMapsWords(interner: StringInternerPort): Int32Array {
    const sortedMods = this.moduleKeys().slice().sort(compareLex);
    const modCount = sortedMods.length;
    const dirWords = new Int32Array(modCount * MOD_DIR_STRIDE);
    let totalPoolLen = 0;
    const arrays: Int32Array[] = new Array<Int32Array>(modCount);

    for (let i = 0; i < modCount; i++) {
      const mod = sortedMods[i]!;
      const arr = this.localToGlobalMapOf(mod) ?? new Int32Array(1);
      arrays[i] = arr;
      const base = i * MOD_DIR_STRIDE;
      dirWords[base] = interner.intern(mod) as number;
      dirWords[base + 1] = totalPoolLen;
      dirWords[base + 2] = arr.length;
      totalPoolLen += arr.length;
    }

    const out = new Int32Array(2 + dirWords.length + totalPoolLen);
    out[0] = modCount;
    out[1] = totalPoolLen;
    out.set(dirWords, 2);
    let pos = 2 + dirWords.length;
    for (let i = 0; i < modCount; i++) {
      const arr = arrays[i]!;
      out.set(arr, pos);
      pos += arr.length;
    }
    return out;
  }

  /** Restores a ProgramTypePool from SharedArrayBuffer / AlignedBuffer8 section views, zero-copy in O(1) */
  static fromViews(
    strings: ReadonlyStringTable,
    typesWords: Int32Array,
    modMapsWords: Int32Array,
  ): ProgramTypePool {
    if (typesWords.length < 3) {
      throw new Error("LPRG decode: corrupt PSEC_TYPES header");
    }
    const typeCount = typesWords[0]!;
    const payloadLen = typesWords[1]!;
    const offsetsStart = 2;
    const payloadStart = offsetsStart + typeCount + 1;
    if (payloadStart + payloadLen > typesWords.length) {
      throw new Error("LPRG decode: PSEC_TYPES truncated");
    }

    if (modMapsWords.length < 2) {
      throw new Error("LPRG decode: corrupt PSEC_MOD_TYPE_MAPS header");
    }
    const modCount = modMapsWords[0]!;
    const modPoolLen = modMapsWords[1]!;
    const modDirStart = 2;
    const modPoolStart = modDirStart + modCount * MOD_DIR_STRIDE;
    if (modPoolStart + modPoolLen > modMapsWords.length) {
      throw new Error("LPRG decode: PSEC_MOD_TYPE_MAPS truncated");
    }

    return new ProgramTypePool(
      typeCount,
      undefined,
      [],
      undefined,
      {
        strings,
        typesWords,
        typeCount,
        offsetsStart,
        payloadStart,
        modMapsWords,
        modCount,
        modDirStart,
        modPoolStart,
      },
      undefined,
    );
  }
}
