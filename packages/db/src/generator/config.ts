// `"lith": { "db": [ … ] }` in the project's package.json. The driver's lith-config.ts registers the key and
// checks that it is a list; the entries are validated here, with positions in the package.json text.

import { resolve } from "../platform/paths.js";
import type { Diagnostics, SourceFile } from "./source.js";

/** Where generated files go, relative to the project root: `.lith/gen/db/<name>.ts`, imported as `#db/<name>`. */
export const GEN_DIR = ".lith/gen/db";

const NAME = /^[a-z][a-z0-9_-]*$/;
const NAME_TEXT = "/^[a-z][a-z0-9_-]*$/";
const KEYS: readonly string[] = ["name", "dialect", "migrations", "queries", "types", "int64"];
const DIALECTS: readonly string[] = ["sqlite", "pg", "mysql"];

export type Int64Mode = "auto" | "bigint" | "number" | "string";
const INT64_MODES: readonly Int64Mode[] = ["auto", "bigint", "number", "string"];

/** One configured database; paths are absolute, `out` is the generated file. */
export interface DbConfig {
  readonly name: string;
  readonly dialect: "sqlite" | "pg" | "mysql";
  readonly migrations: string;
  readonly queries: string;
  readonly types: string | null;
  readonly int64: Int64Mode;
  readonly out: string;
  readonly outRel: string;
  readonly index: number;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** `JSON.stringify` of a configuration value as the diagnostics quote it (`undefined` stays `undefined`). */
export function quote(v: unknown): string {
  return v === undefined ? "undefined" : JSON.stringify(v);
}

/** Best-effort offset of `"key"` in package.json text after `from`. */
function keyOffset(text: string, key: string, from: number): number {
  const i = text.indexOf(JSON.stringify(key), from);
  return i < 0 ? from : i;
}

/** The `"lith": { "db" }` value of a parsed package.json (undefined when there is none). */
export function dbSection(packageJson: unknown): unknown {
  if (!isRecord(packageJson)) return undefined;
  const lith = packageJson["lith"];
  return isRecord(lith) ? lith["db"] : undefined;
}

/**
 * The databases configured in `packageJson` (parsed) whose text is `pkgSrc` (for positions). Problems go to `diags`;
 * returns the valid entries ([] when there is no `lith.db`).
 */
export function readDbConfig(root: string, packageJson: unknown, pkgSrc: SourceFile, diags: Diagnostics): DbConfig[] {
  const list = dbSection(packageJson);
  if (list === undefined) return [];
  const text = pkgSrc.text;
  const dbAt = keyOffset(text, "db", keyOffset(text, "lith", 0));
  if (!Array.isArray(list)) {
    diags.error(pkgSrc, dbAt, `"lith": { "db": … } must be an array of databases ({ "name", "dialect", "migrations", "queries", "types"?, "int64"? })`);
    return [];
  }
  const out: DbConfig[] = [];
  const names = new Set<string>();
  let cursor = dbAt;
  for (let index = 0; index < list.length; index++) {
    const entry: unknown = list[index];
    const fail = (key: string | null, message: string): void => {
      diags.error(pkgSrc, key === null ? cursor : keyOffset(text, key, cursor), `lith.db[${index}]: ${message}`);
    };
    if (!isRecord(entry)) {
      fail(null, "must be an object");
      continue;
    }
    const nameAt = keyOffset(text, "name", cursor);
    let ok = true;
    for (const key of Object.keys(entry)) {
      if (!KEYS.includes(key)) {
        fail(key, `unknown field "${key}" (fields: ${KEYS.join(", ")})`);
        ok = false;
      }
    }
    const name = entry["name"];
    const dialect = entry["dialect"];
    const migrations = entry["migrations"];
    const queries = entry["queries"];
    const types = entry["types"];
    const rawInt64 = entry["int64"];
    const int64: unknown = rawInt64 === undefined ? "auto" : rawInt64;
    let validName = "";
    if (typeof name !== "string" || !NAME.test(name)) {
      fail("name", `"name" must match ${NAME_TEXT} (it names .lith/gen/db/<name>.ts and the import #db/<name>), got ${quote(name)}`);
      ok = false;
    } else if (names.has(name)) {
      fail("name", `the name "${name}" is used by two databases`);
      ok = false;
    } else {
      names.add(name);
      validName = name;
    }
    if (typeof dialect !== "string" || !DIALECTS.includes(dialect)) {
      fail("dialect", `"dialect" must be one of ${DIALECTS.join(", ")}, got ${quote(dialect)}`);
      ok = false;
    }
    let migrationsDir = "";
    let queriesDir = "";
    if (typeof migrations !== "string" || migrations === "") {
      fail("migrations", `"migrations" must be a directory path relative to package.json`);
      ok = false;
    } else migrationsDir = migrations;
    if (typeof queries !== "string" || queries === "") {
      fail("queries", `"queries" must be a directory path relative to package.json`);
      ok = false;
    } else queriesDir = queries;
    let typesPath: string | null = null;
    if (types !== undefined) {
      if (typeof types !== "string" || types === "") {
        fail("types", `"types" must be the path of a TypeScript module relative to package.json`);
        ok = false;
      } else typesPath = types;
    }
    let int64Mode: Int64Mode = "auto";
    if (typeof int64 === "string" && (INT64_MODES as readonly string[]).includes(int64)) {
      int64Mode = int64 as Int64Mode;
    } else {
      fail("int64", `"int64" must be "auto", "bigint", "number" or "string", got ${quote(int64)}`);
      ok = false;
    }
    cursor = Math.max(cursor, nameAt + 1);
    if (!ok) continue;
    const outRel = `${GEN_DIR}/${validName}.ts`;
    out.push({
      name: validName,
      dialect: dialect as DbConfig["dialect"],
      index,
      int64: int64Mode,
      migrations: resolve(root, migrationsDir),
      queries: resolve(root, queriesDir),
      types: typesPath === null ? null : resolve(root, typesPath),
      out: resolve(root, outRel),
      outRel,
    });
  }
  return out;
}
