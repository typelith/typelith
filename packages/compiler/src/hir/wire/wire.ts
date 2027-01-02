// The binary form "LTRE", 8-byte aligned; views on it without decoding; and compactWorkSeg, which writes nodes in post-order.

import {
  decodeSectionPacket,
  encodeSectionPacket,
  stringSection,
  wordSection,
  type SegWirePacketSchema,
  type WireSection,
} from "./section-wire.ts";
import {
  LTRE_HDR_FLAG_HAS_MACROS,
  LTRE_MAGIC_U32,
  LTRE_MAJOR,
  LTRE_MINOR,
  NO_EXPANSION,
  NO_NODE,
  SEC_BINDS,
  SEC_DECLS,
  SEC_EXPANSIONS,
  SEC_PARAMS,
  SEC_COLLECTIONS,
  SEC_NATIVE,
  SEC_EXPORTS,
  SEC_EXTRA,
  SEC_IMPORTS,
  SEC_LINE_STARTS,
  SEC_NODES,
  SEC_ORIGIN,
  SEC_POS,
  SEC_STRINGS,
  SEC_TYPES,
  STAGE_HIR,
  STAGE_TIR,
  asNodeId,
  asStrId,
  ensureAligned8,
  viewInt32,
  type AlignedBuffer8,
  type ModuleKey,
  type NodeId,
  type StrId,
} from "../ids.ts";
import { forEachChild } from "../tree/ops.ts";
import {
  ALLOW_HIR,
  ALLOW_TIR,
  NK_NONE,
  SH_BINARY,
  SH_NONE,
  SH_SLICE,
  SH_STRUCT,
  packKindFlags,
  schemaOf,
} from "../schema.ts";
import {
  BIND_STRIDE,
  DECL_STRIDE,
  EXPORT_STRIDE,
  IMPORT_STRIDE,
  TreeSeg,
  WorkStringTable, type NativeBinding,
  type ReadableSeg,
  type ReadonlyStringTable,
  type TreeStage,
  type WorkSeg,
} from "../tree/segment.ts";

export const LTRE_PACKET_SCHEMA: SegWirePacketSchema = {
  format: "LTRE",
  magic: LTRE_MAGIC_U32,
  major: LTRE_MAJOR,
  minor: LTRE_MINOR,
  sectionCountOffset: 24,
  sections: [
    { id: SEC_STRINGS, name: "SEC_STRINGS", required: true, layout: { kind: "strings" } },
    { id: SEC_IMPORTS, name: "SEC_IMPORTS", required: true, layout: { kind: "i32", stride: IMPORT_STRIDE } },
    { id: SEC_EXPORTS, name: "SEC_EXPORTS", required: true, layout: { kind: "i32", stride: EXPORT_STRIDE } },
    { id: SEC_DECLS, name: "SEC_DECLS", required: true, layout: { kind: "custom", wordAligned: true, minBytes: 8 } },
    { id: SEC_TYPES, name: "SEC_TYPES", required: true, layout: { kind: "i32" } },
    { id: SEC_BINDS, name: "SEC_BINDS", required: true, layout: { kind: "i32", stride: BIND_STRIDE } },
    {
      id: SEC_NODES,
      name: "SEC_NODES",
      required: true,
      layout: { kind: "i32", stride: 4, countError: "LTRE decode: SEC_NODES count mismatch" },
    },
    { id: SEC_EXTRA, name: "SEC_EXTRA", required: true, layout: { kind: "i32" } },
    { id: SEC_POS, name: "SEC_POS", required: true, layout: { kind: "u32" } },
    { id: SEC_ORIGIN, name: "SEC_ORIGIN", required: true, layout: { kind: "i32" } },
    { id: SEC_LINE_STARTS, name: "SEC_LINE_STARTS", required: false, layout: { kind: "u32" } },
    { id: SEC_EXPANSIONS, name: "SEC_EXPANSIONS", required: false, layout: { kind: "i32", stride: 2 } },
    { id: SEC_PARAMS, name: "SEC_PARAMS", required: false, layout: { kind: "i32-var", minWords: (n) => n + 1 } },
    { id: SEC_COLLECTIONS, name: "SEC_COLLECTIONS", required: false, layout: { kind: "i32", stride: 3 } },
    { id: SEC_NATIVE, name: "SEC_NATIVE", required: false, layout: { kind: "strings" } },
  ],
};

