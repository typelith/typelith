// Pieces the async and sync implementations share: transaction SQL, the migration table, migration planning, unsafe
// parameter handling and row shaping.

import type { AppliedMigration, TransactionOptions, UnsafeParams, UnsafeRow } from "./api.js";
import { NO_TRANSACTION, unsupportedIn } from "../migrations/check.js";
import { checkSignal, cancelledError, SqlError, toSqlError } from "./errors.js";
import type { QueryDef, QueryPlan } from "./query.js";
import type { RowReader } from "./reader.js";
import type { Schema, SchemaMigration } from "./schema.js";
import { rewriteNamed } from "../sql/sql.js";
import type { CallOptions, Cell, Dialect, Value } from "./values.js";

export function signalOf(options: CallOptions | undefined): AbortSignal | undefined {
  return options === undefined ? undefined : options.signal;
}

interface CacheEntry<T> {
  readonly def: QueryDef<unknown>;
  readonly plan: QueryPlan;
  readonly stmt: T;
  busy: boolean;
}

export interface StatementLease<T> {
  readonly plan: QueryPlan;
  readonly stmt: T;
  readonly entry: CacheEntry<T> | null;
}

/** Shared ownership rules for sync and async drivers. Preparation and disposal
 * stay with the driver because only the async version can suspend. */
export class StatementCache<T> {
  readonly #cache = new Map<string, CacheEntry<T>>();
  closed = false;

  readonly dialect: Dialect;
  constructor(dialect: Dialect) { this.dialect = dialect; }

  checkOpen(query: string | null): void {
    if (this.closed) throw new SqlError("connection", (query === null ? "" : query + ": ") + "the database is closed", { query });
  }

  borrow(def: QueryDef<unknown>): StatementLease<T> | null {
    const entry = this.#cache.get(def.name);
    if (entry === undefined || entry.busy || entry.def !== def) return null;
    entry.busy = true;
    return { plan: entry.plan, stmt: entry.stmt, entry };
  }

