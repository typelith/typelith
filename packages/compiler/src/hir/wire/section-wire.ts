import { FrozenStringTable, type ReadonlyStringTable } from "../tree/segment.ts";
import { alignUp8, allocAligned8, viewDataView, viewInt32, viewUint32, viewUint8, type AlignedBuffer8 } from "../ids.ts";

const HEADER_BYTES = 32;
const ENTRY_BYTES = 16;
/** SegWire header word 7: the exact packet length; the Rust SegWire reader sizes its snapshot and scrub by it. */
const TOTAL_BYTES_AT = 28;

export interface WireSection {
  readonly secId: number;
  readonly itemCount: number;
  readonly byteLength: number;
  writeAt(out: AlignedBuffer8, offset: number): void;
}

export type SegWireSectionLayout =
  | { readonly kind: "strings" }
  | { readonly kind: "i32" | "u32"; readonly stride?: number; readonly minItems?: number; readonly multipleOf?: number; readonly countError?: string }
  | { readonly kind: "i32-var"; readonly minWords: (itemCount: number) => number }
  | { readonly kind: "custom"; readonly wordAligned?: boolean; readonly minBytes?: number };

export interface SegWireSectionSpec<Id extends number = number> {
  readonly id: Id; readonly name: string; readonly required: boolean; readonly layout: SegWireSectionLayout;
}
export interface SegWirePacketSchema<Id extends number = number> {
  readonly format: string; readonly magic: number; readonly major: number; readonly minor: number;
  readonly sectionCountOffset: number; readonly sections: readonly SegWireSectionSpec<Id>[];
}
export interface DecodedSectionSpan { readonly itemCount: number; readonly secOff: number; readonly secLen: number }
export interface DecodedSectionPacket<Id extends number = number> {
  readonly dv: DataView;
  strings(id: Id): ReadonlyStringTable | undefined; requireStrings(id: Id): ReadonlyStringTable;
  i32(id: Id): Int32Array | undefined; requireI32(id: Id): Int32Array;
  u32(id: Id): Uint32Array | undefined; requireU32(id: Id): Uint32Array;
  custom(id: Id): DecodedSectionSpan | undefined; requireCustom(id: Id): DecodedSectionSpan;
  itemCount(id: Id): number | undefined;
}

/** LTRE and LPRG both serialize the string offsets followed by the UTF-8 payload. */
export function stringSection(secId: number, table: ReadonlyStringTable): WireSection {
  const { offsets, bytes } = table.encodeWire();
  return {
    secId, itemCount: table.count, byteLength: offsets.byteLength + bytes.byteLength,
    writeAt(out, off) {
      viewUint32(out, off, offsets.length).set(offsets);
      viewUint8(out, off + offsets.byteLength, bytes.length).set(bytes);
    },
  };
}

/** Most sections are contiguous 32-bit words. The directory counts logical records. */
export function wordSection(secId: number, words: Int32Array | Uint32Array, itemCount = words.length): WireSection {
  return {
    secId, itemCount, byteLength: words.byteLength,
    writeAt(out, off) {
      // Preserve same-kind copies so the native host can use a byte move.
      if (words instanceof Uint32Array) viewUint32(out, off, words.length).set(words);
      else viewInt32(out, off, words.length).set(words);
    },
  };
}

export function encodeSectionWire(
  magic: number, major: number, minor: number, headerWords: readonly number[],
  sections: readonly WireSection[], shared: boolean,
): AlignedBuffer8 {
  const dirEnd = HEADER_BYTES + sections.length * ENTRY_BYTES;
  let size = alignUp8(dirEnd);
  for (const section of sections) {
    if (!Number.isSafeInteger(section.itemCount) || section.itemCount < 0 || !Number.isSafeInteger(section.byteLength) ||
        section.itemCount * 4 > section.byteLength) throw new RangeError("invalid wire section extent");
    size = alignUp8(size + section.byteLength);
  }
  const out = allocAligned8(size, shared);
  const dv = viewDataView(out, 0, dirEnd);
  dv.setUint32(0, magic, true);
  dv.setUint32(4, (major << 16) | minor, true);
  if (headerWords.length > 5 && headerWords[5] !== 0) throw new RangeError("header word 7 is total_bytes");
  for (let i = 0; i < headerWords.length; i++) dv.setUint32(8 + i * 4, headerWords[i]!, true);
  dv.setUint32(TOTAL_BYTES_AT, size, true);

  let offset = alignUp8(dirEnd);
  for (let i = 0; i < sections.length; i++) {
    const section = sections[i]!;
    const entry = HEADER_BYTES + i * ENTRY_BYTES;
    dv.setUint32(entry, section.secId, true);
    dv.setUint32(entry + 4, section.itemCount, true);
    dv.setUint32(entry + 8, offset, true);
    dv.setUint32(entry + 12, section.byteLength, true);
    section.writeAt(out, offset);
    offset = alignUp8(offset + section.byteLength);
  }
  return out;
}

