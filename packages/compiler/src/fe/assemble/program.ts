// @typelith/compiler/fe assemble step 4: the assembly-time index ProgramIndex and the read-only whole-program AssembledProgram.
// ProgramIndex (from TIR segments: initOrder, declaration table, class headers, entry exports, tests) is the only
// whole-program information t2..t6 see; foreign types are imported on demand from the owning module's TIR segment
// (type-import.ts). After all modules pass t6, assembleProgram builds the final declaration table, class table and
// ProgramTypePool once. Both pack into one 8-byte aligned (Shared)ArrayBuffer ("LPRG") and restore zero-copy.
// No host built-in modules, no enum syntax, no constructor parameter properties, no mutable module state.

import { isSharedBuffer } from "../../hir/ids.ts";
import {
  decodeSectionPacket,
  encodeSectionPacket,
  stringSection,
  wordSection,
  type SegWirePacketSchema,
  type WireSection,
} from "../../hir/wire/section-wire.ts";
import {
  asNodeId,
  asStrId,
  type AlignedBuffer8,
  type GlobalDeclId,
  type ModuleKey,
  type NodeId,
  type DefKey,
} from "../../hir/ids.ts";
import { WorkStringTable, type ReadableSeg } from "../../hir/tree/segment.ts";
import type { TypeTable } from "../../hir/types/types.ts";
import { decodeTreeSeg } from "../../hir/wire/wire.ts";
import {
  GlobalDeclTable,
  assembleDecls,
  normalizeSegmentMap,
  type AssembleDeclsOptions,
  type ModuleExportSummary,
  type TestCaseEntry,
} from "./decls.ts";
import {
  FrozenClassHierarchy,
  assembleClassHierarchy,
} from "./classes.ts";
import { ProgramTypePool } from "./types-canon.ts";
import type { ProgramTypeSource } from "./type-import.ts";

export {
  DECL_SUPER,
  GlobalDeclTable,
  assembleDecls,
  type AssembleDeclsOptions,
  type GlobalDeclEntry,
  type TestCaseEntry,
} from "./decls.ts";

export {
  ClassHierarchyCycleError,
  FrozenClassHierarchy,
  assembleClassHierarchy,
} from "./classes.ts";

export { ProgramTypePool } from "./types-canon.ts";
export { ForeignTypeImporter, LocalProgramTypeContext, type ProgramTypeSource } from "./type-import.ts";

// ---- 1. Wire constants of the "LPRG" 8-byte aligned flat shared buffer ----

/** "LPRG" as little-endian u32 = 0x4752504c */
export const LPRG_MAGIC_U32 = 0x4752504c as const;
export const LPRG_MAJOR = 1 as const;
export const LPRG_MINOR = 3 as const;

export const PSEC_STRINGS = 1 as const;
export const PSEC_INIT_ORDER = 2 as const;
export const PSEC_DECLS = 3 as const;
export const PSEC_CLASSES = 4 as const;
export const PSEC_TYPES = 5 as const;
export const PSEC_MOD_MAPS = 6 as const;
export const PSEC_REACHABLE = 7 as const;
export const PSEC_ENTRIES = 8 as const;
export const PSEC_REACHABLE_ROOTS = 9 as const;
export const PSEC_OVERLOADS = 10 as const;
export const PSEC_SHADOW_WRITES = 11 as const;

