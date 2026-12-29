// AUTO-GENERATED from tools/wire/sab-schemas.ts (SqlRowBatch, lith::sab). DO NOT EDIT.
// Regenerate: node tools/gen.mjs --only sab

import { BytePool, openSabPacket, type SabSectionSpec } from "../sab-wire.gen.js";
export { BytePool };

export const SQL_ROW_BATCH_MAGIC = 0x3142444c;
export const SQL_ROW_BATCH_VERSION = 0x000183ac;
export const SQL_ROW_BATCH_HEADER_BYTES = 144;

const SQL_ROW_BATCH_SECTIONS: readonly SabSectionSpec[] = [
  { name: "column_kinds", stride: 1 },
  { name: "null_bitmap", stride: 4 },
  { name: "cell_tags", stride: 1 },
  { name: "numbers", stride: 8 },
  { name: "wide_integers", stride: 8 },
  { name: "strings", stride: 0 },
  { name: "blobs", stride: 0 },
];

/** One validated SqlRowBatch packet, read in place. Throws a RangeError on a wrong magic, version or directory. */
export class SqlRowBatchReader {
  readonly rows: number;
  readonly columns: number;
  readonly done: number;
  readonly generation: number;
  readonly columnKinds: Uint8Array;
  readonly nullBitmap: Uint32Array;
  readonly cellTags: Uint8Array;
  readonly numbers: Float64Array;
  readonly wideIntegers: Int32Array;
  readonly strings: BytePool;
  readonly blobs: BytePool;
  constructor(buffer: ArrayBufferLike, base: number = 0) {
    const packet = openSabPacket(buffer, base, "SqlRowBatch", SQL_ROW_BATCH_MAGIC, SQL_ROW_BATCH_VERSION, SQL_ROW_BATCH_SECTIONS);
    this.rows = packet.headerWord(0);
    this.columns = packet.headerWord(1);
    this.done = packet.headerWord(2);
    this.generation = packet.headerWord(3);
    this.columnKinds = packet.fixedU8(0);
    this.nullBitmap = packet.fixedU32(1);
    this.cellTags = packet.fixedU8(2);
    this.numbers = packet.fixedF64(3);
    this.wideIntegers = packet.fixedI64(4);
    this.strings = packet.pool(5);
    this.blobs = packet.pool(6);
  }
}

/** lith::sab enumeration `SqlValueTag` (tools/wire/sab-schemas.ts). */
export const SqlValueTag = {
  Null: 0,
  Integer: 1,
  Int64: 2,
  Real: 3,
  Text: 4,
  Blob: 5,
  Mixed: 6,
  Bool: 7,
  Date: 8,
} as const;
export type SqlValueTag = (typeof SqlValueTag)[keyof typeof SqlValueTag];
