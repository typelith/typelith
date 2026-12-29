// Schemas: the dialect plus the migrations a generated file embeds.

import { SqlError } from "./errors.js";
import { digestHex } from "#crypto";
import type { Dialect } from "./values.js";

/** A migration as a generated file writes it. */
export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  /** SHA-256 (hex) of the newline-normalised `sql`; computed when omitted, verified when given. */
  readonly checksum?: string | undefined;
}

/** A migration after `defineSchema`. */
export interface SchemaMigration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
  /** The file starts with `-- lith:no-transaction`. */
  readonly noTransaction: boolean;
}

export interface Schema {
  readonly dialect: Dialect;
  readonly migrations: readonly SchemaMigration[];
}

export interface SchemaDefinition {
  readonly dialect: Dialect;
  readonly migrations: readonly Migration[];
}

/** `sql` with CRLF and lone CR turned into LF. */
export function normalizeNewlines(sql: string): string {
  return sql.replace(/\r\n?/g, "\n");
}

/** The checksum `_lith_migrations` records: lower-case hex SHA-256 of the UTF-8 of the newline-normalised text. */
export function migrationChecksum(sql: string): string {
  return digestHex("sha256", normalizeNewlines(sql));
}

/** Whether a migration opts out of its transaction: `-- lith:no-transaction` among the comment lines it starts with. */
export function isNoTransaction(sql: string): boolean {
  for (const raw of normalizeNewlines(sql).split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (!line.startsWith("--")) return false;
    if (line.slice(2).trim() === "lith:no-transaction") return true;
  }
  return false;
}

/** Validates and completes a schema: versions are positive integers in strictly increasing order. */
export function defineSchema(def: SchemaDefinition): Schema {
  const migrations: SchemaMigration[] = [];
  let last = 0;
  for (const m of def.migrations) {
    if (!Number.isSafeInteger(m.version) || m.version <= 0) {
      throw new SqlError("other", "migration " + m.name + ": version must be a positive integer, got " + String(m.version));
    }
    if (m.version <= last) {
      throw new SqlError("other", "migration " + String(m.version) + "_" + m.name + ": versions must strictly increase (after " + String(last) + ")");
    }
    last = m.version;
    const checksum = migrationChecksum(m.sql);
    if (m.checksum !== undefined && m.checksum !== checksum) {
      throw new SqlError("other", "migration " + String(m.version) + "_" + m.name + ": embedded checksum " + m.checksum + " does not match its SQL (" + checksum + "); regenerate");
    }
    migrations.push({ version: m.version, name: m.name, sql: m.sql, checksum, noTransaction: isNoTransaction(m.sql) });
  }
  return { dialect: def.dialect, migrations };
}
