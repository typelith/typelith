// @typelith/db/driver: the L1 contract backends implement, plus what a backend needs to build the
// public Database from a driver.

export type {
  ColumnInfo, Driver, DriverCursor, DriverStatement, MigrationLock, RowBatch, StatementInfo, SyncDriver, SyncDriverCursor,
  SyncDriverStatement,
} from "./driver.js";
export { asyncDriver } from "./driver.js";
export { createDatabase } from "../core/database.js";
export { createSyncDatabase } from "../core/sync-database.js";
export { rewriteNamed, type PlaceholderSql } from "../sql/sql.js";
export { isNoTransaction, migrationChecksum, normalizeNewlines } from "../core/schema.js";
export { sqliteError } from "../sqlite/errors.js";
export { SqlError, type SqlErrorKind } from "../core/errors.js";
export type { CallOptions, Cell, Dialect, ExecResult, Value } from "../core/values.js";