export interface RawWireInput {
  readonly stage: TreeStage;
  readonly moduleKey: ModuleKey;
  readonly hasMacroCalls: boolean;
  readonly strings: ReadonlyStringTable;
  readonly importWords: Int32Array;
  readonly exportWords: Int32Array;
  readonly declWords: Int32Array;
  readonly roots: Int32Array;
  readonly typeWords: Int32Array;
  readonly bindWords: Int32Array;
  readonly nodes: Int32Array;
  readonly extra: Int32Array;
  readonly pos: Uint32Array;
  readonly origin: Int32Array;
  readonly lineStarts: Uint32Array | undefined;
  readonly expansionWords: Int32Array;
  readonly paramWords?: Int32Array | undefined;
  readonly collectionWords?: Int32Array | undefined;
  readonly native?: NativeBinding | undefined;
}

function findModuleKeyStrId(strings: ReadonlyStringTable, moduleKey: ModuleKey): StrId {
  for (let i = 0; i < strings.count; i++) {
    const id = asStrId(i);
    if (strings.get(id) === moduleKey) return id;
  }
  throw new Error(`LTRE encode: moduleKey "${moduleKey}" is missing from string table`);
}

function collectExpansionsFromSeg(seg: ReadableSeg): Int32Array {
  if (seg instanceof TreeSeg) return seg.expansionWords;
  const pairs: number[] = [];
  for (let i = 1; i < seg.nodeCount; i++) {
    const id = asNodeId(i);
    const exp = seg.expansionOf(id);
    if (exp !== NO_EXPANSION) pairs.push(i, exp);
  }
  return Int32Array.from(pairs);
}

export function encodeRawWire(input: RawWireInput, shared = false): AlignedBuffer8 {
  const nodeCount = input.nodes.length >>> 2;
  if (input.nodes.length !== nodeCount * 4) throw new Error("LTRE encode: nodes length must be multiple of 4");
  if (input.pos.length !== nodeCount) throw new Error("LTRE encode: pos length mismatch");
  if (input.origin.length !== nodeCount) throw new Error("LTRE encode: origin length mismatch");

  const modStrId = findModuleKeyStrId(input.strings, input.moduleKey);
  const declCount = (input.declWords.length / DECL_STRIDE) | 0;
  const declSectionWords = 2 + input.declWords.length + input.roots.length;

  const specs: WireSection[] = [
    stringSection(SEC_STRINGS, input.strings),
    wordSection(SEC_IMPORTS, input.importWords, (input.importWords.length / IMPORT_STRIDE) | 0),
    wordSection(SEC_EXPORTS, input.exportWords, (input.exportWords.length / EXPORT_STRIDE) | 0),
    {
      secId: SEC_DECLS,
      itemCount: declCount,
      byteLength: declSectionWords * 4,
      writeAt(out, off) {
        const dst = viewInt32(out, off, declSectionWords);
        dst[0] = declCount;
        dst[1] = input.roots.length;
        dst.set(input.declWords, 2);
        dst.set(input.roots, 2 + input.declWords.length);
      },
    },
    wordSection(SEC_TYPES, input.typeWords),
    wordSection(SEC_BINDS, input.bindWords, (input.bindWords.length / BIND_STRIDE) | 0),
    wordSection(SEC_NODES, input.nodes, nodeCount),
    wordSection(SEC_EXTRA, input.extra),
    wordSection(SEC_POS, input.pos),
    wordSection(SEC_ORIGIN, input.origin),
  ];
  if (input.lineStarts !== undefined) specs.push(wordSection(SEC_LINE_STARTS, input.lineStarts));
  if (input.expansionWords.length > 0) {
    specs.push(wordSection(SEC_EXPANSIONS, input.expansionWords, input.expansionWords.length >>> 1));
  }
  const params = input.paramWords;
  if (params !== undefined && params.length > 0) {
    if (params.length < declCount + 1) throw new Error("LTRE encode: SEC_PARAMS shorter than its offset table");
    specs.push(wordSection(SEC_PARAMS, params, declCount));
  }
  const collections = input.collectionWords;
  if (collections !== undefined && collections.length > 0) {
    specs.push(wordSection(SEC_COLLECTIONS, collections, collections.length / 3));
  }

  if (input.native) specs.push(stringSection(SEC_NATIVE, nativeStrings(input.native)));

  return encodeSectionPacket(LTRE_PACKET_SCHEMA, [
    input.stage === "hir" ? STAGE_HIR : STAGE_TIR,
    input.hasMacroCalls ? LTRE_HDR_FLAG_HAS_MACROS : 0,
    modStrId as number, nodeCount, specs.length, 0,
  ], specs, shared);
}

