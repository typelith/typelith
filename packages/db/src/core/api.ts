// Public database interfaces. Implementations: database.ts (async), sync-database.ts (sync).

import type { Query } from "./query.js";
import type { Schema } from "./schema.js";
import type { CallOptions, Cell, Dialect, ExecResult, Value } from "./values.js";

export type SqliteTransactionMode = "deferred" | "immediate" | "exclusive";
export type IsolationLevel = "read uncommitted" | "read committed" | "repeatable read" | "serializable";

/** `mode` is sqlite's, `isolation` pg's and mysql's; both apply only to the outermost transaction. */
export interface TransactionOptions extends CallOptions {
  readonly mode?: SqliteTransactionMode | undefined;
  readonly isolation?: IsolationLevel | undefined;
}

/** A migration recorded in `_lith_migrations`. */
export interface AppliedMigration {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

/** A row from the untyped API: column name → cell (integers in the safe range as `number`, others as `bigint`). */
export type UnsafeRow = Record<string, Cell>;

/** Positional arguments (text in the dialect's placeholder form) or named ones (text with `:name`, rewritten for the dialect). */
export type UnsafeParams = readonly Value[] | Readonly<Record<string, Value>>;

/** Untyped escape hatch for scripts and dynamic SQL. Statements are not cached. */
export interface UnsafeApi {
  query(text: string, params?: UnsafeParams, options?: CallOptions): Promise<UnsafeRow[]>;
  execute(text: string, params?: UnsafeParams, options?: CallOptions): Promise<ExecResult>;
}

export interface SyncUnsafeApi {
  query(text: string, params?: UnsafeParams, options?: CallOptions): UnsafeRow[];
  execute(text: string, params?: UnsafeParams, options?: CallOptions): ExecResult;
}

/** The methods a database and a transaction share. */
export interface Queryable {
  /** Every row. */
  query<R>(q: Query<R>, options?: CallOptions): Promise<R[]>;
  /** The first row, or null. */
  first<R>(q: Query<R>, options?: CallOptions): Promise<R | null>;
  /** Exactly one row; zero or several throw SqlError (kind `cardinality`). */
  single<R>(q: Query<R>, options?: CallOptions): Promise<R>;
  /** Rows read in batches; leaving the loop early (`break`, `return`, a throw) closes the statement. */
  stream<R>(q: Query<R>, options?: CallOptions): AsyncIterable<R>;
  /** A write. */
  execute<R>(q: Query<R>, options?: CallOptions): Promise<ExecResult>;
  /** Runs `fn` in a transaction (a savepoint when nested); commits when it resolves, rolls back when it rejects. */
  transaction<T>(fn: (tx: Transaction) => Promise<T>, options?: TransactionOptions): Promise<T>;
  readonly unsafe: UnsafeApi;
}

export interface Transaction extends Queryable {}

/**
 * One connection. While one of its transactions runs, statements must go through the callback's `tx`: one sent through
 * the database itself (from the callback or from another task) would be part of the transaction, so the asynchronous
 * database refuses it. Concurrent work takes its own database (`pool.open()`).
 */
export interface Database extends Queryable {
  readonly dialect: Dialect;
  readonly schema: Schema;
  /** Applies pending migrations; returns the ones applied by this call. */
  migrate(options?: CallOptions): Promise<AppliedMigration[]>;
  close(): Promise<void>;
}

export interface SyncQueryable {
  query<R>(q: Query<R>, options?: CallOptions): R[];
  first<R>(q: Query<R>, options?: CallOptions): R | null;
  single<R>(q: Query<R>, options?: CallOptions): R;
  stream<R>(q: Query<R>, options?: CallOptions): Iterable<R>;
  execute<R>(q: Query<R>, options?: CallOptions): ExecResult;
  /** `fn` must not return a promise (that is an error: the transaction would end before the work does). */
  transaction<T>(fn: (tx: SyncTransaction) => T, options?: TransactionOptions): T;
  readonly unsafe: SyncUnsafeApi;
}

export interface SyncTransaction extends SyncQueryable {}

export interface SyncDatabase extends SyncQueryable {
  readonly dialect: Dialect;
  readonly schema: Schema;
  migrate(options?: CallOptions): AppliedMigration[];
  close(): void;
}
