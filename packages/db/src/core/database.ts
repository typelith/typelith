// The asynchronous Database over an L1 driver: statement cache per query name, decoding,
// transactions with savepoints, cancellation, migrations.

import { context } from "#context";
import type { AppliedMigration, Database, Queryable, Transaction, TransactionOptions, UnsafeApi, UnsafeParams, UnsafeRow } from "./api.js";
import {
  signalOf, StatementCache, type StatementLease, appliedArgs, BATCH_ROWS, TransactionState, callError, cardinalityError, checksumMismatch, decodeApplied,
  checkReferences, checkSupported, lostTransaction, insertAppliedSql, migrationBegin, migrationsBlocked, sqliteBegin, sqliteHasMigrations, migrationFailed, migrationTableSql, MIGRATIONS_TABLE, noResultColumns, planMigrations,
  rowOf, selectAppliedSql, selectOneAppliedSql, unsafePlan,
} from "./transactions.js";
import type { Driver, DriverCursor, DriverStatement, MigrationLock, RowBatch } from "../drivers/driver.js";
import { checkSignal, SqlError } from "./errors.js";
import { bindArgs, planFor, type Query, type QueryDef } from "./query.js";
import { RowReader } from "./reader.js";
import type { Schema } from "./schema.js";
import { pgStatements, rewriteNamed } from "../sql/sql.js";
import type { CallOptions, Dialect, ExecResult, Value } from "./values.js";

type AsyncStatementLease = StatementLease<DriverStatement>;

function opts(signal: AbortSignal | undefined): CallOptions {
  return signal === undefined ? {} : { signal };
}

/** The connection plus its statement cache. */
class Session extends StatementCache<DriverStatement> {
  readonly driver: Driver;
  /** Why the server has already rolled the running transaction back (MySQL deadlock); null while it has not. */
  lost: SqlError | null = null;
  constructor(driver: Driver) {
    super(driver.dialect);
    this.driver = driver;
  }

  /** The cached statement for `def` (prepared on first use); a fresh uncached one while the cached one is in use. */
  async lease<R>(def: QueryDef<R>, signal: AbortSignal | undefined): Promise<AsyncStatementLease> {
    const hit = this.borrow(def);
    if (hit !== null) return hit;
    const plan = planFor(def, this.dialect, rewriteNamed);
    const stmt = await this.driver.prepare(plan.sql, opts(signal));
    const n = stmt.info.paramCount;
    if (n !== null && n !== plan.names.length) {
      await stmt.close();
      throw new SqlError("other", def.name + ": the statement has " + String(n) + " placeholders but " + String(plan.names.length) + " parameters are bound", { query: def.name });
    }
    return this.publish(def, plan, stmt);
  }

  async release(lease: AsyncStatementLease): Promise<void> {
    if (lease.entry !== null) lease.entry.busy = false;
    else await lease.stmt.close();
  }

  async exec(script: string, query: string | null, signal: AbortSignal | undefined): Promise<void> {
    try {
      await this.driver.exec(script, opts(signal));
    } catch (e) {
      throw callError(e, query, signal);
    }
  }

  /** Rows of an uncached statement. */
  async rows<R>(query: string | null, sql: string, args: readonly Value[], decode: (r: RowReader) => R, limit: number,
    signal: AbortSignal | undefined, check: () => void = () => checkSignal(signal, query)): Promise<R[]> {
    try {
      const stmt = await this.driver.prepare(sql, opts(signal));
      try {
        check();
        const cursor = await stmt.query(args, opts(signal));
        try {
          return await collect(cursor, new RowReader(query, stmt.info.columns), decode, limit, query, signal);
        } finally {
          await cursor.close();
        }
      } finally {
        await stmt.close();
      }
    } catch (e) {
      throw callError(e, query, signal);
    }
  }