/** Encodes a sealed or working segment as "LTRE" bytes, 8-byte aligned (in a SharedArrayBuffer when `shared`), with other type words when given */
export function encodeTreeSeg(seg: ReadableSeg, shared = false, typeWords = seg.typeWords): AlignedBuffer8 {
  return encodeRawWire(
    {
      stage: seg.stage,
      moduleKey: seg.moduleKey,
      hasMacroCalls: seg.hasMacroCalls,
      strings: seg.strings,
      importWords: seg.importWords,
      exportWords: seg.exportWords,
      declWords: seg.declWords,
      roots: seg.roots,
      typeWords,
      bindWords: seg.bindWords,
      nodes: seg.nodes,
      extra: seg.extra,
      pos: seg.pos,
      origin: seg.origin,
      lineStarts: seg.lineStarts,
      expansionWords: collectExpansionsFromSeg(seg),
      paramWords: (seg as { readonly paramWords?: Int32Array | undefined }).paramWords,
      collectionWords: seg.collectionWords,
      native: seg instanceof TreeSeg ? seg.native : undefined,
    },
    shared,
  );
}

function isUint8ArrayInput(input: AlignedBuffer8 | Uint8Array): input is Uint8Array {
  return input instanceof Uint8Array;
}

/**
 * A read-only TreeSeg over the bytes, without decoding:
 * - an external Uint8Array that is not 8-byte aligned is copied once (ensureAligned8);
 * - an AlignedBuffer8, shared or not, is viewed in place.
 */
export function decodeTreeSeg(input: AlignedBuffer8 | Uint8Array): TreeSeg {
  const buf = isUint8ArrayInput(input) ? ensureAligned8(input) : input;
  const packet = decodeSectionPacket(LTRE_PACKET_SCHEMA, buf, (dv) => {
    const stageMask = dv.getUint32(8, true);
    if (stageMask !== STAGE_TIR && stageMask !== STAGE_HIR) {
      throw new Error(`LTRE decode: invalid stageMask ${stageMask}`);
    }
  });
  const dv = packet.dv;
  const stage: TreeStage = dv.getUint32(8, true) === STAGE_HIR ? "hir" : "tir";
  const hasMacroCalls = (dv.getUint32(12, true) & LTRE_HDR_FLAG_HAS_MACROS) !== 0;
  const modStrId = asStrId(dv.getUint32(16, true));
  const nodeCount = dv.getUint32(20, true);

  if (packet.itemCount(SEC_NODES) !== nodeCount) throw new Error("LTRE decode: SEC_NODES count mismatch");
  if (packet.itemCount(SEC_POS) !== nodeCount) throw new Error("LTRE decode: corrupt SEC_POS");
  if (packet.itemCount(SEC_ORIGIN) !== nodeCount) throw new Error("LTRE decode: corrupt SEC_ORIGIN");

  const declSpan = packet.requireCustom(SEC_DECLS);
  const hdr = viewInt32(buf, declSpan.secOff, 2);
  const dCount = hdr[0]!;
  const rCount = hdr[1]!;
  const dWords = dCount * DECL_STRIDE;
  if (rCount < 0 || dCount !== declSpan.itemCount || (2 + dWords + rCount) * 4 !== declSpan.secLen) {
    throw new Error("LTRE decode: SEC_DECLS header mismatch");
  }
  const declWords = viewInt32(buf, declSpan.secOff + 8, dWords);
  const roots = viewInt32(buf, declSpan.secOff + 8 + dWords * 4, rCount);
  const strings = packet.requireStrings(SEC_STRINGS);

  return new TreeSeg({
    stage,
    moduleKey: strings.get(modStrId) as ModuleKey,
    hasMacroCalls,
    backingBuf: buf,
    strings,
    importWords: packet.requireI32(SEC_IMPORTS),
    exportWords: packet.requireI32(SEC_EXPORTS),
    declWords,
    roots,
    typeWords: packet.requireI32(SEC_TYPES),
    bindWords: packet.requireI32(SEC_BINDS),
    nodes: packet.requireI32(SEC_NODES),
    extra: packet.requireI32(SEC_EXTRA),
    pos: packet.requireU32(SEC_POS),
    origin: packet.requireI32(SEC_ORIGIN),
    lineStarts: packet.u32(SEC_LINE_STARTS),
    expansionWords: packet.i32(SEC_EXPANSIONS) ?? new Int32Array(0),
    paramWords: packet.i32(SEC_PARAMS),
    collectionWords: packet.i32(SEC_COLLECTIONS),
    native: readNative(packet.strings(SEC_NATIVE)),
  });
}

// ---- compactWorkSeg: drops dead nodes and holes in extra, so that the bytes do not depend on the history of edits ----

function remapId(oldToNew: Int32Array, id: number): number {
  if (id === 0) return 0;
  const mapped = oldToNew[id] ?? 0;
  if (mapped === 0) throw new Error(`LTRE compact: unmapped child node #${id}`);
  return mapped;
}

