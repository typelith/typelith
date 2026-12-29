// Typed cell readers for generated decoders: `r.int(0)`, `r.textOrNull(2)`, … by column
// index, no reflection.

import { SqlError } from "./errors.js";
import type { ColumnInfo, RowBatch } from "../drivers/driver.js";
import type { Cell } from "./values.js";

const MAX_SAFE = 9007199254740991;
const MIN_SAFE = -9007199254740991;

function describe(v: Cell): string {
  if (v === null) return "null";
  if (typeof v === "number") return "number " + String(v);
  if (typeof v === "bigint") return "integer " + String(v);
  if (typeof v === "string") return "text";
  if (typeof v === "boolean") return "boolean";
  return "blob";
}

// Require a calendar date and a valid civil time before applying the offset.
// Date.parse alone normalizes e.g. 29 February of a common year into March.
const DATE_FORMAT = "date (ISO 8601 text or epoch milliseconds)";
// Years outside 0..9999 have a sign and six digits, as Date.toISOString writes them.
const DATE = /^((?:[+-]\d{6}|\d{4})-\d\d-\d\d)(?:[Tt ]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)([Zz]|[+-](?:[01]\d|2[0-3])(?::?[0-5]\d)?)?)?$/;

function parseDateText(text: string): Date {
  const m = DATE.exec(text.trim());
  if (!m) return new Date(NaN);
  const day = new Date(m[1]! + "T00:00:00Z");
  if (Number.isNaN(day.getTime()) || day.toISOString().split("T")[0] !== m[1]) return new Date(NaN);
  if (!m[2]) return day;
  const zone = m[3] ?? "Z";
  return new Date(m[1] + "T" + m[2] + (zone.length === 3 ? zone + ":00" : zone.toUpperCase()));
}

/** Reads the current row of a batch. One reader is reused for every row of a result. */
export class RowReader {
  readonly #query: string | null;
  readonly #columns: readonly ColumnInfo[];
  #batch: RowBatch | null = null;
  #row = 0;

  constructor(query: string | null, columns: readonly ColumnInfo[]) {
    this.#query = query;
    this.#columns = columns;
  }

  /** Points the reader at row `row` of `batch` (used by the core and by tests that drive decoders directly). */
  seek(batch: RowBatch, row: number): void {
    this.#batch = batch;
    this.#row = row;
  }

  get columnCount(): number {
    return this.#batch === null ? this.#columns.length : this.#batch.columns.length;
  }

  columnName(i: number): string {
    const c: ColumnInfo | undefined = this.#columns[i];
    return c === undefined ? "#" + String(i) : c.name;
  }

  /** The raw cell. */
  cell(i: number): Cell {
    const batch = this.#batch;
    const col: readonly Cell[] | undefined = batch === null ? undefined : batch.columns[i];
    if (col === undefined) throw this.#fail(i, "no such column");
    const v: Cell | undefined = col[this.#row];
    return v === undefined ? null : v;
  }

  #fail(i: number, message: string): SqlError {
    const where = "column " + String(i) + " (" + this.columnName(i) + ")";
    const text = this.#query === null ? where + ": " + message : this.#query + ": " + where + ": " + message;
    return new SqlError("other", text, { query: this.#query });
  }

  #mismatch(i: number, expected: string, v: Cell): SqlError {
    return this.#fail(i, "expected " + expected + ", got " + describe(v));
  }

  #required<T>(i: number, value: T | null, expected: string): T {
    if (value === null) throw this.#mismatch(i, expected, null);
    return value;
  }

  int(i: number): number { return this.#required(i, this.intOrNull(i), "integer"); }
  intOrNull(i: number): number | null {
    const v = this.cell(i);
    if (v === null || (typeof v === "number" && Number.isSafeInteger(v))) return v;
    if (typeof v !== "bigint") throw this.#mismatch(i, "integer", v);
    if (v > MAX_SAFE || v < MIN_SAFE) throw this.#fail(i, "integer " + String(v) + " is outside the safe integer range; read it as bigint");
    return Number(v);
  }

  int64(i: number): bigint { return this.#required(i, this.int64OrNull(i), "integer"); }
  int64OrNull(i: number): bigint | null {
    const v = this.cell(i);
    if (v === null || typeof v === "bigint") return v;
    if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
    throw this.#mismatch(i, "integer", v);
  }

  int64Text(i: number): string { return this.#required(i, this.int64TextOrNull(i), "integer"); }
  int64TextOrNull(i: number): string | null {
    const v = this.int64OrNull(i);
    return v === null ? null : String(v);
  }

  real(i: number): number { return this.#required(i, this.realOrNull(i), "number"); }
  realOrNull(i: number): number | null {
    const v = this.cell(i);
    if (v === null || typeof v === "number") return v;
    if (typeof v === "bigint") return Number(v);
    throw this.#mismatch(i, "number", v);
  }

  text(i: number): string { return this.#required(i, this.textOrNull(i), "text"); }
  textOrNull(i: number): string | null {
    const v = this.cell(i);
    if (v === null || typeof v === "string") return v;
    throw this.#mismatch(i, "text", v);
  }

  blob(i: number): Uint8Array { return this.#required(i, this.blobOrNull(i), "blob"); }
  blobOrNull(i: number): Uint8Array | null {
    const v = this.cell(i);
    if (v === null || v instanceof Uint8Array) return v;
    throw this.#mismatch(i, "blob", v);
  }

  bool(i: number): boolean { return this.#required(i, this.boolOrNull(i), "boolean (0 or 1)"); }
  boolOrNull(i: number): boolean | null {
    const v = this.cell(i);
    if (v === null || typeof v === "boolean") return v;
    if (v === 0 || v === 0n) return false;
    if (v === 1 || v === 1n) return true;
    throw this.#mismatch(i, "boolean (0 or 1)", v);
  }

  date(i: number): Date { return this.#required(i, this.dateOrNull(i), DATE_FORMAT); }
  dateOrNull(i: number): Date | null {
    const v = this.cell(i);
    if (v === null) return null;
    const d = typeof v === "string" ? parseDateText(v) : new Date(typeof v === "number" ? v : typeof v === "bigint" ? this.int(i) : NaN);
    if (Number.isNaN(d.getTime())) throw this.#mismatch(i, DATE_FORMAT, v);
    return d;
  }
}
