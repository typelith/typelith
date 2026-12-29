// The synchronous Database over a SyncDriver. Same structure as database.ts without promises;
// cancellation is checked before each call and between batches.

import type { AppliedMigration, SyncDatabase, SyncQueryable, SyncTransaction, SyncUnsafeApi, TransactionOptions, UnsafeParams, UnsafeRow } from "./api.js";
import {
  signalOf, StatementCache, type StatementLease, appliedArgs, BATCH_ROWS, TransactionState, callError, cardinalityError, decodeApplied,
  checkReferences, checkSupported, insertAppliedSql, migrationsBlocked, sqliteBegin, sqliteHasMigrations, migrationFailed, migrationTableSql, MIGRATIONS_TABLE, noResultColumns, planMigrations,
  rowOf, selectAppliedSql, unsafePlan,
} from "./transactions.js";
import type { RowBatch, SyncDriver, SyncDriverCursor, SyncDriverStatement } from "../drivers/driver.js";
import { checkSignal, SqlError } from "./errors.js";
import { bindArgs, planFor, type Query, type QueryDef } from "./query.js";
import { RowReader } from "./reader.js";
import type { Schema } from "./schema.js";
import { rewriteNamed } from "../sql/sql.js";
import type { CallOptions, Dialect, ExecResult, Value } from "./values.js";

type SyncStatementLease = StatementLease<SyncDriverStatement>;

class SyncSession extends StatementCache<SyncDriverStatement> {
  readonly driver: SyncDriver;
  constructor(driver: SyncDriver) {
    super(driver.dialect);
    this.driver = driver;
  }

  lease<R>(def: QueryDef<R>): SyncStatementLease {
    const hit = this.borrow(def);
    if (hit !== null) return hit;
    const plan = planFor(def, this.dialect, rewriteNamed);
    const stmt = this.driver.prepare(plan.sql);
    const n = stmt.info.paramCount;
    if (n !== null && n !== plan.names.length) {
      stmt.close();
      throw new SqlError("other", def.name + ": the statement has " + String(n) + " placeholders but " + String(plan.names.length) + " parameters are bound", { query: def.name });
    }
    return this.publish(def, plan, stmt);
  }

  release(lease: SyncStatementLease): void {
    if (lease.entry !== null) lease.entry.busy = false;
    else lease.stmt.close();
  }

  exec(script: string, query: string | null, signal: AbortSignal | undefined): void {
    try {
      this.driver.exec(script);
    } catch (e) {
      throw callError(e, query, signal);
    }
  }

  rows<R>(query: string | null, sql: string, args: readonly Value[], decode: (r: RowReader) => R, limit: number, signal: AbortSignal | undefined): R[] {
    try {
      const stmt = this.driver.prepare(sql);
      try {
        const cursor = stmt.query(args);
        try {
          return collect(cursor, new RowReader(query, stmt.info.columns), decode, limit, query, signal);
        } finally {
          cursor.close();
        }
      } finally {
        stmt.close();
      }
    } catch (e) {
      throw callError(e, query, signal);
    }
  }

  run(query: string | null, sql: string, args: readonly Value[], signal: AbortSignal | undefined): ExecResult {
    try {
      const stmt = this.driver.prepare(sql);
      try {
        return stmt.execute(args);
      } finally {
        stmt.close();
      }
    } catch (e) {
      throw callError(e, query, signal);
    }
  }

  close(): void {
    if (this.closed) return;
    const entries = this.drain();
    try {
      for (const e of entries) e.stmt.close();
    } finally {
      this.driver.close();
    }
  }
}

function collect<R>(cursor: SyncDriverCursor, reader: RowReader, decode: (r: RowReader) => R, limit: number, query: string | null, signal: AbortSignal | undefined): R[] {
  const out: R[] = [];
  while (limit < 0 || out.length < limit) {
    checkSignal(signal, query);
    const want = limit < 0 ? BATCH_ROWS : Math.min(BATCH_ROWS, limit - out.length);
    const batch = cursor.next(want);
    if (batch === null) break;
    for (let r = 0; r < batch.rowCount && (limit < 0 || out.length < limit); r++) {
      reader.seek(batch, r);
      out.push(decode(reader));
    }
  }
  return out;
}

