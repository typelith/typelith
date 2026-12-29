// PostgreSQL and MySQL share the L1 driver. Each Database leases one connection,
// including during migrations, transactions and nested savepoints.
//
// Every native call is one boundary crossing: rows arrive as the SqlRowBatchSegment the SQLite backend uses, parameters leave
// as one bindBatch segment (./segment.ts), and the asynchronous calls are static completions on the handle classes.

import { createDatabase } from "../core/database.js";
import type { ColumnInfo, Driver, DriverCursor, DriverStatement, MigrationLock, RowBatch, StatementInfo } from "./driver.js";
import { SqlError, type CallOptions, type Database, type Dialect, type ExecResult, type Schema, type SqlErrorKind, type Value } from "../index.js";
import { decodeSegment, parameters, segmentDone } from "../core/segment.js";

export interface Options { schema: Schema; maxConnections?: number }
export interface Backend {
  session(): Session;
  close(): Promise<void>;
}
export interface Session {
  connect(): Promise<void>;
  exec(sql: string): Promise<void>;
  statement(sql: string): Prepared;
  close(): Promise<void>;
}
export interface Prepared {
  describe(): Promise<string[]>;
  query(params: SharedArrayBuffer): number;
  read(generation: number, limit: number): Promise<SharedArrayBuffer>;
  execute(params: SharedArrayBuffer): Promise<ExecResult>;
  /** Cancels the `execute` in flight. */
  interrupt(): void;
  release(generation: number): void;
  close(): void;
}

export function failure(kind: string, message: string, errno: number, state: string, constraint?: string): SqlError {
  const code: string | number | null = errno !== 0 ? errno : state !== "" ? state : null;
  return new SqlError(kind as SqlErrorKind, message, constraint === undefined ? { code } : { code, constraint });
}

function sqlError(e: unknown): SqlError {
  if (e instanceof SqlError) return e;
  return new SqlError("other", e instanceof Error ? e.message : String(e));
}

/** MySQL's LAST_INSERT_ID() (unsigned 64-bit) from its two 32-bit halves: a number when safe, else a bigint. */
function insertId(high: number, low: number): number | bigint {
  const hi = high >>> 0;
  const lo = low >>> 0;
  // hi · 2^32 is exact; a true sum beyond 2^53 never rounds into the safe range
  const n = hi * 4294967296 + lo;
  if (Number.isSafeInteger(n)) return n;
  return BigInt(hi) * 4294967296n + BigInt(lo);
}

// Native handles are module-specific. Keep every call on its concrete handle
// in the driver, and share the session lifecycle, error and result conversions.
interface ServerOps<S, T> {
  session(): S;
  close(): Promise<void>;
  connect(s: S): Promise<void>;
  exec(s: S, sql: string): Promise<void>;
  disconnect(s: S): Promise<void>;
  statement(s: S, sql: string): T;
  describe(t: T): Promise<string[]>;
  query(t: T, params: SharedArrayBuffer): number;
  read(t: T, generation: number, limit: number): Promise<SharedArrayBuffer>;
  execute(t: T, params: SharedArrayBuffer): Promise<{ rowsAffected: number; hasInsertId: boolean; insertIdHigh: number; insertIdLow: number }>;
  interrupt(t: T): void;
  release(t: T, generation: number): void;
  finalize(t: T): void;
  detail(e: unknown): unknown;
}

export function createServerBackend<S, T>(ops: ServerOps<S, T>): Backend {
  async function run<R>(op: () => Promise<R>): Promise<R> {
    try { return await op(); } catch (e) { throw ops.detail(e); }
  }
  function session(): Session {
    const s = ops.session();
    return {
      connect: () => run(() => ops.connect(s)),
      exec: sql => run(() => ops.exec(s, sql)),
      close: () => run(() => ops.disconnect(s)),
      statement: sql => {
        const t = ops.statement(s, sql);
        return {
          describe: () => run(() => ops.describe(t)),
          query: params => {
            try { return ops.query(t, params); } catch (e) { throw ops.detail(e); }
          },
          read: (generation, limit) => run(() => ops.read(t, generation, limit)),
          execute: async params => {
            const done = await run(() => ops.execute(t, params));
            return { rowsAffected: done.rowsAffected, lastInsertId: done.hasInsertId ? insertId(done.insertIdHigh, done.insertIdLow) : null };
          },
          interrupt: () => ops.interrupt(t),
          release: generation => ops.release(t, generation),
          close: () => ops.finalize(t),
        };
      },
    };
  }
  return { session, close: () => run(() => ops.close()) };
}