export const LPRG_PACKET_SCHEMA: SegWirePacketSchema = {
  format: "LPRG",
  magic: LPRG_MAGIC_U32,
  major: LPRG_MAJOR,
  minor: LPRG_MINOR,
  sectionCountOffset: 8,
  sections: [
    { id: PSEC_STRINGS, name: "PSEC_STRINGS", required: true, layout: { kind: "strings" } },
    { id: PSEC_INIT_ORDER, name: "PSEC_INIT_ORDER", required: true, layout: { kind: "i32" } },
    { id: PSEC_DECLS, name: "PSEC_DECLS", required: true, layout: { kind: "i32" } },
    { id: PSEC_CLASSES, name: "PSEC_CLASSES", required: true, layout: { kind: "i32" } },
    { id: PSEC_TYPES, name: "PSEC_TYPES", required: false, layout: { kind: "i32" } },
    { id: PSEC_MOD_MAPS, name: "PSEC_MOD_MAPS", required: false, layout: { kind: "i32" } },
    { id: PSEC_REACHABLE, name: "PSEC_REACHABLE", required: false, layout: { kind: "i32" } },
    { id: PSEC_ENTRIES, name: "PSEC_ENTRIES", required: true, layout: { kind: "i32" } },
    { id: PSEC_REACHABLE_ROOTS, name: "PSEC_REACHABLE_ROOTS", required: false, layout: { kind: "i32" } },
    { id: PSEC_OVERLOADS, name: "PSEC_OVERLOADS", required: false, layout: { kind: "i32", multipleOf: 5 } },
    { id: PSEC_SHADOW_WRITES, name: "PSEC_SHADOW_WRITES", required: false, layout: { kind: "i32", minItems: 1 } },
  ],
};

export interface OverloadCall {
  readonly caller: ModuleKey;
  readonly node: NodeId;
  readonly base: string;
  readonly key: string;
  readonly signature: number;
}

export type AssembleProgramOptions = AssembleDeclsOptions;

/** Whole-program facts shared by the index and the skeleton */
interface ProgramFacts {
  readonly overloads?: readonly OverloadCall[] | undefined;
  /** shadow-writes.ts: the names reachable code can create an own data property under on a class object; undefined: any. */
  readonly shadowWrites?: readonly string[] | undefined;
  readonly shadowWritesNumeric?: boolean | undefined;
  readonly reachableDefs?: ReadonlySet<string> | undefined;
  readonly reachableRoots?: ReadonlyMap<ModuleKey, readonly NodeId[]> | undefined;
  readonly initOrder: readonly ModuleKey[];
  readonly entryModules: readonly ModuleKey[];
  readonly entryInitOrders: readonly (readonly ModuleKey[])[];
  readonly entryExports: readonly GlobalDeclId[];
  readonly testCases: readonly TestCaseEntry[];
  readonly decls: GlobalDeclTable;
  readonly classes: FrozenClassHierarchy;
}

// ---- 2. "LPRG" encode and decode (the two type pool sections exist only in the final skeleton) ----