const findSectionSpec = <Id extends number>(schema: SegWirePacketSchema<Id>, secId: number): SegWireSectionSpec<Id> | undefined =>
  schema.sections.find((s) => s.id === secId);

function matchesSectionLayout(layout: SegWireSectionLayout, itemCount: number, byteLength: number): boolean {
  if (layout.kind === "strings") return itemCount >= 1 && (itemCount + 1) * 4 <= byteLength;
  if (layout.kind === "i32-var") return (byteLength & 3) === 0 && (byteLength >>> 2) >= layout.minWords(itemCount);
  if (layout.kind === "custom") {
    return (!layout.wordAligned || (byteLength & 3) === 0) && (layout.minBytes === undefined || byteLength >= layout.minBytes);
  }
  const stride = layout.stride ?? 1;
  return (byteLength & 3) === 0 && byteLength === itemCount * stride * 4 &&
    (layout.minItems === undefined || itemCount >= layout.minItems) &&
    (layout.multipleOf === undefined || itemCount % layout.multipleOf === 0);
}

const MAX_PACKET_SECTION_ID = 30;

export function encodeSectionPacket<Id extends number>(
  schema: SegWirePacketSchema<Id>, headerWords: readonly number[], sections: readonly WireSection[], shared: boolean,
): AlignedBuffer8 {
  let prevId = 0, presentMask = 0;
  for (const sec of sections) {
    if (sec.secId <= prevId) throw new Error(`${schema.format} encode: section IDs not strictly increasing (${prevId} -> ${sec.secId})`);
    const spec = findSectionSpec(schema, sec.secId);
    if (!spec || sec.secId < 1 || sec.secId > MAX_PACKET_SECTION_ID) throw new Error(`${schema.format} encode: unknown section ID ${sec.secId}`);
    if (!matchesSectionLayout(spec.layout, sec.itemCount, sec.byteLength)) throw new Error(`${schema.format} encode: invalid ${spec.name} layout`);
    prevId = sec.secId;
    presentMask |= 1 << sec.secId;
  }
  for (const spec of schema.sections) {
    if (spec.required && (presentMask & (1 << spec.id)) === 0) throw new Error(`${schema.format} encode: missing required section ${spec.name}`);
  }
  return encodeSectionWire(schema.magic, schema.major, schema.minor, headerWords, sections, shared);
}

export function decodeSectionPacket<Id extends number>(
  schema: SegWirePacketSchema<Id>, buf: AlignedBuffer8, validateHeader?: (dv: DataView) => void,
): DecodedSectionPacket<Id> {
  const dv = readSectionHeader(buf, schema.format, schema.magic, schema.major, schema.minor);
  validateHeader?.(dv);
  const sectionCount = dv.getUint32(schema.sectionCountOffset, true);
  const directory = new SectionDirectory(dv, schema.format, sectionCount);
  const slotCount = MAX_PACKET_SECTION_ID + 1;
  const stringSlots = new Array<ReadonlyStringTable | undefined>(slotCount);
  const i32Slots = new Array<Int32Array | undefined>(slotCount);
  const u32Slots = new Array<Uint32Array | undefined>(slotCount);
  const customSlots = new Array<DecodedSectionSpan | undefined>(slotCount);
  const counts = new Uint32Array(slotCount);
  let presentMask = 0;

  for (let i = 0; i < sectionCount; i++) {
    const { secId, itemCount, secOff, secLen } = directory.read(i);
    const spec = findSectionSpec(schema, secId);
    if (!spec || secId < 1 || secId > MAX_PACKET_SECTION_ID) throw new Error(`${schema.format} decode: unknown section ID ${secId}`);
    const { layout } = spec;
    if (!matchesSectionLayout(layout, itemCount, secLen)) {
      throw new Error((layout.kind === "i32" || layout.kind === "u32") && layout.countError ? layout.countError : `${schema.format} decode: corrupt ${spec.name}`);
    }
    if (layout.kind === "strings") {
      const offsetsBytes = (itemCount + 1) * 4, offsets = viewUint32(buf, secOff, itemCount + 1), utf8Len = secLen - offsetsBytes;
      verifyOffsets(offsets, utf8Len);
      stringSlots[secId] = new FrozenStringTable(offsets, viewUint8(buf, secOff + offsetsBytes, utf8Len));
    } else if (layout.kind === "u32") u32Slots[secId] = viewUint32(buf, secOff, secLen >>> 2);
    else if (layout.kind === "custom") customSlots[secId] = { itemCount, secOff, secLen };
    else i32Slots[secId] = viewInt32(buf, secOff, secLen >>> 2);
    counts[secId] = itemCount;
    presentMask |= 1 << secId;
  }
  for (const spec of schema.sections) {
    if (spec.required && (presentMask & (1 << spec.id)) === 0) throw new Error(`${schema.format} decode: missing required section`);
  }
  const opt = <T>(slots: readonly (T | undefined)[], id: number): T | undefined =>
    id >= 1 && id <= MAX_PACKET_SECTION_ID ? slots[id] : undefined;
  const req = <T>(slots: readonly (T | undefined)[], id: number): T => {
    const val = opt(slots, id);
    if (val === undefined) throw new Error(`${schema.format} decode: missing required section`);
    return val;
  };
  return {
    dv, strings: (id) => opt(stringSlots, id), requireStrings: (id) => req(stringSlots, id),
    i32: (id) => opt(i32Slots, id), requireI32: (id) => req(i32Slots, id),
    u32: (id) => opt(u32Slots, id), requireU32: (id) => req(u32Slots, id),
    custom: (id) => opt(customSlots, id), requireCustom: (id) => req(customSlots, id),
    itemCount: (id) => (id >= 1 && id <= MAX_PACKET_SECTION_ID && (presentMask & (1 << id)) !== 0 ? counts[id]! : undefined),
  };
}