class SyncUnsafe implements SyncUnsafeApi {
  readonly #scope: SyncScope;
  constructor(scope: SyncScope) {
    this.#scope = scope;
  }
  query(text: string, params?: UnsafeParams, options?: CallOptions): UnsafeRow[] {
    const signal = signalOf(options);
    this.#scope.usable(null, signal);
    const session = this.#scope.session;
    const p = unsafePlan(text, params, session.dialect);
    return session.rows(null, p.sql, p.args, rowOf, -1, signal);
  }
  execute(text: string, params?: UnsafeParams, options?: CallOptions): ExecResult {
    const signal = signalOf(options);
    this.#scope.usable(null, signal);
    const session = this.#scope.session;
    const p = unsafePlan(text, params, session.dialect);
    return session.run(null, p.sql, p.args, signal);
  }
}

function leaseOf<R>(session: SyncSession, def: QueryDef<R>, signal: AbortSignal | undefined): SyncStatementLease {
  try {
    return session.lease(def);
  } catch (e) {
    throw callError(e, def.name, signal);
  }
}

abstract class SyncScope implements SyncQueryable {
  readonly session: SyncSession;
  readonly unsafe: SyncUnsafeApi;
  /** A transaction of this scope is running (a nested one must go through the transaction object). */
  #busy = false;

  constructor(session: SyncSession) {
    this.session = session;
    this.unsafe = new SyncUnsafe(this);
  }

  abstract usable(query: string | null, signal: AbortSignal | undefined): void;
  abstract depth(): number;

  #read<R>(q: Query<R>, limit: number, options: CallOptions | undefined): R[] {
    const def = q.def;
    const name = def.name;
    const signal = signalOf(options);
    this.usable(name, signal);
    const decode = def.decode;
    if (decode === null) throw noResultColumns(name);
    const lease = leaseOf(this.session, def, signal);
    try {
      const cursor = lease.stmt.query(bindArgs(name, lease.plan, q.args));
      try {
        return collect(cursor, new RowReader(name, lease.stmt.info.columns), decode, limit, name, signal);
      } finally {
        cursor.close();
      }
    } catch (e) {
      throw callError(e, name, signal);
    } finally {
      this.session.release(lease);
    }
  }

  query<R>(q: Query<R>, options?: CallOptions): R[] {
    return this.#read(q, -1, options);
  }

  first<R>(q: Query<R>, options?: CallOptions): R | null {
    const row: R | undefined = this.#read(q, 1, options)[0];
    return row === undefined ? null : row;
  }

  single<R>(q: Query<R>, options?: CallOptions): R {
    const rows = this.#read(q, 2, options);
    const row: R | undefined = rows[0];
    if (rows.length !== 1 || row === undefined) throw cardinalityError(q.def.name, rows.length);
    return row;
  }

  *stream<R>(q: Query<R>, options?: CallOptions): Iterable<R> {
    const def = q.def;
    const name = def.name;
    const signal = signalOf(options);
    this.usable(name, signal);
    const decode = def.decode;
    if (decode === null) throw noResultColumns(name);
    const lease = leaseOf(this.session, def, signal);
    let cursor: SyncDriverCursor | null = null;
    try {
      try {
        cursor = lease.stmt.query(bindArgs(name, lease.plan, q.args));
      } catch (e) {
        throw callError(e, name, signal);
      }
      const reader = new RowReader(name, lease.stmt.info.columns);
      while (true) {
        let batch: RowBatch | null;
        try {
          checkSignal(signal, name);
          this.usable(name, signal);
          batch = cursor.next(BATCH_ROWS);
        } catch (e) {
          throw callError(e, name, signal);
        }
        if (batch === null) break;
        for (let r = 0; r < batch.rowCount; r++) {
          reader.seek(batch, r);
          yield decode(reader);
        }
      }
    } finally {
      try {
        if (cursor !== null) cursor.close();
      } finally {
        this.session.release(lease);
      }
    }
  }

  execute<R>(q: Query<R>, options?: CallOptions): ExecResult {
    const def = q.def;
    const name = def.name;
    const signal = signalOf(options);
    this.usable(name, signal);
    const lease = leaseOf(this.session, def, signal);
    try {
      return lease.stmt.execute(bindArgs(name, lease.plan, q.args));
    } catch (e) {
      throw callError(e, name, signal);
    } finally {
      this.session.release(lease);
    }
  }

  transaction<T>(fn: (tx: SyncTransaction) => T, options?: TransactionOptions): T {
    const signal = signalOf(options);
    this.usable(null, signal);
    if (this.#busy) {
      throw new SqlError("other", "a transaction is already running on this " + (this.depth() === 0 ? "database" : "transaction") + "; nest through the transaction object");
    }
    const state = new TransactionState(this.session.dialect, this.depth() + 1, signal, options);
    this.#busy = true;
    try {
      for (const s of state.begin) this.session.exec(s, null, signal);
      const tx = new SyncTx(this.session, state);
      let result: T;
      try {
        result = fn(tx);
        if ((result as unknown) instanceof Promise) {
          throw new SqlError("other", "a SyncDatabase transaction callback returned a promise; use the async Database for async work");
        }
        checkSignal(signal, null);
      } catch (e) {
        state.finished = true;
        this.#rollback(state);
        throw e;
      }
      state.finished = true;
      try {
        this.session.exec(state.commit(), null, undefined);
      } catch (e) {
        this.#rollback(state);
        throw e;
      }
      return result;
    } finally {
      this.#busy = false;
    }
  }

  #rollback(state: TransactionState): void {
    try {
      for (const sql of state.rollback()) this.session.exec(sql, null, undefined);
    } catch {
      // the transaction may already be gone
    }
  }
}