function encodeLprg(facts: ProgramFacts, types: ProgramTypePool | undefined, canUseSab: boolean): AlignedBuffer8 {
  const strTbl = new WorkStringTable();
  const initOrderWords = new Int32Array(facts.initOrder.length);
  for (let i = 0; i < facts.initOrder.length; i++) {
    initOrderWords[i] = strTbl.intern(facts.initOrder[i]!) as number;
  }
  const declWords = facts.decls.encodeWords(strTbl, facts.entryExports, facts.testCases);
  const classWords = facts.classes.encodeWords(strTbl);
  const entryWords: number[] = [facts.entryModules.length];
  for (let i = 0; i < facts.entryModules.length; i++) {
    const order = facts.entryInitOrders[i]!;
    entryWords.push(strTbl.intern(facts.entryModules[i]!) as number, order.length);
    for (const mod of order) entryWords.push(strTbl.intern(mod) as number);
  }
  const wordSections: WireSection[] = [
    wordSection(PSEC_INIT_ORDER, initOrderWords),
    wordSection(PSEC_DECLS, declWords),
    wordSection(PSEC_CLASSES, classWords),
  ];
  if (types !== undefined) {
    wordSections.push(wordSection(PSEC_TYPES, types.encodeTypesWords(strTbl)));
    wordSections.push(wordSection(PSEC_MOD_MAPS, types.encodeModuleMapsWords(strTbl)));
  }

  if (facts.reachableDefs !== undefined) {
    const words = Int32Array.from([...facts.reachableDefs].sort().map(d => strTbl.intern(d) as number));
    wordSections.push(wordSection(PSEC_REACHABLE, words));
  }
  wordSections.push(wordSection(PSEC_ENTRIES, Int32Array.from(entryWords)));
  if (facts.reachableRoots !== undefined) {
    const rootWords: number[] = [];
    for (const [mod, list] of facts.reachableRoots) {
      rootWords.push(strTbl.intern(mod) as number, list.length);
      for (let i = 0; i < list.length; i++) rootWords.push(list[i] as number);
    }
    wordSections.push(wordSection(PSEC_REACHABLE_ROOTS, Int32Array.from(rootWords)));
  }
  if (facts.overloads?.length) {
    const words: number[] = [];
    for (const c of facts.overloads) words.push(strTbl.intern(c.caller), c.node, strTbl.intern(c.base), strTbl.intern(c.key), c.signature);
    wordSections.push(wordSection(PSEC_OVERLOADS, Int32Array.from(words)));
  }
  if (facts.shadowWrites !== undefined) {
    const words = [facts.shadowWritesNumeric ? 1 : 0, ...facts.shadowWrites.map(n => strTbl.intern(n) as number)];
    wordSections.push(wordSection(PSEC_SHADOW_WRITES, Int32Array.from(words)));
  }
  // Encode the string pool after all sections have interned their strings.
  const rawSections = [stringSection(PSEC_STRINGS, strTbl), ...wordSections];
  return encodeSectionPacket(LPRG_PACKET_SCHEMA, [
    rawSections.length, facts.initOrder.length, types?.size ?? 0, facts.decls.size, facts.classes.size, 0,
  ], rawSections, canUseSab);
}

interface DecodedLprg extends ProgramFacts {
  readonly types: ProgramTypePool | undefined;
}

