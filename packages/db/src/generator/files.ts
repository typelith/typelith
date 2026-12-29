// Migration files and query files.

import { existsSync, readdirSync, statSync } from "lith:fs";
import { join } from "../platform/paths.js";
import { isNoTransaction, migrationChecksum, normalizeNewlines } from "../core/schema.js";
import type { Dialect } from "../core/values.js";
import { isKw, isOp, LexError, tokenize, type LineComment, type Token } from "../sql/lexer.js";
import { relPath, SourceFile, type Diagnostics } from "./source.js";

/** `<4 or more digits>_<name>.sql`. */
export const MIGRATION_FILE = /^(\d{4,})_([A-Za-z0-9][A-Za-z0-9_-]*)\.sql$/;

/** `sql` is the newline-normalised text (what the generated file embeds); `checksum` is the core's migrationChecksum. */
export interface MigrationFile {
  readonly version: number;
  readonly name: string;
  readonly file: SourceFile;
  readonly sql: string;
  readonly checksum: string;
  readonly noTransaction: boolean;
}

/** Where a missing directory is reported (the database's entry in package.json). */
export interface ConfigSite {
  readonly src: SourceFile;
  readonly offset: number;
}

function isDirectory(dir: string): boolean {
  if (!existsSync(dir)) return false;
  const st = statSync(dir);
  return st !== undefined && st.isDirectory();
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The migrations in `dir`, by version. Problems go to `diags`; `where` locates a missing directory. */
export function readMigrations(dir: string, root: string, diags: Diagnostics, where: ConfigSite): MigrationFile[] | null {
  if (!isDirectory(dir)) {
    diags.error(where.src, where.offset, `the migrations directory ${relPath(root, dir)} does not exist`);
    return null;
  }
  const names = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort(compareStrings);
  const out: MigrationFile[] = [];
  const byVersion = new Map<number, MigrationFile>();
  for (const f of names) {
    const path = join(dir, f);
    const rel = relPath(root, path);
    const m = MIGRATION_FILE.exec(f);
    if (m === null) {
      diags.error(rel, 0, `migration file names are <version>_<name>.sql: a version of 4 or more digits, then letters, digits, "_" or "-" (e.g. 0001_init.sql)`);
      continue;
    }
    const digits = m[1] ?? "";
    const version = Number(digits);
    if (!Number.isSafeInteger(version) || version <= 0) {
      diags.error(rel, 0, `migration versions start at 1 (got ${digits})`);
      continue;
    }
    const other = byVersion.get(version);
    if (other !== undefined) {
      diags.error(rel, 0, `migration version ${version} is also used by ${other.file.rel}; every migration needs its own version`);
      continue;
    }
    const file = SourceFile.read(path, root);
    const sql = normalizeNewlines(file.text);
    const mig: MigrationFile = { version, name: m[2] ?? "", file, sql, checksum: migrationChecksum(sql), noTransaction: isNoTransaction(sql) };
    byVersion.set(version, mig);
    out.push(mig);
  }
  // listed (by name) in the order they apply: a wider version number must not sort before a narrower, larger one
  for (let i = 1; i < out.length; i++) {
    const a = out[i - 1];
    const b = out[i];
    if (a !== undefined && b !== undefined && b.version < a.version) {
      diags.error(b.file.rel, 0, `migration files sort out of version order: ${b.file.rel} (version ${b.version}) is listed after ${a.file.rel} (version ${a.version}); give every version the same number of digits`);
    }
  }
  out.sort((a, b) => a.version - b.version);
  return out;
}

/** All `.sql` files under `dir` (recursively), sorted by relative path. */
function sqlFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    const entries = readdirSync(d, { withFileTypes: true }).sort((a, b) => compareStrings(a.name, b.name));
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const p = join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith(".sql")) out.push(p);
    }
  };
  walk(dir);
  return out;
}

const NAME_LINE = /^(--\s*name:)(.*)$/;
const PARAM_LINE = /^(--\s*param:)(.*)$/;
const QUERY_NAME = /^[a-z][A-Za-z0-9]*$/;
const QUERY_NAME_TEXT = "/^[a-z][A-Za-z0-9]*$/";
const PARAM_DECL = /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z_$][\w$]*(?:\[\])?)\s*(\|\s*null)?$/;

export interface ParamDecl {
  readonly name: string;
  readonly type: string;
  readonly nullable: boolean;
  readonly offset: number;
}

/** One query: `sql` is the query text (header comments and the final `;` dropped); token offsets are file offsets. */
export interface QueryBlock {
  readonly name: string;
  readonly file: SourceFile;
  readonly nameOffset: number;
  readonly sqlStart: number;
  readonly sql: string;
  readonly tokens: Token[];
  readonly decls: Map<string, ParamDecl>;
}

/** The queries in `dir`'s `.sql` files, in file and then text order. */
export function readQueries(dir: string, root: string, diags: Diagnostics, where: ConfigSite, dialect: Dialect): QueryBlock[] | null {
  if (!isDirectory(dir)) {
    diags.error(where.src, where.offset, `the queries directory ${relPath(root, dir)} does not exist`);
    return null;
  }
  const out: QueryBlock[] = [];
  for (const path of sqlFiles(dir)) parseQueryFile(SourceFile.read(path, root), diags, out, dialect);
  return out;
}

