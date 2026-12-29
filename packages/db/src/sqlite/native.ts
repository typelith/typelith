// @typelith/db/sqlite owns the native SQLite driver. The program’s
// liblith.a ("lith": { "lib" }) must contain the lith-db-sqlite crate, otherwise the import is an unknown module.
//
// Rows cross the boundary column-major via SqlRowBatchSegment and parameters via one bindBatch segment; both layouts are shared
// with the server backends (crates/lith-db/src/{batch,bind}.rs, decoded and encoded in ../segment.ts).
// 64-bit integers are exact: an INT64 cell or a last insert id outside ±(2^53 − 1) reads as `bigint`, a `bigint` parameter
// binds as INT64.

import { Database as NativeDatabase, SqliteFailure, sqliteDetail, preparedMeta, type Statement as NativeStatement } from "lith:native:db_sqlite";
import { SqlError, type Database, type ExecResult, type Schema, type SqlErrorKind, type SyncDatabase, type Value } from "../index.js";
import {
  sqliteError, asyncDriver, createDatabase, createSyncDatabase,
  type ColumnInfo, type RowBatch, type StatementInfo, type SyncDriver, type SyncDriverCursor, type SyncDriverStatement,
} from "../drivers/driver-api.js";
import { decodeSegment, int64, parameters, segmentDone } from "../core/segment.js";
import { BytePool } from "../wire/sql-row-batch.gen.js";

/** Options of `open` / `openSync`. */
export interface SqliteOpenOptions {
  readonly schema: Schema;
  /** Apply pending migrations while opening (default true; false with `readonly`). */
  readonly migrate?: boolean | undefined;
  /** Switch the file to write-ahead logging, so readers and the one writer do not block each other (default: leave the file as it is). */
  readonly wal?: boolean | undefined;
  /** How long a statement waits for another connection's lock before it fails with `busy` (default 0). The wait blocks this thread. */
  readonly busyTimeoutMs?: number | undefined;
  /** Open an existing database for reading only: nothing is created, migrated or written. */
  readonly readonly?: boolean | undefined;
}

function mapError(e: unknown): SqlError {
  if (e instanceof SqlError) return e;
  if (e instanceof SqliteFailure) {
    const detail = sqliteDetail(e);
    return sqliteError(detail.kindCode as SqlErrorKind, detail.sqliteExtendedCode, detail.constraint, detail.message);
  }
  return new SqlError("other", e instanceof Error ? e.message : String(e));
}

function describe(stmt: NativeStatement): StatementInfo {
  const meta = preparedMeta(stmt);
  // Four strings per column (name, declared type, table, column) in one pool (crates/lith-db batch::Pool::owned).
  const names = new BytePool(meta.columnNames, 0, 4 * meta.columnCount, meta.columnNames.byteLength);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const columns: ColumnInfo[] = [];
  for (let i = 0; i < 4 * meta.columnCount; i += 4) {
    columns.push({
      name: decoder.decode(names.item(i)),
      declaredType: decoder.decode(names.item(i + 1)) || null,
      table: decoder.decode(names.item(i + 2)) || null,
      column: decoder.decode(names.item(i + 3)) || null,
    });
  }
  return { columns, paramCount: meta.parameterCount, readonly: meta.readonly };
}