function decodeLprg(buf: AlignedBuffer8): DecodedLprg {
  const packet = decodeSectionPacket(LPRG_PACKET_SCHEMA, buf);
  const strings = packet.requireStrings(PSEC_STRINGS);
  const initOrderWords = packet.requireI32(PSEC_INIT_ORDER);
  const declWords = packet.requireI32(PSEC_DECLS);
  const classWords = packet.requireI32(PSEC_CLASSES);
  const entryWords = packet.requireI32(PSEC_ENTRIES);
  const typeWords = packet.i32(PSEC_TYPES);
  const modMapWords = packet.i32(PSEC_MOD_MAPS);
  const reachableWords = packet.i32(PSEC_REACHABLE);
  const reachableRootWords = packet.i32(PSEC_REACHABLE_ROOTS);
  const overloadWords = packet.i32(PSEC_OVERLOADS);
  const shadowWords = packet.i32(PSEC_SHADOW_WRITES);

  if ((typeWords === undefined) !== (modMapWords === undefined)) {
    throw new Error("LPRG decode: PSEC_TYPES and PSEC_MOD_MAPS must come together");
  }

  const initOrder: ModuleKey[] = new Array<ModuleKey>(initOrderWords.length);
  for (let i = 0; i < initOrderWords.length; i++) {
    initOrder[i] = strings.get(asStrId(initOrderWords[i]!)) as ModuleKey;
  }
  const entryModules: ModuleKey[] = [];
  const entryInitOrders: ModuleKey[][] = [];
  let cursor = 1;
  const count = entryWords[0]!;
  if (count < 1) throw new Error("LPRG decode: no entries");
  for (let i = 0; i < count; i++) {
    if (cursor + 2 > entryWords.length) throw new Error("LPRG decode: truncated entry");
    entryModules.push(strings.get(asStrId(entryWords[cursor++]!)) as ModuleKey);
    const length = entryWords[cursor++]!;
    if (length < 0 || cursor + length > entryWords.length) throw new Error("LPRG decode: invalid entry order");
    const order: ModuleKey[] = [];
    for (let j = 0; j < length; j++) order.push(strings.get(asStrId(entryWords[cursor++]!)) as ModuleKey);
    entryInitOrders.push(order);
  }
  if (cursor !== entryWords.length) throw new Error("LPRG decode: trailing entry words");
  const { decls, entryExports, testCases } = GlobalDeclTable.fromViews(strings, declWords);
  const classes = FrozenClassHierarchy.fromViews(strings, classWords, decls);
  const types =
    typeWords !== undefined && modMapWords !== undefined ? ProgramTypePool.fromViews(strings, typeWords, modMapWords) : undefined;
  const overloads: OverloadCall[] = [];
  if (overloadWords !== undefined) for (let i = 0; i < overloadWords.length; i += 5) {
    overloads.push({ caller: strings.get(asStrId(overloadWords[i]!)) as ModuleKey, node: asNodeId(overloadWords[i+1]!),
      base: strings.get(asStrId(overloadWords[i+2]!)), key: strings.get(asStrId(overloadWords[i+3]!)), signature: overloadWords[i+4]! });
  }
  let reachableRoots: Map<ModuleKey, readonly NodeId[]> | undefined;
  if (reachableRootWords !== undefined) {
    reachableRoots = new Map();
    let rCursor = 0;
    while (rCursor < reachableRootWords.length) {
      if (rCursor + 2 > reachableRootWords.length) throw new Error("LPRG decode: truncated PSEC_REACHABLE_ROOTS");
      const mod = strings.get(asStrId(reachableRootWords[rCursor++]!)) as ModuleKey;
      const len = reachableRootWords[rCursor++]!;
      if (len < 0 || rCursor + len > reachableRootWords.length) throw new Error("LPRG decode: invalid PSEC_REACHABLE_ROOTS length");
      const list: NodeId[] = [];
      for (let j = 0; j < len; j++) list.push(asNodeId(reachableRootWords[rCursor++]!));
      reachableRoots.set(mod, list);
    }
  }
  return {
    initOrder, entryModules, entryInitOrders, entryExports, testCases, decls, classes, types,
    reachableDefs: reachableWords === undefined ? undefined : new Set([...reachableWords].map(i => strings!.get(asStrId(i)))),
    reachableRoots, overloads,
    shadowWrites: shadowWords === undefined ? undefined : [...shadowWords.subarray(1)].map(i => strings!.get(asStrId(i))),
    shadowWritesNumeric: shadowWords !== undefined && shadowWords[0] === 1,
  };
}

/** One packed result cached per backing kind (SharedArrayBuffer / ArrayBuffer) */
class BackingCache {
  private sab: AlignedBuffer8 | undefined;
  private ab: AlignedBuffer8 | undefined;

  constructor(initial: AlignedBuffer8 | undefined) {
    if (initial !== undefined) this.put(initial);
  }

  get(useShared: boolean, encode: (canUseSab: boolean) => AlignedBuffer8): AlignedBuffer8 {
    const canUseSab = useShared && typeof SharedArrayBuffer !== "undefined";
    const hit = canUseSab ? this.sab : this.ab;
    if (hit !== undefined) return hit;
    const out = encode(canUseSab);
    this.put(out);
    return out;
  }

  private put(buf: AlignedBuffer8): void {
    if (isSharedBuffer(buf.buffer)) this.sab = buf;
    else this.ab = buf;
  }
}

// ---- 3. Assembly index ProgramIndex (read-only in t2..t6) ----

export interface ProgramIndexInit extends ProgramFacts {
  /** TIR segment of each module (source of foreign types) */
  readonly segments: ReadonlyMap<ModuleKey, ReadableSeg>;
  /** Evaluation edges (evalRequests in module-order.ts); absent in an index restored in a Worker */
  readonly evalEdges?: ReadonlyMap<ModuleKey, readonly ModuleKey[]> | undefined;
  readonly exportSummaries?: ReadonlyMap<ModuleKey, ModuleExportSummary> | undefined;
  readonly backing?: AlignedBuffer8 | undefined;
}