interface OpenBlock {
  readonly name: string;
  readonly nameOffset: number;
  readonly firstToken: number;
  readonly decls: Map<string, ParamDecl>;
}

/** Splits one query file into blocks at `-- name:` lines. */
export function parseQueryFile(file: SourceFile, diags: Diagnostics, out: QueryBlock[], dialect: Dialect = "sqlite"): QueryBlock[] {
  const text = file.text;
  const comments: LineComment[] = [];
  let tokens: Token[];
  try {
    tokens = tokenize(text, dialect, comments);
  } catch (e) {
    if (!(e instanceof LexError)) throw e;
    diags.error(file, e.offset, e.message);
    return out;
  }
  let cur: OpenBlock | null = null;
  const finish = (end: number): void => {
    if (cur === null) {
      if (end > 0) diags.error(file, tokens[0]!.start, 'SQL before the first "-- name: <query>" line: every query starts with one');
      return;
    }
    const block = finishBlock(file, cur, tokens.slice(cur.firstToken, end), diags);
    if (block !== null) out.push(block);
  };
  for (const { start, end, token } of comments) {
    const lineStart = text.lastIndexOf("\n", start - 1) + 1;
    if (text.slice(lineStart, start).trim() !== "") continue;
    const line = text.slice(start, end);
    const nm = NAME_LINE.exec(line);
    if (nm !== null) {
      finish(token);
      const head = nm[1] ?? "";
      const raw = nm[2] ?? "";
      const name = raw.trim();
      const nameOffset = start + head.length + (raw.length - raw.trimStart().length);
      const word = name.split(/\s+/)[0] ?? "";
      const after = name.slice(word.length).trim();
      if (name !== word && /^:\w+/.test(after)) {
        diags.error(file, nameOffset + word.length + 1, `unexpected "${after}" after the query name: there are no :one / :many annotations, the database method decides how many rows to read`);
      } else if (!QUERY_NAME.test(name)) {
        diags.error(file, nameOffset, `query names are camelCase identifiers (${QUERY_NAME_TEXT}), got ${JSON.stringify(name)}`);
      }
      cur = { name: word, nameOffset, firstToken: token, decls: new Map<string, ParamDecl>() };
      continue;
    }
    const pm = PARAM_LINE.exec(line);
    if (pm !== null) {
      const head = pm[1] ?? "";
      const raw = pm[2] ?? "";
      const offset = start + head.length + (raw.length - raw.trimStart().length);
      if (cur === null) {
        diags.error(file, offset, "-- param: must follow the -- name: line of the query it belongs to");
        continue;
      }
      const d = PARAM_DECL.exec(raw.trim());
      if (d === null) {
        diags.error(file, offset, `expected "-- param: <name> <type>" (e.g. "-- param: limit number" or "-- param: email string | null")`);
        continue;
      }
      const pname = d[1] ?? "";
      if (cur.decls.has(pname)) {
        diags.error(file, offset, `parameter ${pname} is declared twice`);
        continue;
      }
      const nullMark: string | undefined = d[3];
      cur.decls.set(pname, { name: pname, type: d[2] ?? "", nullable: nullMark !== undefined, offset });
    }
  }
  finish(tokens.length);
  return out;
}

function finishBlock(file: SourceFile, cur: OpenBlock, tokens: Token[], diags: Diagnostics): QueryBlock | null {
  if (tokens.length === 0) {
    diags.error(file, cur.nameOffset, `query ${cur.name} has no SQL`);
    return null;
  }
  // one statement: a `;` may only end it
  let last = tokens.length;
  while (last > 0 && isOp(tokens[last - 1], ";")) last--;
  let isTrigger = false;
  for (let i = 0; i < 6 && i < tokens.length; i++) if (isKw(tokens[i], "trigger")) isTrigger = true;
  isTrigger = isTrigger && isKw(tokens[0], "create");
  if (!isTrigger) {
    let semi = -1;
    for (let i = 0; i < last; i++) {
      if (isOp(tokens[i], ";")) {
        semi = i;
        break;
      }
    }
    if (semi >= 0) {
      const after: Token | undefined = tokens[semi + 1];
      const at: Token | undefined = tokens[semi];
      diags.error(file, after !== undefined ? after.start : at !== undefined ? at.start : 0, `query ${cur.name} has more than one statement: a query is one SQL statement (start another with "-- name: …")`);
      return null;
    }
  }
  tokens = tokens.slice(0, last);
  const first: Token | undefined = tokens[0];
  const lastToken: Token | undefined = tokens[tokens.length - 1];
  const sqlStart = first !== undefined ? first.start : cur.nameOffset;
  const sqlEnd = lastToken !== undefined ? lastToken.end : sqlStart;
  return { name: cur.name, file, nameOffset: cur.nameOffset, sqlStart, sql: file.text.slice(sqlStart, sqlEnd), tokens, decls: cur.decls };
}