  async run(query: string | null, sql: string, args: readonly Value[], signal: AbortSignal | undefined,
    check: () => void = () => checkSignal(signal, query)): Promise<ExecResult> {
    try {
      const stmt = await this.driver.prepare(sql, opts(signal));
      try {
        check();
        return await stmt.execute(args, opts(signal));
      } finally {
        await stmt.close();
      }
    } catch (e) {
      throw callError(e, query, signal);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    const entries = this.drain();
    try {
      for (const e of entries) await e.stmt.close();
    } finally {
      await this.driver.close();
    }
  }
}

async function collect<R>(cursor: DriverCursor, reader: RowReader, decode: (r: RowReader) => R, limit: number, query: string | null, signal: AbortSignal | undefined): Promise<R[]> {
  const out: R[] = [];
  while (limit < 0 || out.length < limit) {
    checkSignal(signal, query);
    const want = limit < 0 ? BATCH_ROWS : Math.min(BATCH_ROWS, limit - out.length);
    const batch = await cursor.next(want, opts(signal));
    if (batch === null) break;
    for (let r = 0; r < batch.rowCount && (limit < 0 || out.length < limit); r++) {
      reader.seek(batch, r);
      out.push(decode(reader));
    }
  }
  return out;
}

/** Serialises the transactions (and migrations) started on one scope. */
class Turns {
  #tail: Promise<void> = Promise.resolve();
  take(): { readonly ready: Promise<void>; readonly done: () => void } {
    const ready = this.#tail;
    const gate = Promise.withResolvers<void>();
    this.#tail = gate.promise;
    return { ready, done: () => gate.resolve() };
  }
}

class Unsafe implements UnsafeApi {
  readonly #scope: Scope;
  constructor(scope: Scope) {
    this.#scope = scope;
  }
  async query(text: string, params?: UnsafeParams, options?: CallOptions): Promise<UnsafeRow[]> {
    const signal = signalOf(options);
    this.#scope.usable(null, signal);
    const session = this.#scope.session;
    const p = unsafePlan(text, params, session.dialect);
    return this.#scope.runTurn("unsafe.query()", async () => {
      this.#scope.usable(null, signal);
      try {
        return await session.rows(null, p.sql, p.args, rowOf, -1, signal, () => this.#scope.sending(null, signal));
      } catch (e) {
        throw this.#scope.failed(e, null, signal);
      }
    });
  }
  async execute(text: string, params?: UnsafeParams, options?: CallOptions): Promise<ExecResult> {
    const signal = signalOf(options);
    this.#scope.usable(null, signal);
    const session = this.#scope.session;
    const p = unsafePlan(text, params, session.dialect);
    return this.#scope.runTurn("unsafe.execute()", async () => {
      this.#scope.usable(null, signal);
      try {
        return await session.run(null, p.sql, p.args, signal, () => this.#scope.sending(null, signal));
      } catch (e) {
        throw this.#scope.failed(e, null, signal);
      }
    });
  }
}


abstract class Scope implements Queryable {
  readonly session: Session;
  readonly #turns = new Turns();
  /** Set, across awaits, inside a callback of this scope's `transaction`. */
  readonly #inside = context<TransactionState>();
  readonly unsafe: UnsafeApi;

  constructor(session: Session) {
    this.session = session;
    this.unsafe = new Unsafe(this);
  }

  /** Throws when the scope cannot run statements (closed database, finished transaction, cancelled transaction). */
  abstract usable(query: string | null, signal: AbortSignal | undefined): void;
  abstract depth(): number;

  /** `usable`, asked right before a statement goes to the connection. */
  sending(query: string | null, signal: AbortSignal | undefined): void {
    this.usable(query, signal);
  }

  /** `callError`, remembering a failure that took the whole transaction with it. */
  failed(e: unknown, query: string | null, signal: AbortSignal | undefined): SqlError {
    const error = callError(e, query, signal);
    // MySQL rolls the whole transaction back on a deadlock (1213): what ran after it would commit by itself.
    if (this.depth() > 0 && this.session.dialect === "mysql" && error.code === 1213) this.session.lost = error;
    return error;
  }