export class ProgramIndex implements ProgramFacts, ProgramTypeSource {
  readonly initOrder: readonly ModuleKey[];
  readonly entryModules: readonly ModuleKey[];
  readonly entryInitOrders: readonly (readonly ModuleKey[])[];
  readonly entryExports: readonly GlobalDeclId[];
  readonly testCases: readonly TestCaseEntry[];
  readonly decls: GlobalDeclTable;
  readonly classes: FrozenClassHierarchy;
  readonly segments: ReadonlyMap<ModuleKey, ReadableSeg>;
  readonly evalEdges: ReadonlyMap<ModuleKey, readonly ModuleKey[]>;
  readonly exportSummaries: ReadonlyMap<ModuleKey, ModuleExportSummary>;
  private readonly backings: BackingCache;

  readonly workerEntryIds: ReadonlyMap<ModuleKey, number>;

  constructor(init: ProgramIndexInit) {
    this.initOrder = init.initOrder;
    this.entryModules = init.entryModules;
    this.workerEntryIds = new Map(init.entryModules.slice(1).map((mod, i) => [mod, i + 1]));
    this.entryInitOrders = init.entryInitOrders;
    this.entryExports = init.entryExports;
    this.testCases = init.testCases;
    this.decls = init.decls;
    this.classes = init.classes;
    this.segments = init.segments;
    this.evalEdges = init.evalEdges ?? new Map(); // detour-ok: the edges the index was built from, kept for the next one
    this.exportSummaries = init.exportSummaries ?? new Map();
    this.backings = new BackingCache(init.backing);
  }

  typesOf(mod: ModuleKey): TypeTable | undefined {
    return this.segments.get(mod)?.types;
  }

  /**
   * Canonical declaration key of import record `index` during t2. Records written by the checker (in this module's TIR segment) hold the
   * public export name from source; records appended by macros hold the key the macro wrote (a finalize module is not in `segments`:
   * its whole table is macro-written). After t2 bindImports rewrites them to declaration keys.
   */
  importTarget(seg: ReadableSeg, index: number): DefKey {
    const key = seg.getImport(index).defKey;
    return index < (this.segments.get(seg.moduleKey)?.importCount ?? 0) ? this.decls.publicKey(key) : this.decls.authoredKey(key);
  }

  /** Whether reachableProgram finds the same roots, module requests and aliases here as in `prev`: all it reads of an index. */
  sameReachabilityFacts(prev: ProgramIndex): boolean {
    const same = (a: readonly string[], b: readonly string[]): boolean => a === b || a.length === b.length && a.every((x, i) => x === b[i]);
    const exported = (x: ProgramIndex): string[] => x.entryExports.map((id) => x.decls.getDecl(id)!.defKey);
    return same(this.entryModules, prev.entryModules) && same(exported(this), exported(prev)) &&
      same(this.testCases.map((t) => t.defKey), prev.testCases.map((t) => t.defKey)) && this.decls.hasSameCanonicalAliases(prev.decls) &&
      this.evalEdges.size === prev.evalEdges.size && [...this.evalEdges].every(([mod, to]) => same(to, prev.evalEdges.get(mod) ?? []));
  }

  /** Packs the declaration table and class headers (no types; a Worker gets each module's TIR segment bytes separately). */
  sharedBacking(useShared = true): AlignedBuffer8 {
    return this.backings.get(useShared, (sab) => encodeLprg(this, undefined, sab));
  }