class Cursor implements DriverCursor {
  readonly #stmt: Prepared;
  readonly #width: number;
  readonly #generation: number;
  readonly #signal: AbortSignal | undefined;
  // releasing cancels a statement that is still running, and the read waiting on it fails
  readonly #abort = (): void => this.#stmt.release(this.#generation);
  #done = false;
  constructor(stmt: Prepared, width: number, generation: number, signal: AbortSignal | undefined) {
    this.#stmt = stmt;
    this.#width = width;
    this.#generation = generation;
    this.#signal = signal;
    signal?.addEventListener("abort", this.#abort, { once: true });
  }
  async next(maxRows: number): Promise<RowBatch | null> {
    if (this.#done) return null;
    if (!Number.isInteger(maxRows) || maxRows < 1 || maxRows > 4294967295) throw new RangeError("invalid batch size");
    let batch: RowBatch;
    try {
      const buffer = await this.#stmt.read(this.#generation, maxRows);
      batch = decodeSegment(buffer, this.#generation, this.#width);
      if (segmentDone(buffer)) this.#finish();
    } catch (e) {
      await this.close();
      throw sqlError(e);
    }
    return batch.rowCount === 0 ? null : batch;
  }
  async close(): Promise<void> {
    if (this.#done) return;
    this.#finish();
    this.#stmt.release(this.#generation);
  }
  #finish(): void {
    this.#done = true;
    this.#signal?.removeEventListener("abort", this.#abort);
  }
}

class Statement implements DriverStatement {
  readonly #stmt: Prepared;
  readonly info: StatementInfo;
  constructor(stmt: Prepared, names: string[]) {
    this.#stmt = stmt;
    const columns: ColumnInfo[] = [];
    for (const name of names) columns.push({ name, declaredType: null, table: null, column: null });
    this.info = { columns, paramCount: null };
  }
  async query(args: readonly Value[], options?: CallOptions): Promise<DriverCursor> {
    let generation: number;
    try { generation = this.#stmt.query(parameters(args)); } catch (e) { throw sqlError(e); }
    return new Cursor(this.#stmt, this.info.columns.length, generation, options?.signal);
  }
  async execute(args: readonly Value[], options?: CallOptions): Promise<ExecResult> {
    const signal = options?.signal;
    const abort = (): void => this.#stmt.interrupt();
    try {
      const done = this.#stmt.execute(parameters(args));
      signal?.addEventListener("abort", abort, { once: true });
      return await done;
    } catch (e) {
      throw sqlError(e);
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }
  // Ends the statement's open cursors: one left unread would otherwise keep its producer, and the session, busy.
  async close(): Promise<void> {
    this.#stmt.close();
  }
}

class Connection implements Driver {
  readonly dialect: Dialect;
  readonly #session: Session;
  constructor(session: Session, dialect: Dialect) {
    this.#session = session;
    this.dialect = dialect;
  }
  async prepare(sql: string): Promise<DriverStatement> {
    const stmt = this.#session.statement(sql);
    try { return new Statement(stmt, await stmt.describe()); } catch (e) { throw sqlError(e); }
  }
  async exec(script: string): Promise<void> {
    try { await this.#session.exec(script); } catch (e) { throw sqlError(e); }
  }
  // Session-level locks: Session.close drops every one before the connection goes back to the pool, so a
  // migration that fails before release() cannot leave the lock on a pooled connection.
  async migrationLock(): Promise<MigrationLock> {
    if (this.dialect === "pg") {
      await this.exec("SELECT pg_advisory_lock(1818850408)");
      return { release: () => this.exec("SELECT pg_advisory_unlock(1818850408)") };
    }
    const stmt = await this.prepare("SELECT GET_LOCK('_lith_migrations', 30)");
    const cursor = await stmt.query([]);
    try {
      const row = await cursor.next(1);
      if (row === null || row.columns[0]?.[0] !== 1) throw new SqlError("busy", "migration lock unavailable");
    } finally {
      await cursor.close();
      await stmt.close();
    }
    return { release: () => this.exec("SELECT RELEASE_LOCK('_lith_migrations')") };
  }
  async close(): Promise<void> {
    try { await this.#session.close(); } catch (e) { throw sqlError(e); }
  }
}

export class BasePool {
  readonly #pool: Backend;
  readonly #schema: Schema;
  #closed = false;
  constructor(url: string, options: Options, kind: Dialect, create: (url: string, max: number) => Backend) {
    const max = options.maxConnections ?? 10;
    if (!Number.isInteger(max) || max < 1 || max > 65535) throw new RangeError("invalid pool size");
    const dialect = options.schema.dialect;
    if (kind !== dialect || !(dialect === "mysql" && url.startsWith("mysql://")) &&
        !(dialect === "pg" && (url.startsWith("postgres://") || url.startsWith("postgresql://")))) {
      throw new SqlError("connection", "database URL does not match the schema dialect");
    }
    this.#schema = options.schema;
    this.#pool = create(url, max);
  }

  /** Close the returned Database to release its connection. */
  async open(migrate: boolean = true): Promise<Database> {
    if (this.#closed) throw new SqlError("connection", "pool closed");
    const session = this.#pool.session();
    try {
      await session.connect();
    } catch (e) {
      try { await session.close(); } catch { /* retain the connection failure */ }
      throw sqlError(e);
    }
    const db = createDatabase(new Connection(session, this.#schema.dialect), this.#schema);
    try {
      if (migrate) await db.migrate();
      return db;
    } catch (e) {
      await db.close();
      throw e;
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.#pool.close();
  }
}