export function readSectionHeader(
  buf: AlignedBuffer8, format: string, expectedMagic: number, expectedMajor: number, maxMinor: number,
): DataView {
  if (buf.byteLength < HEADER_BYTES || buf.byteLength > buf.buffer.byteLength) {
    throw new Error(`${format} decode: buffer too small (${buf.byteLength} bytes)`);
  }
  const dv = viewDataView(buf, 0, buf.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== expectedMagic) throw new Error(`${format} decode: bad magic 0x${magic.toString(16)}`);
  const version = dv.getUint32(4, true);
  const major = version >>> 16;
  const minor = version & 0xffff;
  if (major !== expectedMajor || minor > maxMinor) {
    throw new Error(`${format} decode: unsupported version ${major}.${minor}`);
  }
  return dv;
}

export class SectionDirectory {
  private readonly dv: DataView;
  private readonly format: string;
  private prevId = 0;
  private prevAlignedEnd: number;

  constructor(dv: DataView, format: string, count: number) {
    const end = HEADER_BYTES + count * ENTRY_BYTES;
    if (end > dv.byteLength) throw new Error(`${format} decode: section directory truncated`);
    this.dv = dv;
    this.format = format;
    this.prevAlignedEnd = alignUp8(end);
  }

  read(i: number): { secId: number; itemCount: number; secOff: number; secLen: number } {
    const entry = HEADER_BYTES + i * ENTRY_BYTES;
    const dv = this.dv;
    const secId = dv.getUint32(entry, true);
    const itemCount = dv.getUint32(entry + 4, true);
    const secOff = dv.getUint32(entry + 8, true);
    const secLen = dv.getUint32(entry + 12, true);
    if (secId <= this.prevId) {
      throw new Error(`${this.format} decode: section IDs not strictly increasing (${this.prevId} -> ${secId})`);
    }
    if ((secOff & 7) !== 0) {
      throw new Error(`${this.format} decode: section ${secId} offset ${secOff} is not 8-byte aligned`);
    }
    if (secOff < this.prevAlignedEnd || secOff + secLen > dv.byteLength) {
      throw new Error(`${this.format} decode: section ${secId} out of bounds [${secOff}, ${secOff + secLen})`);
    }
    // All LTRE and LPRG records occupy at least one word. Wider typed
    // records also check their exact stride before exposing the view.
    if (itemCount * 4 > secLen) throw new Error(`${this.format} decode: section ${secId} item count exceeds extent`);
    this.prevId = secId;
    this.prevAlignedEnd = alignUp8(secOff + secLen);
    return { secId, itemCount, secOff, secLen };
  }
}

/** Shared by the string and blob pools. Offsets are relative to the data area. */
export function verifyOffsets(offsets: Uint32Array, bytes: number): void {
  if (offsets[0] !== 0 || offsets[offsets.length - 1] !== bytes) throw new Error("invalid offset endpoints");
  for (let i = 1; i < offsets.length; i++) {
    if (offsets[i]! < offsets[i - 1]!) throw new Error("decreasing offsets");
  }
}