  /** Restores in a Worker: buf is the sharedBacking result, tirBackings are the TIR segment ("LTRE") bytes, decoded on demand. */
  static fromBacking(buf: AlignedBuffer8, tirBackings: ReadonlyMap<ModuleKey, AlignedBuffer8>): ProgramIndex {
    const facts = decodeLprg(buf);
    return new ProgramIndex({ ...facts, segments: new LazySegmentMap(tirBackings), backing: buf });
  }
}

/** TIR segment table decoded on demand (a Worker decodes only the modules it uses). */
export class LazySegmentMap<K extends string> implements ReadonlyMap<K, ReadableSeg> {
  private readonly backings: ReadonlyMap<K, AlignedBuffer8>;
  private readonly decoded = new Map<K, ReadableSeg>(); // detour-ok: memoize each immutable wire segment within one worker build

  constructor(backings: ReadonlyMap<K, AlignedBuffer8>) {
    this.backings = backings;
  }

  get size(): number {
    return this.backings.size;
  }

  has(mod: K): boolean {
    return this.backings.has(mod);
  }

  get(mod: K): ReadableSeg | undefined {
    let seg = this.decoded.get(mod);
    if (seg === undefined) {
      const buf = this.backings.get(mod);
      if (buf === undefined) return undefined;
      seg = decodeTreeSeg(buf);
      this.decoded.set(mod, seg);
    }
    return seg;
  }

  forEach(fn: (value: ReadableSeg, key: K, map: ReadonlyMap<K, ReadableSeg>) => void): void {
    for (const k of this.backings.keys()) fn(this.get(k)!, k, this);
  }

  *entries(): MapIterator<[K, ReadableSeg]> {
    for (const k of this.backings.keys()) yield [k, this.get(k)!];
  }

  keys(): MapIterator<K> {
    return this.backings.keys();
  }

  *values(): MapIterator<ReadableSeg> {
    for (const k of this.backings.keys()) yield this.get(k)!;
  }

  [Symbol.iterator](): MapIterator<[K, ReadableSeg]> {
    return this.entries();
  }
}

/**
 * Builds the assembly index from all TIR segments (import/export resolution, initOrder, declaration table, class headers). The index
 * describes exactly this set of segments: `prev` (--watch) only lets unchanged modules reuse what was read from them; ids, order, exports and class headers are computed for this set.
 */
export function assembleProgramIndex(
  segments: ReadonlyMap<ModuleKey, ReadableSeg> | readonly ReadableSeg[],
  opts?: AssembleProgramOptions,
  prev?: ProgramIndex,
): ProgramIndex {
  const segMap = normalizeSegmentMap(segments);
  const facts = assembleDecls(segMap, opts, prev);
  return new ProgramIndex({ ...facts, classes: assembleClassHierarchy(segMap, facts.initOrder, facts.decls, prev), segments: segMap });
}

// ---- 4. Read-only whole-program skeleton AssembledProgram (built once after t6) ----

export interface AssembledProgramInit extends ProgramFacts {
  readonly types: ProgramTypePool;
  readonly backing?: AlignedBuffer8 | undefined;
}

export class AssembledProgram implements ProgramFacts {
  readonly overloads: readonly OverloadCall[];
  readonly shadowWrites: readonly string[] | undefined;
  readonly shadowWritesNumeric: boolean;
  readonly reachableDefs: ReadonlySet<string> | undefined;
  readonly reachableRoots: ReadonlyMap<ModuleKey, readonly NodeId[]> | undefined;
  readonly initOrder: readonly ModuleKey[];
  readonly entryModules: readonly ModuleKey[];
  readonly entryInitOrders: readonly (readonly ModuleKey[])[];
  readonly entryExports: readonly GlobalDeclId[];
  readonly testCases: readonly TestCaseEntry[];
  readonly types: ProgramTypePool;
  readonly decls: GlobalDeclTable;
  readonly classes: FrozenClassHierarchy;
  private readonly backings: BackingCache;