  publish(def: QueryDef<unknown>, plan: QueryPlan, stmt: T): StatementLease<T> {
    // A concurrent prepare may have won this name while we waited.
    if (this.closed || this.#cache.has(def.name)) return { plan, stmt, entry: null };
    const entry: CacheEntry<T> = { def, plan, stmt, busy: true };
    this.#cache.set(def.name, entry);
    return { plan, stmt, entry };
  }

  drain(): CacheEntry<T>[] {
    this.closed = true;
    const entries = [...this.#cache.values()];
    this.#cache.clear();
    return entries;
  }
}

/** Rows asked of a driver per batch. */
export const BATCH_ROWS = 256;

export type MigrationErrorReason = "checksum_mismatch" | "missing_migration" | "out_of_order" | "unsupported" | "failed";

/** A migration problem. `kind` is `other` unless `failed` wraps a SqlError, whose kind it keeps. */
export class MigrationError extends SqlError {
  readonly reason: MigrationErrorReason;
  readonly version: number;
  constructor(reason: MigrationErrorReason, version: number, message: string, cause?: SqlError) {
    super(cause === undefined ? "other" : cause.kind, message, cause === undefined ? { query: MIGRATIONS_TABLE } : { query: MIGRATIONS_TABLE, code: cause.code, cause });
    this.name = "MigrationError";
    this.reason = reason;
    this.version = version;
  }
}

export const MIGRATIONS_TABLE = "_lith_migrations";

export function migrationTableSql(dialect: Dialect): string {
  if (dialect === "pg") {
    return "CREATE TABLE IF NOT EXISTS _lith_migrations (version BIGINT PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())";
  }
  if (dialect === "mysql") {
    return "CREATE TABLE IF NOT EXISTS _lith_migrations (version BIGINT PRIMARY KEY, name VARCHAR(255) NOT NULL, checksum CHAR(64) NOT NULL, applied_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))";
  }
  return "CREATE TABLE IF NOT EXISTS _lith_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, checksum TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')))";
}

export function selectAppliedSql(dialect: Dialect): QueryPlan {
  return rewriteNamed("SELECT version, name, checksum FROM _lith_migrations ORDER BY version", dialect);
}

export function selectOneAppliedSql(dialect: Dialect): QueryPlan {
  return rewriteNamed("SELECT version, name, checksum FROM _lith_migrations WHERE version = :version", dialect);
}

export function insertAppliedSql(dialect: Dialect): QueryPlan {
  return rewriteNamed("INSERT INTO _lith_migrations (version, name, checksum) VALUES (:version, :name, :checksum)", dialect);
}

export function appliedArgs(plan: QueryPlan, m: SchemaMigration): Value[] {
  return plan.names.map((n): Value => (n === "version" ? m.version : n === "name" ? m.name : m.checksum));
}

export function decodeApplied(r: RowReader): AppliedMigration {
  return { version: r.int(0), name: r.text(1), checksum: r.text(2) };
}

function label(m: { readonly version: number; readonly name: string }): string {
  return String(m.version) + "_" + m.name;
}

export function checksumMismatch(m: SchemaMigration, recorded: AppliedMigration): MigrationError {
  return new MigrationError("checksum_mismatch", m.version,
    "migration " + label(m) + " was changed after it was applied (recorded checksum " + recorded.checksum + ", file " + m.checksum + ")");
}

/** Pending migrations in order; throws on a changed, missing or out-of-order version. */
export function planMigrations(schema: Schema, applied: readonly AppliedMigration[]): SchemaMigration[] {
  const byVersion = new Map<number, SchemaMigration>();
  for (const m of schema.migrations) byVersion.set(m.version, m);
  const done = new Set<number>();
  let maxApplied = 0;
  for (const a of applied) {
    const m = byVersion.get(a.version);
    if (m === undefined) {
      throw new MigrationError("missing_migration", a.version,
        "migration " + label(a) + " is recorded in _lith_migrations but missing from the schema's migrations");
    }
    if (m.checksum !== a.checksum) throw checksumMismatch(m, a);
    done.add(a.version);
    if (a.version > maxApplied) maxApplied = a.version;
  }
  const pending: SchemaMigration[] = [];
  for (const m of schema.migrations) {
    if (done.has(m.version)) continue;
    if (m.version < maxApplied) {
      throw new MigrationError("out_of_order", m.version,
        "migration " + label(m) + " is pending but version " + String(maxApplied) + " is already applied; versions must be added in increasing order");
    }
    pending.push(m);
  }
  return pending;
}

export function migrationFailed(dialect: Dialect, m: SchemaMigration, e: unknown): MigrationError {
  if (e instanceof MigrationError) return e;
  const cause = toSqlError(e, null);
  const note = dialect === "sqlite" ? " (rolled back with all that were pending; the database is as it was)" : m.noTransaction ? " (ran without a transaction; statements before the failure may have taken effect)"
    : dialect === "mysql" ? " (MySQL commits schema changes as they run: statements before the failure may have taken effect)" : " (rolled back)";
  return new MigrationError("failed", m.version, "migration " + label(m) + " failed" + note + ": " + cause.message, cause);
}

/** BEGIN for a user transaction. */
export function beginStatements(dialect: Dialect, options: TransactionOptions | undefined): string[] {
  const mode = options === undefined ? undefined : options.mode;
  const isolation = options === undefined ? undefined : options.isolation;
  if (dialect === "sqlite") {
    if (isolation !== undefined) throw new SqlError("other", "sqlite transactions take `mode`, not `isolation`");
    return ["BEGIN " + (mode === undefined ? "DEFERRED" : mode.toUpperCase())];
  }
  if (mode !== undefined) throw new SqlError("other", dialect + " transactions take `isolation`, not `mode`");
  if (dialect === "pg") return [isolation === undefined ? "BEGIN" : "BEGIN ISOLATION LEVEL " + isolation.toUpperCase()];
  return isolation === undefined ? ["START TRANSACTION"] : ["SET TRANSACTION ISOLATION LEVEL " + isolation.toUpperCase(), "START TRANSACTION"];
}

/** BEGIN for one migration of a server; SQLite applies all of them in one transaction (sqliteBegin). */
export function migrationBegin(dialect: Dialect): string {
  return dialect === "pg" ? "BEGIN" : "START TRANSACTION";
}

/** Takes the write lock at once, so that one of several openers upgrades the file and the others find it done. */
export const sqliteBegin = "BEGIN IMMEDIATE";
/** One row when the migrations table is there. */
export const sqliteHasMigrations = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_lith_migrations' COLLATE NOCASE";
/** Refuses before anything runs. */
export function checkSupported(pending: readonly SchemaMigration[]): void {
  for (const m of pending) {
    const found = m.noTransaction ? { offset: 0, why: NO_TRANSACTION } : unsupportedIn(m.sql);
    if (found === null) continue;
    const line = m.sql.slice(0, found.offset).split("\n").length;
    throw new MigrationError("unsupported", m.version, "migration " + label(m) + " cannot be applied, line " + String(line) + ": " + found.why + ". The database was not changed");
  }
}
/** The upgrade could not get or keep the file for itself; other errors as they are. */
export function migrationsBlocked(e: unknown): unknown {
  if (!(e instanceof SqlError) || e.kind !== "busy") return e;
  return new SqlError("busy", "the pending migrations were not applied: another connection uses the database and did not let go of it within `busyTimeoutMs` (" + e.message + ")",
    { code: e.code, query: MIGRATIONS_TABLE, cause: e });
}
/** `tables`: that of each row of `PRAGMA foreign_key_check`. */
export function checkReferences(tables: readonly string[]): void {
  if (tables.length > 0) throw new SqlError("foreign_key_violation", "after the pending migrations rows refer to others that are not there, in " + [...new Set(tables)].join(", ") + " (rolled back; the database is as it was)", { query: MIGRATIONS_TABLE });
}

export function lostTransaction(cause: SqlError): SqlError {
  return new SqlError("busy", "the server rolled the transaction back (" + cause.message + "); run it again", { code: cause.code, cause });
}

export function savepointName(depth: number): string {
  return "lith_sp_" + String(depth);
}

export function checkNestedOptions(options: TransactionOptions | undefined): void {
  if (options !== undefined && (options.mode !== undefined || options.isolation !== undefined)) {
    throw new SqlError("other", "`mode` / `isolation` apply only to the outermost transaction");
  }
}

/** The error a failed call surfaces: cancellation wins when the signal fired; otherwise a SqlError naming the query. */
export function callError(e: unknown, query: string | null, signal: AbortSignal | undefined): SqlError {
  if (signal !== undefined && signal.aborted && !(e instanceof SqlError && e.kind !== "cancelled" && e.kind !== "other")) {
    return cancelledError(query, signal);
  }
  return toSqlError(e, query);
}

/** Text and positional arguments for an unsafe call. */
export function unsafePlan(text: string, params: UnsafeParams | undefined, dialect: Dialect): { readonly sql: string; readonly args: Value[] } {
  if (params === undefined) return { sql: text, args: [] };
  if (Array.isArray(params)) {
    const list = params as readonly Value[];
    return { sql: text, args: list.slice() };
  }
  const named = params as Readonly<Record<string, Value>>;
  const plan = rewriteNamed(text, dialect);
  const args: Value[] = [];
  for (const n of plan.names) {
    const v: Value | undefined = named[n];
    if (v === undefined) throw new SqlError("other", "missing parameter :" + n);
    args.push(v);
  }
  return { sql: plan.sql, args };
}

const MAX_SAFE = 9007199254740991;

function unsafeCell(v: Cell): Cell {
  if (typeof v === "bigint" && v <= MAX_SAFE && v >= -MAX_SAFE) return Number(v);
  return v;
}

/** The current row of `r` as an untyped record (safe integers as numbers). */
export function rowOf(r: RowReader): UnsafeRow {
  const row: UnsafeRow = {};
  for (let c = 0; c < r.columnCount; c++) row[r.columnName(c)] = unsafeCell(r.cell(c));
  return row;
}

export function cardinalityError(query: string, count: number): SqlError {
  return new SqlError("cardinality", query + ": expected exactly one row, got " + (count === 0 ? "none" : "more than one"), { query });
}

export function noResultColumns(query: string): SqlError {
  return new SqlError("other", query + ": the query has no result columns; use execute()", { query });
}

export class TransactionState {
  readonly depth: number;
  readonly signal: AbortSignal | undefined;
  readonly begin: string[];
  finished = false;

  constructor(dialect: Dialect, depth: number, signal: AbortSignal | undefined, options?: TransactionOptions) {
    this.depth = depth;
    this.signal = signal;
    if (depth > 1) checkNestedOptions(options);
    this.begin = depth === 1 ? beginStatements(dialect, options) : ["SAVEPOINT " + savepointName(depth)];
  }

  commit(): string {
    return this.depth === 1 ? "COMMIT" : "RELEASE SAVEPOINT " + savepointName(this.depth);
  }

  rollback(): string[] {
    return this.depth === 1 ? ["ROLLBACK"] : ["ROLLBACK TO SAVEPOINT " + savepointName(this.depth), this.commit()];
  }

  usable(query: string | null, signal: AbortSignal | undefined): void {
    if (this.finished) throw new SqlError("other", (query === null ? "" : query + ": ") + "the transaction has already finished", { query });
    checkSignal(this.signal, query);
    checkSignal(signal, query);
  }
}