class SyncTx extends SyncScope implements SyncTransaction {
  readonly #state: TransactionState;

  constructor(session: SyncSession, state: TransactionState) {
    super(session);
    this.#state = state;
  }

  usable(query: string | null, signal: AbortSignal | undefined): void {
    this.session.checkOpen(query);
    this.#state.usable(query, signal);
  }

  depth(): number {
    return this.#state.depth;
  }
}

class SyncDb extends SyncScope implements SyncDatabase {
  readonly dialect: Dialect;
  readonly schema: Schema;

  constructor(session: SyncSession, schema: Schema) {
    super(session);
    this.dialect = session.dialect;
    this.schema = schema;
  }

  usable(query: string | null, signal: AbortSignal | undefined): void {
    this.session.checkOpen(query);
    checkSignal(signal, query);
  }

  depth(): number {
    return 0;
  }

  migrate(options?: CallOptions): AppliedMigration[] {
    const signal = signalOf(options);
    this.usable(null, signal);
    if (this.dialect !== "sqlite") throw new SqlError("other", "a synchronous database migrates SQLite only; for " + this.dialect + " use createDatabase(asyncDriver(driver))", { query: MIGRATIONS_TABLE });
    return migrateSync(this.session, this.schema, signal);
  }

  close(): void {
    this.session.close();
  }
}

/**
 * Applies all pending migrations in one transaction, with their records: a failure, or the end of the process at any moment, leaves
 * the file as it was. Nothing is written, and no lock taken, when none is pending.
 */
function migrateSync(session: SyncSession, schema: Schema, signal: AbortSignal | undefined): AppliedMigration[] {
  const table = MIGRATIONS_TABLE;
  const all = selectAppliedSql("sqlite").sql, insert = insertAppliedSql("sqlite");
  try {
    const known = (session.rows(table, sqliteHasMigrations, [], r => r.int(0), 1, signal)).length > 0;
    const before = planMigrations(schema, known ? session.rows(table, all, [], decodeApplied, -1, signal) : []);
    if (before.length === 0) return [];
    checkSupported(before);
    // Turned off by who has to rebuild a table that others reference: SQLite then checks nothing by itself.
    const unchecked = (session.rows(table, "PRAGMA foreign_keys", [], r => r.int(0), 1, signal)).includes(0);
    session.exec(sqliteBegin, table, signal);
    try {
      session.exec(migrationTableSql("sqlite"), table, signal);
      // Another process may have applied them while this one waited for the lock.
      const pending = planMigrations(schema, session.rows(table, all, [], decodeApplied, -1, signal));
      for (const m of pending) {
        checkSignal(signal, table);
        try {
          session.exec(m.sql, null, signal);
          session.run(table, insert.sql, appliedArgs(insert, m), signal);
        } catch (e) {
          throw migrationFailed("sqlite", m, e);
        }
      }
      if (unchecked && pending.length > 0) checkReferences(session.rows(table, "PRAGMA foreign_key_check", [], r => r.text(0), -1, signal));
      session.exec("COMMIT", table, undefined);
      return pending.map(m => ({ version: m.version, name: m.name, checksum: m.checksum }));
    } catch (e) {
      try {
        session.exec("ROLLBACK", table, undefined);
      } catch {
        // SQLite has rolled it back already
      }
      throw e;
    }
  } catch (e) {
    throw migrationsBlocked(e);
  }
}

/** A SyncDatabase over `driver` (backends call this from their `openSync`). Does not migrate. */
export function createSyncDatabase(driver: SyncDriver, schema: Schema): SyncDatabase {
  if (driver.dialect !== schema.dialect) {
    throw new SqlError("other", "the schema is for " + schema.dialect + " but the driver speaks " + driver.dialect);
  }
  return new SyncDb(new SyncSession(driver), schema);
}