  async #read<R>(q: Query<R>, limit: number, options: CallOptions | undefined): Promise<R[]> {
    const def = q.def;
    const name = def.name;
    const signal = signalOf(options);
    this.usable(name, signal);
    const decode = def.decode;
    if (decode === null) throw noResultColumns(name);
    return this.runTurn(name, async () => {
      this.usable(name, signal);
      const lease = await leaseOf(this.session, def, signal);
      try {
        this.sending(name, signal);
        const cursor = await lease.stmt.query(bindArgs(name, lease.plan, q.args), opts(signal));
        try {
          return await collect(cursor, new RowReader(name, lease.stmt.info.columns), decode, limit, name, signal);
        } finally {
          await cursor.close();
        }
      } catch (e) {
        throw this.failed(e, name, signal);
      } finally {
        await this.session.release(lease);
      }
    });
  }

  query<R>(q: Query<R>, options?: CallOptions): Promise<R[]> {
    return this.#read(q, -1, options);
  }

  async first<R>(q: Query<R>, options?: CallOptions): Promise<R | null> {
    const rows = await this.#read(q, 1, options);
    const row: R | undefined = rows[0];
    return row === undefined ? null : row;
  }

  async single<R>(q: Query<R>, options?: CallOptions): Promise<R> {
    const rows = await this.#read(q, 2, options);
    const row: R | undefined = rows[0];
    if (rows.length !== 1 || row === undefined) throw cardinalityError(q.def.name, rows.length);
    return row;
  }

  async *stream<R>(q: Query<R>, options?: CallOptions): AsyncIterable<R> {
    const def = q.def;
    const name = def.name;
    const signal = signalOf(options);
    this.usable(name, signal);
    const decode = def.decode;
    if (decode === null) throw noResultColumns(name);
    const turn = this.depth() === 0 ? this.takeTurn(name) : null;
    let lease: AsyncStatementLease | null = null;
    let cursor: DriverCursor | null = null;
    try {
      if (turn !== null) {
        await turn.ready;
        this.usable(name, signal);
      }
      lease = await leaseOf(this.session, def, signal);
      try {
        this.sending(name, signal);
        cursor = await lease.stmt.query(bindArgs(name, lease.plan, q.args), opts(signal));
      } catch (e) {
        throw this.failed(e, name, signal);
      }
      const reader = new RowReader(name, lease.stmt.info.columns);
      while (true) {
        let batch: RowBatch | null;
        try {
          checkSignal(signal, name);
          this.usable(name, signal);
          batch = await cursor.next(BATCH_ROWS, opts(signal));
        } catch (e) {
          throw this.failed(e, name, signal);
        }
        if (batch === null) break;
        for (let r = 0; r < batch.rowCount; r++) {
          reader.seek(batch, r);
          yield decode(reader);
        }
      }
    } finally {
      try {
        if (cursor !== null) await cursor.close();
      } finally {
        try {
          if (lease !== null) await this.session.release(lease);
        } finally {
          turn?.done();
        }
      }
    }
  }

  async execute<R>(q: Query<R>, options?: CallOptions): Promise<ExecResult> {
    const def = q.def;
    const name = def.name;
    const signal = signalOf(options);
    this.usable(name, signal);
    return this.runTurn(name, async () => {
      this.usable(name, signal);
      const lease = await leaseOf(this.session, def, signal);
      try {
        this.sending(name, signal); // aborted, or the transaction ended, while the statement was prepared: nothing has been sent yet
        return await lease.stmt.execute(bindArgs(name, lease.plan, q.args), opts(signal));
      } catch (e) {
        throw this.failed(e, name, signal);
      } finally {
        await this.session.release(lease);
      }
    });
  }

  async transaction<T>(fn: (tx: Transaction) => Promise<T>, options?: TransactionOptions): Promise<T> {
    const signal = signalOf(options);
    this.usable(null, signal);
    const state = new TransactionState(this.session.dialect, this.depth() + 1, signal, options);
    const turn = this.takeTurn("transaction()");
    try {
      await turn.ready;
      this.usable(null, signal);
      this.entered(true);
      for (const s of state.begin) await this.session.exec(s, null, signal);
      const tx = new Tx(this.session, state);
      let result: T;
      try {
        result = await this.#inside.run(state, () => fn(tx));
        checkSignal(signal, null);
      } catch (e) {
        state.finished = true;
        await this.#rollback(state);
        throw e;
      }
      state.finished = true;
      try {
        if (this.session.lost !== null) throw lostTransaction(this.session.lost);
        // PostgreSQL answers COMMIT of a failed transaction with a rollback, not an error: ask it first.
        if (this.session.dialect === "pg" && state.depth === 1) await this.session.exec("SELECT 1", null, undefined);
        await this.session.exec(state.commit(), null, undefined);
      } catch (e) {
        await this.#rollback(state);
        throw e;
      }
      return result;
    } finally {
      this.entered(false);
      turn.done();
    }
  }

  /** A transaction of this scope holds the connection from here (`true`) or no longer does. */
  entered(_open: boolean): void {}

  /** Best effort: the original error is what the caller needs to see. */
  async #rollback(state: TransactionState): Promise<void> {
    try {
      for (const sql of state.rollback()) await this.session.exec(sql, null, undefined);
    } catch {
      // the transaction may already be gone (sqlite rolls back on some errors by itself)
    }
  }

  /** Waits for this scope's earlier transactions (migrations and top-level queries take the same turn). */
  takeTurn(what: string): { readonly ready: Promise<void>; readonly done: () => void } {
    const running = this.#inside.getStore();
    if (running !== undefined && !running.finished) {
      throw new SqlError("other", what + " inside this " + (this.depth() === 0 ? "database" : "transaction")
        + "'s own transaction callback would wait for itself; nest through the transaction object (`tx.transaction`)");
    }
    return this.#turns.take();
  }

  async runTurn<T>(what: string, fn: () => Promise<T>): Promise<T> {
    if (this.depth() > 0) return fn();
    const turn = this.takeTurn(what);
    try {
      await turn.ready;
      return await fn();
    } finally {
      turn.done();
    }
  }
}

