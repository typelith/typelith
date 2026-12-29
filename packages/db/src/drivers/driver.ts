// L1: the driver contract. A driver prepares SQL in its dialect's placeholder form, describes
// the statement's columns, runs it with positional arguments and hands rows back in column-major batches. The core
// (database.ts) owns everything above that: statement caching per query name, named-parameter rewriting, decoding,
// transactions and savepoints, migrations, cancellation between batches.

import type { CallOptions, Cell, Dialect, ExecResult, Value } from "../core/values.js";

/** One result column as the driver describes it. */
export interface ColumnInfo {
  readonly name: string;
  /** Declared type of the source column (sqlite `decltype`), or null for expressions. */
  readonly declaredType: string | null;
  /** Source table and column, when the column comes straight from one. */
  readonly table: string | null;
  readonly column: string | null;
}

/** What prepare learns about a statement. */
export interface StatementInfo {
  readonly columns: readonly ColumnInfo[];
  /** Number of placeholders, or null when the backend cannot tell. */
  readonly paramCount: number | null;
  readonly readonly?: boolean;
}

/** Rows in column-major order: `columns[c][r]`, every column `rowCount` long. */
export interface RowBatch {
  readonly rowCount: number;
  readonly columns: readonly (readonly Cell[])[];
}

/** An open result set. `next` returns 1 … maxRows rows, or null once the rows are exhausted. */
export interface SyncDriverCursor {
  next(maxRows: number): RowBatch | null;
  /** Releases the result set (resets the statement); idempotent. */
  close(): void;
}

export interface SyncDriverStatement {
  readonly info: StatementInfo;
  query(args: readonly Value[]): SyncDriverCursor;
  execute(args: readonly Value[]): ExecResult;
  close(): void;
}

/** A synchronous connection (sqlite on native, Node and in a Web Worker). Errors are thrown as SqlError. */
export interface SyncDriver {
  readonly dialect: Dialect;
  prepare(sql: string): SyncDriverStatement;
  /** Runs a script of one or more statements without results (migrations, BEGIN / COMMIT / SAVEPOINT). */
  exec(script: string): void;
  close(): void;
}

export interface DriverCursor {
  next(maxRows: number, options?: CallOptions): Promise<RowBatch | null>;
  close(): Promise<void>;
}

export interface DriverStatement {
  readonly info: StatementInfo;
  query(args: readonly Value[], options?: CallOptions): Promise<DriverCursor>;
  execute(args: readonly Value[], options?: CallOptions): Promise<ExecResult>;
  close(): Promise<void>;
}

/** Held while migrations run; pg takes an advisory lock, mysql `GET_LOCK`. */
export interface MigrationLock {
  release(): Promise<void>;
}

/** An asynchronous connection. `options.signal` lets a backend cancel work in flight (pg cancel, sqlite interrupt). */
export interface Driver {
  readonly dialect: Dialect;
  prepare(sql: string, options?: CallOptions): Promise<DriverStatement>;
  exec(script: string, options?: CallOptions): Promise<void>;
  /** Takes the cross-process migration lock; null when the dialect needs none (sqlite: BEGIN IMMEDIATE). */
  migrationLock(options?: CallOptions): Promise<MigrationLock | null>;
  close(): Promise<void>;
}

class AsyncCursor implements DriverCursor {
  readonly #cursor: SyncDriverCursor;
  constructor(cursor: SyncDriverCursor) {
    this.#cursor = cursor;
  }
  async next(maxRows: number): Promise<RowBatch | null> {
    return this.#cursor.next(maxRows);
  }
  async close(): Promise<void> {
    this.#cursor.close();
  }
}

class AsyncStatement implements DriverStatement {
  readonly #stmt: SyncDriverStatement;
  readonly info: StatementInfo;
  constructor(stmt: SyncDriverStatement) {
    this.#stmt = stmt;
    this.info = stmt.info;
  }
  async query(args: readonly Value[]): Promise<DriverCursor> {
    return new AsyncCursor(this.#stmt.query(args));
  }
  async execute(args: readonly Value[]): Promise<ExecResult> {
    return this.#stmt.execute(args);
  }
  async close(): Promise<void> {
    this.#stmt.close();
  }
}

class AsyncDriver implements Driver {
  readonly #driver: SyncDriver;
  readonly dialect: Dialect;
  constructor(driver: SyncDriver) {
    this.#driver = driver;
    this.dialect = driver.dialect;
  }
  async prepare(sql: string): Promise<DriverStatement> {
    return new AsyncStatement(this.#driver.prepare(sql));
  }
  async exec(script: string): Promise<void> {
    this.#driver.exec(script);
  }
  async migrationLock(): Promise<MigrationLock | null> {
    return null;
  }
  async close(): Promise<void> {
    this.#driver.close();
  }
}

/** The asynchronous view of a synchronous driver (each call completes synchronously inside its promise). */
export function asyncDriver(driver: SyncDriver): Driver {
  return new AsyncDriver(driver);
}
