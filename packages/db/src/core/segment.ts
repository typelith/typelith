// The SharedArrayBuffer packets every native backend shares (crates/lith-db/src/{batch,bind}.rs): one SqlRowBatch
// decoder for SQLite, PostgreSQL and MySQL rows, and one SqlParameters encoder for their parameters. The wire layout
// (magic, version, header words, sections, and SqlValueTag cell/parameter tags) is generated from tools/wire/sab-schemas.ts
// (*.gen.ts / *.gen.rs); this file only maps cells to values.
//
// 64-bit integers cross exactly. An INT64 cell (the column holds a value outside ±(2^53 − 1)) is rebuilt from its two
// 32-bit halves: a value in the safe range reads as `number`, any other as `bigint`. A parameter that is a safe-integer
// `number` binds as INTEGER, a `bigint` as INT64 (both as a little-endian i64; outside the i64 range is an error).
import { SqlError } from "./errors.js";
import type { RowBatch } from "../drivers/driver.js";
import type { Cell, Value } from "./values.js";
import { SqlRowBatchReader, SqlValueTag } from "../wire/sql-row-batch.gen.js";
import { writeSqlParameters } from "../wire/sql-parameters.gen.js";

const NULL = SqlValueTag.Null;
const INTEGER = SqlValueTag.Integer;
const INT64 = SqlValueTag.Int64;
const REAL = SqlValueTag.Real;
const TEXT = SqlValueTag.Text;
const BLOB = SqlValueTag.Blob;
const MIXED = SqlValueTag.Mixed;
const BOOL = SqlValueTag.Bool;
const DATE = SqlValueTag.Date;

const TWO_32 = 4294967296;
const MIN_I64 = -9223372036854775808n;
const MAX_I64 = 9223372036854775807n;

/** The exact signed 64-bit integer of two's-complement halves: a `number` when safe, else a `bigint`. */
export function int64(high: number, low: number): number | bigint {
  const hi = high | 0;
  const lo = low >>> 0;
  // hi · 2^32 is exact; if the true sum is safe the float sum is too, and an unsafe one never rounds into the safe range
  const n = hi * TWO_32 + lo;
  if (Number.isSafeInteger(n)) return n;
  return BigInt(hi) * 4294967296n + BigInt(lo);
}

/** Whether the packet ends its cursor (header word `done`). */
export function segmentDone(buffer: SharedArrayBuffer): boolean {
  return new SqlRowBatchReader(buffer).done === 1;
}

/** Column-major cells of one SqlRowBatch of cursor `generation` with `width` columns. */
export function decodeSegment(buffer: SharedArrayBuffer, generation: number, width: number): RowBatch {
  // Only the driver holds the SAB, from the native return until decode finishes. No user callbacks run inside the lease.
  let batch: SqlRowBatchReader;
  try {
    batch = new SqlRowBatchReader(buffer);
  } catch {
    throw new SqlError("other", "invalid row segment");
  }
  const rows = batch.rows;
  if (batch.columns !== width || batch.generation !== generation) throw new SqlError("other", "invalid row segment");
  const kinds = batch.columnKinds;
  const nulls = batch.nullBitmap;
  const cells = batch.cellTags;
  const numbers = batch.numbers;
  const wide = batch.wideIntegers;
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const words = (rows + 31) >> 5;
  const columns: Cell[][] = [];
  let number = 0;
  let cell = 0;
  let int64s = 0;
  let text = 0;
  let blob = 0;
  for (let c = 0; c < width; c++) {
    const kind = kinds[c]!;
    const column: Cell[] = [];
    for (let r = 0; r < rows; r++) {
      let tag = kind;
      if (kind === MIXED) tag = cells[cell + r]!;
      else if (((nulls[c * words + (r >> 5)]! >>> (r & 31)) & 1) === 1) tag = NULL;
      if (tag === NULL) column.push(null);
      else if (tag === INTEGER || tag === REAL) column.push(numbers[number + r]!);
      else if (tag === INT64) {
        column.push(int64(wide[int64s + 1]!, wide[int64s]!));
        int64s += 2;
      } else if (tag === TEXT) column.push(decoder.decode(batch.strings.item(text++)));
      else if (tag === BLOB) column.push(batch.blobs.item(blob++).slice());
      else throw new SqlError("other", "unknown cell tag " + String(tag));
    }
    if (kind === INTEGER || kind === REAL || kind === MIXED) number += rows;
    if (kind === MIXED) cell += rows;
    columns.push(column);
  }
  return { rowCount: rows, columns };
}

function eight(write: (view: DataView) => void): Uint8Array {
  const part = new Uint8Array(8);
  write(new DataView(part.buffer));
  return part;
}

// A parameter packet is private until READY. The backend snapshots and validates both sections before replacing any
// binding, including the implicit NULL tail.
export function parameters(args: readonly Value[]): SharedArrayBuffer {
  const n = args.length;
  const tags = new Uint8Array(n);
  const parts: Uint8Array[] = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < n; i++) {
    const v = args[i];
    let part: Uint8Array;
    if (v === null) {
      tags[i] = NULL;
      part = new Uint8Array(0);
    } else if (typeof v === "number") {
      if (Number.isSafeInteger(v)) {
        tags[i] = INTEGER;
        const hi = Math.floor(v / TWO_32);
        part = eight((d) => { d.setUint32(0, v - hi * TWO_32, true); d.setInt32(4, hi, true); });
      } else {
        tags[i] = REAL;
        part = eight((d) => d.setFloat64(0, v, true));
      }
    } else if (typeof v === "bigint") {
      if (v < MIN_I64 || v > MAX_I64) throw new SqlError("other", "cannot bind " + String(v) + ": outside the 64-bit integer range");
      tags[i] = INT64;
      const u = BigInt.asUintN(64, v);
      part = eight((d) => { d.setUint32(0, Number(u & 0xffffffffn), true); d.setUint32(4, Number(u >> 32n), true); });
    } else if (typeof v === "boolean") {
      tags[i] = BOOL;
      part = new Uint8Array([v ? 1 : 0]);
    } else if (typeof v === "string") {
      tags[i] = TEXT;
      part = encoder.encode(v);
    } else if (v instanceof Date) {
      const ms = v.getTime();
      if (Number.isNaN(ms)) throw new SqlError("other", "cannot bind an invalid Date");
      tags[i] = DATE;
      part = eight((d) => d.setFloat64(0, ms, true));
    } else if (v instanceof Uint8Array) {
      tags[i] = BLOB;
      part = v;
    } else throw new SqlError("other", "cannot bind undefined");
    parts.push(part);
  }
  return writeSqlParameters({ valueTags: tags, values: parts });
}