  constructor(init: AssembledProgramInit) {
    this.overloads = init.overloads ?? [];
    this.shadowWrites = init.shadowWrites;
    this.shadowWritesNumeric = init.shadowWritesNumeric ?? false;
    this.reachableDefs = init.reachableDefs;
    this.reachableRoots = init.reachableRoots;
    this.initOrder = init.initOrder;
    this.entryModules = init.entryModules;
    this.entryInitOrders = init.entryInitOrders;
    this.entryExports = init.entryExports;
    this.testCases = init.testCases;
    this.types = init.types;
    this.decls = init.decls;
    this.classes = init.classes;
    this.backings = new BackingCache(init.backing);
  }

  /**
   * Packs the skeleton (initOrder, GlobalDeclTable, FrozenClassHierarchy, ProgramTypePool, localToGlobal per module) into one
   * 8-byte aligned SharedArrayBuffer (ArrayBuffer when useShared=false) for zero-copy sharing across Workers.
   */
  sharedBacking(useShared = true): AlignedBuffer8 {
    return this.backings.get(useShared, (sab) => encodeLprg(this, this.types, sab));
  }

  /** Restores an equivalent AssembledProgram in a Worker, zero-copy over the same 8-byte aligned (Shared)ArrayBuffer. */
  static fromBacking(buf: AlignedBuffer8): AssembledProgram {
    const facts = decodeLprg(buf);
    if (facts.types === undefined) throw new Error("LPRG decode: missing PSEC_TYPES (a ProgramIndex backing, not a program)");
    return new AssembledProgram({ ...facts, types: facts.types, backing: buf });
  }
}

/**
 * Builds the final skeleton once, after all modules pass t6: the declaration table takes all declarations of the HIR segments (including
 * closure bodies, constructors and capture fields made by t3..t6); public name resolution comes from the assembly index; class table
 * and type pool are built from HIR segments. `prev` (--watch): when the index keeps the same declaration table, the type pool
 * only interns recompiled modules on top of the previous pool (ProgramTypePool.extendFromBase).
 */
export function assembleProgram(
  hirSegments: ReadonlyMap<ModuleKey, ReadableSeg> | readonly ReadableSeg[],
  index: ProgramFacts,
  opts?: AssembleProgramOptions,
  prev?: { readonly program: AssembledProgram; readonly index: ProgramFacts; readonly dirty: ReadonlySet<ModuleKey> },
): AssembledProgram {
  const segMap = normalizeSegmentMap(hirSegments);
  const { decls, entryExports, testCases } = GlobalDeclTable.assembleFinal(index, segMap, prev?.program.decls);
  const classes = assembleClassHierarchy(
    segMap,
    index.initOrder,
    decls,
    prev !== undefined ? { classes: prev.program.classes, decls: prev.program.decls } : undefined,
  );
  let types: ProgramTypePool;
  if (prev !== undefined && decls.hasSameCanonicalAliases(prev.program.decls)) {
    const dirtySegs: ReadableSeg[] = [];
    for (let i = 0; i < index.initOrder.length; i++) {
      const mod = index.initOrder[i]!;
      const seg = segMap.get(mod);
      if (seg !== undefined && (prev.dirty.has(mod) || prev.program.types.localToGlobalMapOf(mod) === undefined)) {
        dirtySegs.push(seg);
      }
    }
    types = ProgramTypePool.extendFromBase(prev.program.types, dirtySegs, decls, segMap);
  } else {
    const stdMods = opts?.stdModules;
    const typeOrder = stdMods !== undefined && stdMods.size > 0
      ? [...index.initOrder.filter((m) => stdMods.has(m)), ...index.initOrder.filter((m) => !stdMods.has(m))]
      : index.initOrder;
    types = ProgramTypePool.build(segMap, decls, typeOrder);
  }
  return new AssembledProgram({ initOrder: index.initOrder, entryModules: index.entryModules, entryInitOrders: index.entryInitOrders, entryExports, testCases, types, decls, classes });
}