class NativeCursor implements SyncDriverCursor {
  readonly #owner: NativeSqliteStatement;
  readonly #generation: number;
  #open = true;
  constructor(owner: NativeSqliteStatement, generation: number) {
    this.#owner = owner;
    this.#generation = generation;
  }
  next(maxRows: number): RowBatch | null {
    if (!this.#open) return null;
    try {
      const buffer = this.#owner.stmt.nextBatch(this.#generation, maxRows);
      const batch = decodeSegment(buffer, this.#generation, this.#owner.info.columns.length);
      if (segmentDone(buffer)) this.#open = false;
      return batch.rowCount === 0 ? null : batch;
    } catch (e) {
      this.close();
      throw mapError(e);
    }
  }
  close(): void {
    if (!this.#open) return;
    this.#open = false;
    this.#owner.stmt.release(this.#generation);
  }
}

class NativeSqliteStatement implements SyncDriverStatement {
  readonly stmt: NativeStatement;
  readonly info: StatementInfo;
  constructor(stmt: NativeStatement) {
    this.stmt = stmt;
    this.info = describe(stmt);
  }
  query(args: readonly Value[]): SyncDriverCursor {
    try {
      return new NativeCursor(this, this.stmt.bindBatch(parameters(args)));
    } catch (e) {
      throw mapError(e);
    }
  }
  execute(args: readonly Value[]): ExecResult {
    try {
      this.stmt.bindBatch(parameters(args));
      const done = this.stmt.execute();
      return { rowsAffected: done.rowsAffected, lastInsertId: int64(done.insertIdHigh, done.insertIdLow) };
    } catch (e) {
      throw mapError(e);
    }
  }
  close(): void { this.stmt.finalize(); }
}

class NativeSqliteDriver implements SyncDriver {
  readonly dialect = "sqlite" as const;
  readonly #db: NativeDatabase;
  constructor(path: string, readonly: boolean, wal: boolean, busyTimeoutMs: number) {
    let db: NativeDatabase;
    try {
      db = new NativeDatabase(path, readonly, wal, busyTimeoutMs);
    } catch (e) {
      const err = mapError(e);
      throw new SqlError("connection", "cannot open " + path + ": " + err.message, { code: err.code });
    }
    this.#db = db;
    // node:sqlite opens with enableForeignKeyConstraints; SQLite's own default is off
    this.exec("pragma foreign_keys = on");
  }
  prepare(sql: string): SyncDriverStatement {
    let stmt: NativeStatement;
    try {
      stmt = this.#db.prepare(sql);
    } catch (e) {
      throw mapError(e);
    }
    return new NativeSqliteStatement(stmt);
  }
  exec(script: string): void {
    try {
      this.#db.exec(script);
    } catch (e) {
      throw mapError(e);
    }
  }
  close(): void {
    try {
      this.#db.close();
    } catch (e) {
      throw mapError(e);
    }
  }
}

/** The raw driver, for tools and tests that work at L1 (`nodeSqliteDriver` on Node). */
export function nativeSqliteDriver(path: string): SyncDriver {
  // no WAL, no busy wait: the same as node:sqlite's defaults
  return new NativeSqliteDriver(path, false, false, 0);
}

function checkedDriver(path: string, options: SqliteOpenOptions): SyncDriver {
  if (options.schema.dialect !== "sqlite") {
    throw new SqlError("other", "@typelith/db/sqlite: the schema is for " + options.schema.dialect);
  }
  const readonly = options.readonly === true;
  const wal = options.wal === true;
  const timeout = options.busyTimeoutMs ?? 0;
  if (!Number.isInteger(timeout) || timeout < 0 || timeout > 0x7fffffff) {
    throw new RangeError("@typelith/db/sqlite: busyTimeoutMs must be an integer from 0 to 2147483647, not " + String(timeout));
  }
  if (readonly && wal) throw new TypeError("@typelith/db/sqlite: a readonly connection cannot switch the file to WAL; set `wal` where the file is written");
  if (readonly && options.migrate === true) throw new TypeError("@typelith/db/sqlite: a readonly connection cannot migrate; open it for writing first");
  return new NativeSqliteDriver(path, readonly, wal, timeout);
}

const migrates = (options: SqliteOpenOptions): boolean => options.migrate !== false && options.readonly !== true;

/** Opens (creating if needed) the SQLite database at `path` (":memory:" for an in-memory one); migrates unless `migrate: false` or `readonly`. */
export async function open(path: string, options: SqliteOpenOptions): Promise<Database> {
  const db = createDatabase(asyncDriver(checkedDriver(path, options)), options.schema);
  if (migrates(options)) {
    try {
      await db.migrate();
    } catch (e) {
      await db.close();
      throw e;
    }
  }
  return db;
}

/** Synchronous variant of `open`. */
export function openSync(path: string, options: SqliteOpenOptions): SyncDatabase {
  const db = createSyncDatabase(checkedDriver(path, options), options.schema);
  if (migrates(options)) {
    try {
      db.migrate();
    } catch (e) {
      db.close();
      throw e;
    }
  }
  return db;
}