export function compactWorkSeg(work: WorkSeg, targetStage: TreeStage, shared = false): TreeSeg {
  const oldCount = work.nodeCount;
  const state = new Uint8Array(oldCount); // 0 = not visited, 1 = on the stack (finds cycles), 2 = done
  const oldToNew = new Int32Array(oldCount);
  const postOrder: number[] = [];
  const dfsStack: number[] = [];
  const childBuf: NodeId[] = [];
  const reqStageMask = targetStage === "hir" ? ALLOW_HIR : ALLOW_TIR;

  const entryRoots: NodeId[] = [];
  const rCount = work.rootCount();
  for (let i = 0; i < rCount; i++) {
    const r = work.rootAt(i);
    if (r !== NO_NODE) entryRoots.push(r);
  }
  const dCount = work.declCount;
  for (let j = 0; j < dCount; j++) {
    const { bodyNode, parameterInit, literalInit } = work.getDecl(j);
    if (bodyNode !== NO_NODE) entryRoots.push(bodyNode);
    if (parameterInit !== NO_NODE) entryRoots.push(parameterInit);
    if (literalInit !== NO_NODE) entryRoots.push(literalInit);
  }

  for (let rIdx = 0; rIdx < entryRoots.length; rIdx++) {
    const root = entryRoots[rIdx]!;
    if (state[root as number] === 2) continue;
    dfsStack.push(root as number);

    while (dfsStack.length > 0) {
      const item = dfsStack.pop()!;
      if (item > 0) {
        const u = item;
        const st = state[u]!;
        if (st === 2) continue;
        if (st === 1) throw new Error(`LTRE compact: cycle detected at node #${u}`);
        const kind = work.kindOf(asNodeId(u));
        if (kind === NK_NONE) throw new Error(`LTRE compact: reachable node #${u} is freed (NK_NONE)`);
        const schema = schemaOf(kind);
        if ((schema.stageMask & reqStageMask) === 0) {
          throw new Error(`LTRE compact: node #${u} (${schema.name}) is illegal in stage "${targetStage}"`);
        }

        state[u] = 1;
        dfsStack.push(-u);
        childBuf.length = 0;
        forEachChild(work, asNodeId(u), (c) => {
          childBuf.push(c);
        });
        for (let k = childBuf.length - 1; k >= 0; k--) {
          dfsStack.push(childBuf[k]! as number);
        }
      } else {
        const u = -item;
        state[u] = 2;
        postOrder.push(u);
        oldToNew[u] = postOrder.length; // new NodeId, from 1
      }
    }
  }

  const liveCount = postOrder.length;
  const newNodeRows = liveCount + 1; // slot 0 is always NO_NODE
  const newNodes = new Int32Array(newNodeRows * 4);
  const newPos = new Uint32Array(newNodeRows);
  const newOrigin = new Int32Array(newNodeRows);
  const newExtraList: number[] = [0]; // slot 0 is reserved: valid offsets are >= 1
  const newExpansions: number[] = [];
  const oldExtra = work.extra;
  const oldOriginArr = work.origin;

  for (let idx = 0; idx < liveCount; idx++) {
    const oldIdNum = postOrder[idx]!;
    const oldId = asNodeId(oldIdNum);
    const newId = idx + 1;
    const kind = work.kindOf(oldId);
    if (kind === NK_NONE) throw new Error(`LTRE compact: internal NK_NONE at #${oldIdNum}`);
    const flags = work.flagsOf(oldId);
    const typeId = work.typeOf(oldId);
    const oldA = work.slotA(oldId);
    const oldB = work.slotB(oldId);
    const entry = schemaOf(kind);

    let newA = entry.aIsNode ? remapId(oldToNew, oldA) : oldA;
    let newB = entry.shape === SH_BINARY ? remapId(oldToNew, oldB) : oldB;
    const header = entry.headerWords;
    if (entry.shape === SH_NONE) {
      newA = newB = 0;
    } else if (entry.shape === SH_SLICE) {
      newA = oldB > 0 ? newExtraList.length : 0;
      for (let i = 0; i < oldB; i++) newExtraList.push(remapId(oldToNew, oldExtra[oldA + i]!));
    } else if (header > 0) {
      // Only the value arguments are node IDs. The prefix and trailing type IDs survive compaction unchanged.
      newB = newExtraList.length;
      const start = oldB + header;
      const count = oldExtra[header === 1 ? oldB : start - 2]!;
      const types = header === 1 ? 0 : oldExtra[start - 1]!;
      for (let i = oldB; i < start; i++) newExtraList.push(oldExtra[i]!);
      for (let i = 0; i < count; i++) newExtraList.push(remapId(oldToNew, oldExtra[start + i]!));
      for (let i = 0; i < types; i++) newExtraList.push(oldExtra[start + count + i]!);
    } else if (entry.shape === SH_STRUCT) {
      newB = newExtraList.length;
      for (let i = 0; i < entry.structLen; i++) {
        const raw = oldExtra[oldB + i]!;
        newExtraList.push((entry.structNodeMask & (1 << i)) !== 0 ? remapId(oldToNew, raw) : raw);
      }
    }

    const base = newId << 2;
    newNodes[base] = packKindFlags(kind, flags);
    newNodes[base + 1] = typeId;
    newNodes[base + 2] = newA;
    newNodes[base + 3] = newB;
    newPos[newId] = work.posOf(oldId);
    newOrigin[newId] = oldOriginArr[oldIdNum] ?? 0;

    const exp = work.expansionOf(oldId);
    if (exp !== NO_EXPANSION) {
      newExpansions.push(newId, exp);
    }
  }

  const newRoots = new Int32Array(rCount);
  for (let i = 0; i < rCount; i++) {
    const r = work.rootAt(i) as number;
    newRoots[i] = r !== 0 ? remapId(oldToNew, r) : 0;
  }

  const newDeclWords = work.declWords.slice(); // the snapshot is read-only (WorkSeg caches it): renumber a copy
  for (let j = 0; j < dCount; j++) {
    const capture = j * DECL_STRIDE + 9;
    const start = newDeclWords[capture]!;
    if (start !== 0) {
      newDeclWords[capture] = newExtraList.length;
      const end = start + 2 + oldExtra[start + 1]!;
      for (let k = start; k < end; k++) newExtraList.push(oldExtra[k]!);
    }
    const initSlot = j * DECL_STRIDE + 7;
    if (newDeclWords[initSlot] !== 0) newDeclWords[initSlot] = remapId(oldToNew, newDeclWords[initSlot]!);
    const bodySlot = j * DECL_STRIDE + 5;
    const literalSlot = j * DECL_STRIDE + 8;
    if (newDeclWords[literalSlot] !== 0) newDeclWords[literalSlot] = remapId(oldToNew, newDeclWords[literalSlot]!);
    const oldBody = newDeclWords[bodySlot]!;
    if (oldBody !== 0) {
      newDeclWords[bodySlot] = remapId(oldToNew, oldBody);
    }
  }

  const newExtra = newExtraList.length === 1 ? new Int32Array(0) : Int32Array.from(newExtraList);

  const encoded = encodeRawWire(
    {
      stage: targetStage,
      moduleKey: work.moduleKey,
      hasMacroCalls: work.hasMacroCalls,
      strings: work.strings,
      importWords: work.importWords,
      exportWords: work.exportWords,
      declWords: newDeclWords,
      roots: newRoots,
      typeWords: work.typeWords,
      bindWords: work.bindWords,
      nodes: newNodes,
      extra: newExtra,
      pos: newPos,
      origin: newOrigin,
      lineStarts: work.lineStarts,
      expansionWords: Int32Array.from(newExpansions),
      paramWords: work.paramWords,
      collectionWords: work.collectionWords,
    },
    shared,
  );

  const seg = decodeTreeSeg(encoded);
  // work.typeWords above was just encoded from this live table. It is frozen and handed to the read-only segment: interning into it later throws
  const live = work.decodedTypes();
  if (live !== undefined) {
    live.freeze();
    seg.rememberTypes(live);
  }
  return seg;
}

// A TIR can outlive the checker snapshot. Keep its build inputs in a separate string section so that lowering
// drops them all at once. An empty string ends each list (the checker rejects empty requirements).
function nativeStrings(binding: NativeBinding): WorkStringTable {
  const rows = [binding.platform ?? "", binding.module ?? "", binding.kind ?? ""];
  for (const name of Object.keys(binding.requires)) rows.push(name, ...binding.requires[name]!, "");
  return WorkStringTable.fromRows(rows);
}

function readNative(table: ReadonlyStringTable | undefined): NativeBinding | undefined {
  if (!table) return undefined;
  let at = 1;
  const next = (): string => table.get(asStrId(at++));
  const platform = next() || undefined, module = next() || undefined, kind = next() || undefined;
  const requires: Record<string, string[]> = {};
  while (at < table.count) {
    const key = next(), values: string[] = [];
    for (let v = next(); v !== ""; v = next()) values.push(v);
    requires[key] = values;
  }
  return { platform, module, kind, requires };
}
