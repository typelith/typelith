// @typelith/db: typed SQL for Typelith. Pure TS; the same on native, Node and the Web.

export type {
  AppliedMigration, Database, IsolationLevel, Queryable, SqliteTransactionMode, SyncDatabase, SyncQueryable, SyncTransaction,
  SyncUnsafeApi, Transaction, TransactionOptions, UnsafeApi, UnsafeParams, UnsafeRow,
} from "./core/api.js";
export { MigrationError, type MigrationErrorReason } from "./core/transactions.js";
export { SqlError, type SqlErrorKind, type SqlErrorOptions } from "./core/errors.js";
export { query, type Query, type QueryDef, type QuerySql } from "./core/query.js";
export { RowReader } from "./core/reader.js";
export { defineSchema, migrationChecksum, type Migration, type Schema, type SchemaDefinition, type SchemaMigration } from "./core/schema.js";
export type { CallOptions, Cell, Dialect, ExecResult, Value } from "./core/values.js";