async function leaseOf<R>(session: Session, def: QueryDef<R>, signal: AbortSignal | undefined): Promise<AsyncStatementLease> {
  try {
    return await session.lease(def, signal);
  } catch (e) {
    throw callError(e, def.name, signal);
  }
}

class Tx extends Scope implements Transaction {
  readonly #state: TransactionState;

  constructor(session: Session, state: TransactionState) {
    super(session);
    this.#state = state;
  }

  usable(query: string | null, signal: AbortSignal | undefined): void {
    this.session.checkOpen(query);
    this.#state.usable(query, signal);
    if (this.session.lost !== null) throw lostTransaction(this.session.lost);
  }

  depth(): number {
    return this.#state.depth;
  }
}

class Db extends Scope implements Database {
  readonly dialect: Dialect;
  readonly schema: Schema;

  constructor(session: Session, schema: Schema) {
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

  override entered(open: boolean): void {
    if (!open) this.session.lost = null;
  }

  async migrate(options?: CallOptions): Promise<AppliedMigration[]> {
    const signal = signalOf(options);
    this.usable(null, signal);
    const turn = this.takeTurn("migrate()");
    try {
      await turn.ready;
      this.usable(null, signal);
      return await (this.dialect === "sqlite" ? migrateSqlite : migrateServer)(this.session, this.schema, signal);
    } finally {
      turn.done();
    }
  }

  close(): Promise<void> {
    return this.session.close();
  }
}

/**
 * Applies all pending migrations in one transaction, with their records: a failure, or the end of the process at any moment, leaves
 * the file as it was. Nothing is written, and no lock taken, when none is pending.
 */
async function migrateSqlite(session: Session, schema: Schema, signal: AbortSignal | undefined): Promise<AppliedMigration[]> {
  const table = MIGRATIONS_TABLE;
  const all = selectAppliedSql("sqlite").sql, insert = insertAppliedSql("sqlite");
  try {
    const known = (await session.rows(table, sqliteHasMigrations, [], r => r.int(0), 1, signal)).length > 0;
    const before = planMigrations(schema, known ? await session.rows(table, all, [], decodeApplied, -1, signal) : []);
    if (before.length === 0) return [];
    checkSupported(before);
    // Turned off by who has to rebuild a table that others reference: SQLite then checks nothing by itself.
    const unchecked = (await session.rows(table, "PRAGMA foreign_keys", [], r => r.int(0), 1, signal)).includes(0);
    await session.exec(sqliteBegin, table, signal);
    try {
      await session.exec(migrationTableSql("sqlite"), table, signal);
      // Another process may have applied them while this one waited for the lock.
      const pending = planMigrations(schema, await session.rows(table, all, [], decodeApplied, -1, signal));
      for (const m of pending) {
        checkSignal(signal, table);
        try {
          await session.exec(m.sql, null, signal);
          await session.run(table, insert.sql, appliedArgs(insert, m), signal);
        } catch (e) {
          throw migrationFailed("sqlite", m, e);
        }
      }
      if (unchecked && pending.length > 0) checkReferences(await session.rows(table, "PRAGMA foreign_key_check", [], r => r.text(0), -1, signal));
      await session.exec("COMMIT", table, undefined);
      return pending.map(m => ({ version: m.version, name: m.name, checksum: m.checksum }));
    } catch (e) {
      try {
        await session.exec("ROLLBACK", table, undefined);
      } catch {
        // SQLite has rolled it back already
      }
      throw e;
    }
  } catch (e) {
    throw migrationsBlocked(e);
  }
}

async function migrateServer(session: Session, schema: Schema, signal: AbortSignal | undefined): Promise<AppliedMigration[]> {
  const dialect = session.dialect;
  const table = MIGRATIONS_TABLE;
  let lock: MigrationLock | null;
  try {
    lock = await session.driver.migrationLock(opts(signal));
  } catch (e) {
    throw callError(e, table, signal);
  }
  try {
    // Under the lock: two processes creating it at once collide in PostgreSQL's catalog.
    await session.exec(migrationTableSql(dialect), table, signal);
    const selectAll = selectAppliedSql(dialect);
    const applied = await session.rows(table, selectAll.sql, [], decodeApplied, -1, signal);
    const pending = planMigrations(schema, applied);
    const selectOne = selectOneAppliedSql(dialect);
    const insert = insertAppliedSql(dialect);
    const done: AppliedMigration[] = [];
    for (const m of pending) {
      checkSignal(signal, table);
      if (m.noTransaction) {
        try {
          // PostgreSQL runs a string of several statements as one transaction: send them one at a time.
          for (const sql of dialect === "pg" ? pgStatements(m.sql) : [m.sql]) await session.exec(sql, null, signal);
        } catch (e) {
          throw migrationFailed(dialect, m, e);
        }
        // The script has committed. Cancellation can stop the next migration, not this record.
        await session.run(table, insert.sql, appliedArgs(insert, m), undefined);
      } else {
        await session.exec(migrationBegin(dialect), table, signal);
        try {
          // another process may have applied it between our read and BEGIN
          const again = await session.rows(table, selectOne.sql, appliedArgs(selectOne, m), decodeApplied, 1, signal);
          // bounds-checked read: `again[0]` of an empty result throws in an async loop's try
          const prior: AppliedMigration | undefined = again.length > 0 ? again[0] : undefined;
          if (prior !== undefined) {
            if (prior.checksum !== m.checksum) throw checksumMismatch(m, prior);
            await session.exec("COMMIT", table, undefined);
            continue;
          }
          await session.exec(m.sql, null, signal);
          await session.run(table, insert.sql, appliedArgs(insert, m), signal);
          await session.exec("COMMIT", table, undefined);
        } catch (e) {
          try {
            await session.exec("ROLLBACK", table, undefined);
          } catch {
            // already rolled back
          }
          throw migrationFailed(dialect, m, e);
        }
      }
      done.push({ version: m.version, name: m.name, checksum: m.checksum });
    }
    return done;
  } finally {
    if (lock !== null) await lock.release();
  }
}

/** A Database over `driver` (backends call this from their `open`). Does not migrate. */
export function createDatabase(driver: Driver, schema: Schema): Database {
  if (driver.dialect !== schema.dialect) {
    throw new SqlError("other", "the schema is for " + schema.dialect + " but the driver speaks " + driver.dialect);
  }
  return new Db(new Session(driver), schema);
}
