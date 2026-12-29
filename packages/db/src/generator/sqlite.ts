// SQLite describe: the migrations run in an in-memory database (`lith:native:db_sqlite` through the
// lith-db driver), every query is prepared there, and its result columns are typed from their origin table / column / declared
// type (the statement's column info) and `pragma table_xinfo` (NOT NULL). Parameter types are inferred from the query's text
// ; nothing is guessed: what cannot be inferred is an error asking for `-- param:` or an alias type.

import { sqliteBegin } from "../core/transactions.js";
import type { Cell, SyncDriver, SyncDriverStatement } from "../drivers/driver-api.js";
import { nativeSqliteDriver } from "../sqlite/native.js";
import type { QueryBlock, MigrationFile } from "./files.js";
import { at, isKw, isName, isOp, LexError, skipParens, splitCommas, splitStatements, tokenize, type Range, type Token } from "../sql/lexer.js";
import { NO_TRANSACTION, unsupportedStatement } from "../migrations/check.js";
import type { Diagnostics } from "./source.js";
import type { ValueClass } from "./types.js";

/**
 * The class of a declared SQLite column type. The SQLite affinity rules (INT → integer, CHAR / CLOB / TEXT → text,
 * BLOB → blob, REAL / FLOA / DOUB → real, otherwise numeric) decide, after three names TS has a better type for:
 * BOOLEAN / BOOL → bool, DATE / DATETIME / TIMESTAMP → date, JSON / JSONB → json. BIGINT / INT8 / UNSIGNED BIG INT
 * are int64. NUMERIC / DECIMAL (numeric affinity: stored as integer or real in SQLite) read as numbers.
 */
export function classOfDeclared(declared: string | null): ValueClass {
  const u = (declared ?? "").trim().toUpperCase();
  if (u === "") return "none";
  if (/^(BOOLEAN|BOOL)\b/.test(u)) return "bool";
  if (/^(DATE|DATETIME|TIMESTAMP)\b/.test(u)) return "date";
  if (/^(JSON|JSONB)\b/.test(u)) return "json";
  if (u.includes("INT")) return /^(BIGINT|INT8|UNSIGNED\s+BIG\s+INT)\b/.test(u) ? "int64" : "int";
  if (/CHAR|CLOB|TEXT/.test(u)) return "text";
  if (u.includes("BLOB")) return "blob";
  return "real";
}

const quoteIdent = (s: string): string => '"' + s.replace(/"/g, '""') + '"';

interface ColumnMeta {
  readonly name: string;
  readonly type: string;
  readonly notnull: boolean;
}

interface SchemaObject {
  readonly name: string;
  readonly kind: string;
  readonly sql: string;
  readonly columns: Map<string, ColumnMeta>;
}

type Schema = Map<string, SchemaObject>;

const text = (c: Cell | undefined): string => (typeof c === "string" ? c : "");
const num = (c: Cell | undefined): number => (typeof c === "number" ? c : 0);

/** The rows of a statement without parameters, as cell lists. */
function allRows(db: SyncDriver, sql: string): Cell[][] {
  const stmt = db.prepare(sql);
  const rows: Cell[][] = [];
  try {
    const cursor = stmt.query([]);
    try {
      for (let batch = cursor.next(256); batch !== null; batch = cursor.next(256)) {
        for (let r = 0; r < batch.rowCount; r++) {
          const row: Cell[] = [];
          for (const col of batch.columns) {
            const c: Cell | undefined = col[r];
            row.push(c === undefined ? null : c);
          }
          rows.push(row);
        }
      }
    } finally {
      cursor.close();
    }
  } finally {
    stmt.close();
  }
  return rows;
}

/** Tables and views of `db`, by lower-case name. */
function loadSchema(db: SyncDriver): Schema {
  const objs: Schema = new Map<string, SchemaObject>();
  const rows = allRows(db, "select type, name, sql from sqlite_schema where type in ('table', 'view') and name not like 'sqlite\\_%' escape '\\' order by name");
  for (const row of rows) {
    const type = text(row[0]);
    const name = text(row[1]);
    const sql = text(row[2]);
    const columns = new Map<string, ColumnMeta>();
    // cid, name, type, notnull, dflt_value, pk, hidden
    const info = allRows(db, `pragma table_xinfo(${quoteIdent(name)})`);
    const pk = info.filter((c) => num(c[5]) > 0);
    const withoutRowid = /\bwithout\s+rowid\b/i.test(sql);
    // a rowid alias (the one INTEGER PRIMARY KEY column of a rowid table) and WITHOUT ROWID primary keys are never NULL
    const onlyPk: Cell[] | undefined = pk[0];
    const alias = type === "table" && !withoutRowid && pk.length === 1 && onlyPk !== undefined && text(onlyPk[2]).toUpperCase() === "INTEGER" ? text(onlyPk[1]) : null;
    for (const c of info) {
      const cname = text(c[1]);
      const notnull = num(c[3]) === 1 || cname === alias || (withoutRowid && num(c[5]) > 0);
      columns.set(cname.toLowerCase(), { name: cname, type: text(c[2]), notnull });
    }
    objs.set(name.toLowerCase(), { name, kind: type, sql, columns });
  }
  return objs;
}

function findStart(tokens: readonly Token[], pred: (t: Token) => boolean): number | undefined {
  for (const t of tokens) if (pred(t)) return t.start;
  return undefined;
}

function lower(s: string | undefined): string {
  return s === undefined ? "" : s.toLowerCase();
}

/** Offset (in `tokens`' coordinates) that a SQLite error message points at, or `fallback`. */
export function locateError(message: string, tokens: readonly Token[], fallback: number): number {
  const syntax = /near "((?:[^"]|"")*)": syntax error/.exec(message);
  if (syntax !== null) {
    const t = (syntax[1] ?? "").replace(/""/g, '"');
    return findStart(tokens, (k) => k.text === t) ?? fallback;
  }
  if (/incomplete input/.test(message)) {
    const last = at(tokens, tokens.length - 1);
    return last !== undefined ? last.end : fallback;
  }
  const col = /no such column: (.+)$/.exec(message) ?? /ambiguous column name: (.+)$/.exec(message) ?? /has no column named (.+)$/.exec(message);
  if (col !== null) {
    const parts = (col[1] ?? "").trim().split(".");
    const c = lower(parts[parts.length - 1]);
    const qual = parts.length > 1 ? lower(parts[parts.length - 2]) : null;
    for (let i = 0; i < tokens.length; i++) {
      const t = at(tokens, i);
      if (t === undefined || !isName(t) || t.value.toLowerCase() !== c) continue;
      const dotBefore = isOp(at(tokens, i - 1), ".");
      if (qual === null ? !dotBefore : dotBefore && lower(at(tokens, i - 2)?.value) === qual) {
        const q = at(tokens, i - 2);
        return qual === null ? t.start : q !== undefined ? q.start : fallback;
      }
    }
    return findStart(tokens, (t) => isName(t) && t.value.toLowerCase() === c) ?? fallback;
  }
  const named = /no such (?:table|function|view|index|collation sequence): (?:main\.)?([^\s(]+)/.exec(message) ??
    /(?:table|view|index) (\S+) already exists/.exec(message) ?? /duplicate column name: (\S+)/.exec(message) ??
    /wrong number of arguments to function (\w+)\(\)/.exec(message) ?? /misuse of aggregate(?: function)? (\w+)\(\)/.exec(message);
  if (named !== null) {
    const name = lower(named[1]);
    return findStart(tokens, (t) => isName(t) && t.value.toLowerCase() === name) ?? fallback;
  }
  return fallback;
}

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/**
 * Runs the migrations in a fresh in-memory database. Errors (with the statement's position) go to `diags`; returns the
 * database, or null when a migration failed.
 */
export function runMigrations(migrations: readonly MigrationFile[], diags: Diagnostics): SyncDriver | null {
  const db = nativeSqliteDriver(":memory:");
  db.exec(sqliteBegin);
  for (const m of migrations) {
    if (m.noTransaction) {
      diags.error(m.file, 0, `migration ${m.file.rel}: ${NO_TRANSACTION}`);
      db.close();
      return null;
    }
    let tokens: Token[];
    try {
      tokens = tokenize(m.file.text);
    } catch (e) {
      if (!(e instanceof LexError)) throw e;
      diags.error(m.file, e.offset, e.message);
      db.close();
      return null;
    }
    for (const st of splitStatements(tokens)) {
      const unsupported = unsupportedStatement(st);
      if (unsupported !== null) {
        diags.error(m.file, unsupported.offset, `migration ${m.file.rel}: ${unsupported.why}`);
        db.close();
        return null;
      }
      try {
        db.exec(m.file.text.slice(st.start, st.end));
      } catch (e) {
        const message = messageOf(e);
        diags.error(m.file, locateError(message, st.tokens, st.start), `migration ${m.file.rel} failed: ${message}`);
        db.close();
        return null;
      }
    }
  }
  try {
    db.exec("COMMIT");
  } catch (e) {
    const last = migrations[migrations.length - 1];
    diags.error(last?.file ?? "migrations", last?.file.text.length ?? 0, "committing migrations failed: " + messageOf(e));
    db.close();
    return null;
  }
  return db;
}

/** Skips `WITH [RECURSIVE] name [(cols)] AS [NOT] [MATERIALIZED] (…), …`: the index of the main statement's keyword. */
function skipWith(tokens: readonly Token[], from: number): number {
  let i = from;
  if (!isKw(at(tokens, i), "with")) return i;
  i++;
  if (isKw(at(tokens, i), "recursive")) i++;
  for (;;) {
    i++; // cte name
    if (isOp(at(tokens, i), "(")) i = skipParens(tokens, i);
    if (isKw(at(tokens, i), "as")) i++;
    if (isKw(at(tokens, i), "not")) i++;
    if (isKw(at(tokens, i), "materialized")) i++;
    if (isOp(at(tokens, i), "(")) i = skipParens(tokens, i);
    if (isOp(at(tokens, i), ",")) {
      i++;
      continue;
    }
    return i;
  }
}

const CLAUSE_END: ReadonlySet<string> = new Set(["from", "where", "group", "having", "window", "order", "limit", "union", "intersect", "except", "returning", "on"]);
const NOT_ALIAS: ReadonlySet<string> = new Set([
  "where", "join", "inner", "left", "right", "full", "cross", "natural", "outer", "on", "using", "group", "order", "limit", "offset",
  "having", "window", "union", "intersect", "except", "set", "returning", "values", "select", "default", "indexed", "not", "and", "or",
  "do", "where", "as", "from", "into", "with",
]);

/**
 * The result-column list of a statement: token ranges of the main SELECT (the first of a compound) or of RETURNING;
 * null when there is none we can read.
 */
function resultItems(tokens: readonly Token[]): Range[] | null {
  let i = skipWith(tokens, 0);
  if (isKw(at(tokens, i), "select")) {
    i++;
    if (isKw(at(tokens, i), "distinct", "all")) i++;
    let depth = 0;
    let j = i;
    for (; j < tokens.length; j++) {
      const t = at(tokens, j);
      if (isOp(t, "(")) depth++;
      else if (isOp(t, ")")) depth--;
      else if (depth === 0 && t !== undefined && t.kind === "word" && CLAUSE_END.has(t.value) && t.value !== "on" && t.value !== "returning") break;
    }
    return splitCommas(tokens, i, j);
  }
  let depth = 0;
  for (let j = i; j < tokens.length; j++) {
    const t = at(tokens, j);
    if (isOp(t, "(")) depth++;
    else if (isOp(t, ")")) depth--;
    else if (depth === 0 && isKw(t, "returning")) return splitCommas(tokens, j + 1, tokens.length);
  }
  return null;
}

// Server generation stays offline. Require explicit type annotations instead
// of preparing PostgreSQL/MySQL SQL against the in-memory SQLite schema.
export function describeAnnotated(q: QueryBlock, diags: Diagnostics): Described | null {
  const columns: DescribedColumn[] = [];
  const items = resultItems(q.tokens);
  if (items !== null) {
    for (const item of items) {
      const alias = at(q.tokens, item[1] - 1);
      if (alias === undefined || alias.kind !== "qident" || !isKw(at(q.tokens, item[1] - 2), "as")) {
        diags.error(q.file, alias?.start ?? q.sqlStart, "server result columns require an explicit typed alias, e.g. AS \"id!: number\"");
        return null;
      }
      columns.push({ name: alias.value, cls: null, nullable: true, origin: null, offset: alias.start });
    }
  }
  return { columns, uses: new Map<string, ParamUse[]>() };
}

interface TableRef {
  readonly name: string;
  readonly alias: string | null;
  readonly next: number;
}

/** Reads a table reference at `i` (`[schema.]name [[AS] alias]`), or null. */
function tableRef(tokens: readonly Token[], i: number): TableRef | null {
  const first = at(tokens, i);
  if (first === undefined || !isName(first)) return null;
  let name = first.value;
  let j = i + 1;
  const dotted = at(tokens, j + 1);
  if (isOp(at(tokens, j), ".") && dotted !== undefined && isName(dotted)) {
    name = dotted.value;
    j += 2;
  }
  let alias: string | null = null;
  const next = at(tokens, j);
  const afterAs = at(tokens, j + 1);
  if (isKw(next, "as") && afterAs !== undefined && isName(afterAs)) {
    alias = afterAs.value;
    j += 2;
  } else if (next !== undefined && isName(next) && !(next.kind === "word" && NOT_ALIAS.has(next.value))) {
    alias = next.value;
    j++;
  }
  return { name, alias, next: j };
}

interface ScopeRef {
  readonly obj: SchemaObject;
  readonly alias: string | null;
}

/** Every table / view the statement names (anywhere, subqueries included) with its alias. */
interface Scope {
  readonly refs: ScopeRef[];
  readonly byAlias: Map<string, SchemaObject>;
}

function scopeOf(tokens: readonly Token[], schema: Schema): Scope {
  const refs: ScopeRef[] = [];
  const byAlias = new Map<string, SchemaObject>();
  const add = (ref: TableRef): void => {
    const obj = schema.get(ref.name.toLowerCase());
    if (obj === undefined) return;
    refs.push({ obj, alias: ref.alias });
    byAlias.set((ref.alias ?? ref.name).toLowerCase(), obj);
    if (!byAlias.has(ref.name.toLowerCase())) byAlias.set(ref.name.toLowerCase(), obj);
  };
  for (let i = 0; i < tokens.length; i++) {
    const t = at(tokens, i);
    if (!isKw(t, "from", "join", "into", "update")) continue;
    let j = i + 1;
    if (isKw(t, "update") || isKw(t, "into")) {
      if (isKw(at(tokens, j), "or")) j += 2;
    }
    for (;;) {
      if (isOp(at(tokens, j), "(")) {
        j = skipParens(tokens, j);
        const r = tableRef(tokens, j - 1);
        j = r === null ? j : Math.max(j, r.next);
      } else {
        const r = tableRef(tokens, j);
        if (r === null) break;
        add(r);
        j = r.next;
      }
      if (isKw(t, "from") && isOp(at(tokens, j), ",")) {
        j++;
        continue;
      }
      break;
    }
  }
  return { refs, byAlias };
}

/** The tables a view reads (marks it seen). */
function viewTables(view: SchemaObject, schema: Schema, seen: Set<string>): Set<string> {
  seen.add(view.name);
  try {
    return tablesIn(tokenize(view.sql), schema, seen);
  } catch {
    return new Set<string>();
  }
}

/** The tables `toks` names, and those of the views it reads. */
function tablesIn(toks: readonly Token[], schema: Schema, seen: Set<string>): Set<string> {
  const s = new Set<string>();
  for (const r of scopeOf(toks, schema).refs) {
    s.add(r.obj.name.toLowerCase());
    if (r.obj.kind === "view" && !seen.has(r.obj.name)) for (const n of viewTables(r.obj, schema, seen)) s.add(n);
  }
  return s;
}

/**
 * Tables whose columns may be NULL because of an outer join: the right side of LEFT, the left side of RIGHT, both of
 * FULL — anywhere in the statement, and inside the views it reads (conservative: a table on a nullable side anywhere
 * makes all its columns nullable in this query).
 */
function nullableTables(tokens: readonly Token[], schema: Schema, seen: Set<string>): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    if (!isKw(at(tokens, i), "join")) continue;
    let k = i - 1;
    if (isKw(at(tokens, k), "outer")) k--;
    const side = at(tokens, k);
    const kind = isKw(side, "left") ? "left" : isKw(side, "right") ? "right" : isKw(side, "full") ? "full" : null;
    if (kind === null) continue;
    if (kind === "left" || kind === "full") {
      let end = i + 2;
      if (isOp(at(tokens, i + 1), "(")) end = skipParens(tokens, i + 1);
      for (const n of tablesIn(tokens.slice(i, end + 1), schema, seen)) out.add(n);
      const next = at(tokens, i + 1);
      if (next !== undefined && isName(next)) {
        const obj = schema.get(next.value.toLowerCase());
        if (obj !== undefined) {
          out.add(obj.name.toLowerCase());
          if (obj.kind === "view") for (const n of viewTables(obj, schema, seen)) out.add(n);
        }
      }
    }
    if (kind === "right" || kind === "full") for (const n of tablesIn(tokens.slice(0, i), schema, seen)) out.add(n);
  }
  for (const r of scopeOf(tokens, schema).refs) {
    if (r.obj.kind !== "view" || seen.has(r.obj.name)) continue;
    seen.add(r.obj.name);
    try {
      for (const n of nullableTables(tokenize(r.obj.sql), schema, seen)) out.add(n);
    } catch {
      // a view whose text does not tokenize adds nothing
    }
  }
  return out;
}

const KEYWORDS: ReadonlySet<string> = new Set([
  "select", "from", "where", "and", "or", "not", "null", "is", "in", "like", "glob", "between", "case", "when", "then", "else", "end",
  "exists", "as", "on", "join", "left", "right", "full", "inner", "outer", "cross", "natural", "using", "group", "by", "order", "limit",
  "offset", "having", "union", "all", "distinct", "values", "set", "insert", "into", "update", "delete", "returning", "true", "false",
  "current_timestamp", "current_date", "current_time", "cast", "collate", "escape", "regexp", "match", "with", "default",
]);

/** A column reference: `col`, `t.col` or `s.t.col`; `end` is the index after it. */
interface ColRef {
  readonly qual: string | null;
  readonly col: string;
  readonly end: number;
}

/** A column reference at tokens[i], or null. */
function colRefAt(tokens: readonly Token[], i: number): ColRef | null {
  const t = at(tokens, i);
  if (t === undefined || !isName(t) || isOp(at(tokens, i - 1), ".")) return null;
  if (t.kind === "word" && KEYWORDS.has(t.value)) return null;
  let j = i;
  const parts = [t.value];
  for (;;) {
    const part = at(tokens, j + 2);
    if (!isOp(at(tokens, j + 1), ".") || part === undefined || !isName(part)) break;
    parts.push(part.value);
    j += 2;
  }
  if (isOp(at(tokens, j + 1), "(")) return null;
  return { qual: parts.length > 1 ? (parts[parts.length - 2] ?? null) : null, col: parts[parts.length - 1] ?? "", end: j + 1 };
}

/** The column reference ending just before tokens[i] (the left operand of an operator at i). */
function colRefBefore(tokens: readonly Token[], i: number): ColRef | null {
  let j = i - 1;
  if (!isName(at(tokens, j))) return null;
  while (isOp(at(tokens, j - 1), ".") && isName(at(tokens, j - 2))) j -= 2;
  const r = colRefAt(tokens, j);
  return r !== null && r.end === i ? r : null;
}

interface ResolvedColumn {
  readonly cls: ValueClass;
  readonly notnull: boolean;
  readonly table: string;
  readonly column: string;
}

const ROWID: readonly string[] = ["rowid", "oid", "_rowid_"];

/** Resolves a column reference against the statement's tables, or null. */
function resolveColumn(ref: { readonly qual: string | null; readonly col: string }, scope: Scope): ResolvedColumn | null {
  const lc = ref.col.toLowerCase();
  const pick = (obj: SchemaObject): ResolvedColumn | null => {
    const c = obj.columns.get(lc);
    if (c !== undefined) return { cls: classOfDeclared(c.type), notnull: c.notnull, table: obj.name, column: c.name };
    if (obj.kind === "table" && ROWID.includes(lc)) return { cls: "int", notnull: true, table: obj.name, column: lc };
    return null;
  };
  if (ref.qual !== null) {
    const obj = scope.byAlias.get(ref.qual.toLowerCase());
    return obj === undefined ? null : pick(obj);
  }
  const hits: ResolvedColumn[] = [];
  const seen = new Set<SchemaObject>();
  for (const r of scope.refs) {
    if (seen.has(r.obj)) continue;
    seen.add(r.obj);
    const h = pick(r.obj);
    if (h !== null) hits.push(h);
  }
  const first: ResolvedColumn | undefined = hits[0];
  if (first === undefined) return null;
  if (hits.every((h) => h.cls === first.cls)) return { cls: first.cls, notnull: hits.every((h) => h.notnull), table: first.table, column: first.column };
  return null;
}

const INT_FUNCS: ReadonlySet<string> = new Set(["count", "length", "octet_length", "instr", "unicode", "changes", "total_changes", "last_insert_rowid", "random", "sign", "unixepoch", "row_number", "rank", "dense_rank", "ntile", "like", "glob"]);
const REAL_FUNCS: ReadonlySet<string> = new Set(["total", "avg", "round", "julianday", "percent_rank", "cume_dist", "pi", "sqrt", "exp", "ln", "log", "log2", "log10", "pow", "power", "sin", "cos", "tan", "ceil", "ceiling", "floor", "trunc"]);
const TEXT_FUNCS: ReadonlySet<string> = new Set([
  "lower", "upper", "trim", "ltrim", "rtrim", "substr", "substring", "replace", "printf", "format", "group_concat", "string_agg", "hex",
  "quote", "typeof", "char", "datetime", "date", "time", "strftime", "timediff", "concat", "concat_ws", "soundex", "sqlite_version",
  "json", "json_object", "json_array", "json_group_array", "json_group_object", "json_quote", "json_type", "json_insert", "json_replace",
  "json_set", "json_remove", "json_patch", "ltrim", "rtrim",
]);
const BLOB_FUNCS: ReadonlySet<string> = new Set(["zeroblob", "randomblob", "unhex", "jsonb", "jsonb_object", "jsonb_array"]);
const ARG_FUNCS: ReadonlySet<string> = new Set(["sum", "min", "max", "abs", "coalesce", "ifnull", "nullif", "iif", "if", "likely", "unlikely", "likelihood"]);
const NON_NULL_FUNCS: ReadonlySet<string> = new Set(["count", "total", "changes", "total_changes", "last_insert_rowid", "random", "row_number", "rank", "dense_rank", "typeof"]);
const COMPARE: ReadonlySet<string> = new Set(["=", "==", "<>", "!=", "<", "<=", ">", ">="]);
const LOGIC: ReadonlySet<string> = new Set(["and", "or", "not", "is", "in", "like", "glob", "regexp", "match", "between", "exists"]);

/** The class (null: unknown) and nullability of an expression. */
interface ExprInfo {
  readonly cls: ValueClass | null;
  readonly nullable: boolean;
}

const UNKNOWN: ExprInfo = { cls: null, nullable: true };

/** What an expression needs from its statement: the scope, the database and the source text of a token run. */
interface ExprEnv {
  readonly scope: Scope;
  readonly db: SyncDriver;
  sqlOf(toks: readonly Token[]): string;
}

function knownClasses(list: readonly (readonly Token[])[], env: ExprEnv): ValueClass[] {
  const out: ValueClass[] = [];
  for (const a of list) {
    const c = exprInfo(a, env).cls;
    if (c !== null) out.push(c);
  }
  return out;
}

/** The declared type of the first result column of a subquery, when SQLite traces it to a table. */
function subqueryColumnClass(env: ExprEnv, inner: readonly Token[]): ValueClass | null {
  let stmt: SyncDriverStatement;
  try {
    stmt = env.db.prepare(env.sqlOf(inner));
  } catch {
    return null;
  }
  try {
    const col = stmt.info.columns[0];
    if (col !== undefined && col.table !== null && col.table !== "") return classOfDeclared(col.declaredType);
    return null;
  } finally {
    stmt.close();
  }
}

/**
 * The class and nullability of an expression without an origin column (a result column sqlite cannot trace to a
 * table). Expressions are nullable, except count(…), literals and EXISTS.
 */
function exprInfo(tokens: readonly Token[], env: ExprEnv): ExprInfo {
  const t0 = at(tokens, 0);
  if (t0 === undefined) return UNKNOWN;
  // ( … ): a scalar subquery, or parentheses
  if (isOp(t0, "(") && skipParens(tokens, 0) === tokens.length) {
    const inner = tokens.slice(1, -1);
    if (isKw(at(inner, 0), "select", "with")) {
      const sub = subqueryColumnClass(env, inner);
      if (sub !== null) return { cls: sub, nullable: true };
      const items = resultItems(inner);
      const item = items === null ? undefined : items[0];
      if (items !== null && items.length === 1 && item !== undefined) return { cls: exprInfo(inner.slice(item[0], item[1]), env).cls, nullable: true };
      return UNKNOWN;
    }
    return exprInfo(inner, env);
  }
  if (tokens.length === 1) {
    if (t0.kind === "number") return { cls: /^0x/i.test(t0.text) || !/[.eE]/.test(t0.text) ? "int" : "real", nullable: false };
    if (t0.kind === "string") return { cls: "text", nullable: false };
    if (t0.kind === "blob") return { cls: "blob", nullable: false };
    if (isKw(t0, "true", "false")) return { cls: "bool", nullable: false };
    if (isKw(t0, "null")) return UNKNOWN;
    if (isKw(t0, "current_timestamp", "current_date", "current_time")) return { cls: "text", nullable: false };
  }
  const t1 = at(tokens, 1);
  if (isOp(t0, "-", "+") && tokens.length === 2 && t1 !== undefined && t1.kind === "number") return exprInfo(tokens.slice(1), env);
  const ref = colRefAt(tokens, 0);
  if (ref !== null && ref.end === tokens.length) {
    const c = resolveColumn(ref, env.scope);
    return c === null ? UNKNOWN : { cls: c.cls, nullable: !c.notnull };
  }
  if (isKw(t0, "exists") || (isKw(t0, "not") && isKw(t1, "exists"))) return { cls: "int", nullable: false };
  if (isKw(t0, "cast") && isOp(t1, "(") && skipParens(tokens, 1) === tokens.length) {
    let k = tokens.length - 2;
    while (k > 1 && !isKw(at(tokens, k), "as")) k--;
    if (k > 1) return { cls: classOfDeclared(tokens.slice(k + 1, -1).map((t) => t.text).join(" ")), nullable: true };
    return UNKNOWN;
  }
  if (t0.kind === "word" && isOp(t1, "(")) {
    const close = skipParens(tokens, 1);
    let end = close;
    // filter / over clauses of aggregate and window functions
    while (isKw(at(tokens, end), "filter", "over")) {
      end++;
      if (isOp(at(tokens, end), "(")) end = skipParens(tokens, end);
      else if (isName(at(tokens, end))) end++;
    }
    if (end === tokens.length) {
      const fn = t0.value;
      const nullable = !NON_NULL_FUNCS.has(fn);
      if (INT_FUNCS.has(fn)) return { cls: "int", nullable };
      if (REAL_FUNCS.has(fn)) return { cls: "real", nullable };
      if (TEXT_FUNCS.has(fn)) return { cls: "text", nullable };
      if (BLOB_FUNCS.has(fn)) return { cls: "blob", nullable };
      if (ARG_FUNCS.has(fn)) {
        let args = splitCommas(tokens, 2, close - 1).map((r) => tokens.slice(r[0], r[1]));
        if (fn === "iif" || fn === "if") args = args.slice(1);
        if (fn === "likelihood") args = args.slice(0, 1);
        if (fn === "nullif") args = args.slice(0, 1);
        const a0 = args[0];
        if (a0 !== undefined && isKw(at(a0, 0), "distinct")) args[0] = a0.slice(1);
        const classes = knownClasses(args, env);
        const c0 = classes[0];
        if (c0 === undefined) return UNKNOWN;
        if (classes.every((c) => c === c0)) return { cls: fn === "sum" && c0 === "bool" ? "int" : c0, nullable };
        if (classes.every((c) => c === "int" || c === "int64" || c === "real")) return { cls: "real", nullable };
        return UNKNOWN;
      }
      return UNKNOWN;
    }
  }
  if (isKw(t0, "case") && isKw(at(tokens, tokens.length - 1), "end")) {
    // the THEN / ELSE results at this level
    const results: Token[][] = [];
    let depth = 0;
    let s = -1;
    for (let k = 1; k < tokens.length; k++) {
      const t = at(tokens, k);
      if (isOp(t, "(") || isKw(t, "case")) depth++;
      else if (isOp(t, ")")) depth--;
      else if (isKw(t, "end")) {
        if (depth === 0) {
          if (s >= 0) results.push(tokens.slice(s, k));
          break;
        }
        depth--;
      } else if (depth === 0 && isKw(t, "then", "else")) {
        if (s >= 0) results.push(tokens.slice(s, k));
        s = k + 1;
      } else if (depth === 0 && isKw(t, "when")) {
        if (s >= 0) results.push(tokens.slice(s, k));
        s = -1;
      }
    }
    const classes = knownClasses(results, env);
    const c0 = classes[0];
    if (c0 !== undefined && classes.every((c) => c === c0)) return { cls: c0, nullable: true };
    return UNKNOWN;
  }
  // operators at the top level
  let depth = 0;
  let logic = false;
  let concat = false;
  const operands: Token[][] = [];
  let s = 0;
  for (let k = 0; k < tokens.length; k++) {
    const t = at(tokens, k);
    if (t === undefined) continue;
    if (isOp(t, "(")) depth++;
    else if (isOp(t, ")")) depth--;
    else if (isKw(t, "case")) depth++;
    else if (isKw(t, "end")) depth--;
    else if (depth === 0) {
      if ((t.kind === "op" && COMPARE.has(t.value)) || (t.kind === "word" && LOGIC.has(t.value))) logic = true;
      else if (isOp(t, "||")) concat = true;
      else if (isOp(t, "+", "-", "*", "/", "%") && k > s) {
        operands.push(tokens.slice(s, k));
        s = k + 1;
      }
    }
  }
  if (logic) return { cls: "int", nullable: true };
  if (concat) return { cls: "text", nullable: true };
  if (operands.length > 0) {
    operands.push(tokens.slice(s));
    const classes: (ValueClass | null)[] = operands.map((o) => exprInfo(o, env).cls);
    if (classes.some((c) => c === null)) return UNKNOWN;
    if (classes.every((c) => c === "int" || c === "int64" || c === "bool")) return { cls: classes.includes("int64") ? "int64" : "int", nullable: true };
    if (classes.every((c) => c === "int" || c === "int64" || c === "real" || c === "bool")) return { cls: "real", nullable: true };
  }
  return UNKNOWN;
}

/**
 * A result column: `name` is sqlite's column name (alias text included); `origin` "table.column" or null for an
 * expression; `offset` where the column's select item is (for diagnostics).
 */
export interface DescribedColumn {
  readonly name: string;
  readonly cls: ValueClass | null;
  readonly nullable: boolean;
  readonly origin: string | null;
  readonly offset: number;
}

export interface ParamUse {
  readonly cls: ValueClass;
  readonly nullable: boolean;
  readonly offset: number;
  readonly origin: string;
}

export interface Described {
  readonly columns: DescribedColumn[];
  readonly uses: Map<string, ParamUse[]>;
}

/** A describe session for one database's migrations. */
export interface DescribeSession {
  readonly db: SyncDriver;
  schema: Schema | null;
}

const isStar = (tokens: readonly Token[], r: Range): boolean => isOp(at(tokens, r[1] - 1), "*") && (r[1] - r[0] === 1 || isOp(at(tokens, r[1] - 2), "."));

/** Prepares `q` in the session's database; diagnostics to `diags`. Null when the query does not prepare. */
export function describeQuery(session: DescribeSession, q: QueryBlock, diags: Diagnostics): Described | null {
  const db = session.db;
  let schema = session.schema;
  if (schema === null) {
    schema = loadSchema(db);
    session.schema = schema;
  }
  const tokens = q.tokens;
  const sqlOf = (toks: readonly Token[]): string => {
    const first = at(toks, 0);
    const last = at(toks, toks.length - 1);
    return first === undefined || last === undefined ? "" : q.file.text.slice(first.start, last.end);
  };
  let stmt: SyncDriverStatement;
  try {
    stmt = db.prepare(q.sql);
  } catch (e) {
    const message = messageOf(e);
    diags.error(q.file, locateError(message, tokens, q.sqlStart), `query ${q.name}: ${message}`);
    return null;
  }
  const cols = stmt.info.columns;
  stmt.close();
  const scope = scopeOf(tokens, schema);
  const nullTables = nullableTables(tokens, schema, new Set<string>());
  const items = resultItems(tokens);
  const env: ExprEnv = { scope, db, sqlOf };
  // select items for each column (stars expand to several columns)
  const itemFor: (Range | null)[] = [];
  for (let k = 0; k < cols.length; k++) itemFor.push(null);
  if (items !== null) {
    let stars = 0;
    for (const it of items) if (isStar(tokens, it)) stars++;
    if (stars === 0 && items.length === cols.length) for (let k = 0; k < items.length; k++) itemFor[k] = items[k] ?? null;
    else if (stars > 0) {
      const firstStar = items.findIndex((it) => isStar(tokens, it));
      let lastStar = items.length - 1;
      for (;;) {
        const it = items[lastStar];
        if (it === undefined || isStar(tokens, it)) break;
        lastStar--;
      }
      for (let k = 0; k < firstStar; k++) itemFor[k] = items[k] ?? null;
      const tail = items.length - 1 - lastStar;
      for (let k = 0; k < tail; k++) {
        const idx = cols.length - tail + k;
        if (idx >= 0 && idx < itemFor.length) itemFor[idx] = items[lastStar + 1 + k] ?? null;
      }
    }
  }
  const columns: DescribedColumn[] = [];
  for (let k = 0; k < cols.length; k++) {
    const c = cols[k];
    if (c === undefined) continue;
    const item = itemFor[k] ?? null;
    const itemStart = item === null ? undefined : at(tokens, item[0]);
    const offset = itemStart === undefined ? q.sqlStart : itemStart.start;
    if (c.table !== null && c.column !== null) {
      const obj = schema.get(c.table.toLowerCase());
      const meta = obj === undefined ? undefined : obj.columns.get(c.column.toLowerCase());
      const isRowid = ROWID.includes(c.column.toLowerCase());
      const notnull = meta !== undefined ? meta.notnull : isRowid;
      const cls = meta !== undefined ? classOfDeclared(meta.type) : isRowid ? "int" : classOfDeclared(c.declaredType);
      columns.push({ name: c.name, cls, nullable: !notnull || nullTables.has(c.table.toLowerCase()), origin: `${c.table}.${c.column}`, offset });
      continue;
    }
    if (item === null) {
      columns.push({ name: c.name, cls: null, nullable: true, origin: null, offset });
      continue;
    }
    const s = item[0];
    let e = item[1];
    // drop the alias
    const lastTok = at(tokens, e - 1);
    if (e - s >= 3 && isKw(at(tokens, e - 2), "as")) e -= 2;
    else if (e - s >= 2 && lastTok !== undefined && (lastTok.kind === "qident" || (lastTok.kind === "word" && !KEYWORDS.has(lastTok.value))) && lastTok.value === c.name && !isOp(at(tokens, e - 2), ".")) e -= 1;
    const info = exprInfo(tokens.slice(s, e), env);
    columns.push({ name: c.name, cls: info.cls, nullable: info.nullable, origin: null, offset });
  }

  // parameter uses
  const uses = new Map<string, ParamUse[]>();
  const use = (p: Token, cls: ValueClass | null, nullable: boolean, origin: string): void => {
    if (cls === null) return;
    let list = uses.get(p.value);
    if (list === undefined) {
      list = [];
      uses.set(p.value, list);
    }
    list.push({ cls, nullable, offset: p.start, origin });
  };
  const byColumn = (p: Token, ref: { readonly qual: string | null; readonly col: string }, assign: boolean): void => {
    const c = resolveColumn(ref, scope);
    if (c !== null) use(p, c.cls, assign && !c.notnull, `${c.table}.${c.column}`);
  };
  const assigned = new Set<number>();
  const main = skipWith(tokens, 0);
  // INSERT … (cols) VALUES (…), (…)
  if (isKw(at(tokens, main), "insert", "replace")) {
    let j = main + 1;
    while (j < tokens.length && !isKw(at(tokens, j), "into")) j++;
    const r = tableRef(tokens, j + 1);
    if (r !== null && isOp(at(tokens, r.next), "(")) {
      const close = skipParens(tokens, r.next);
      const names = splitCommas(tokens, r.next + 1, close - 1).map((range) => at(tokens, range[0])?.value);
      if (isKw(at(tokens, close), "values")) {
        let k = close + 1;
        while (isOp(at(tokens, k), "(")) {
          const end = skipParens(tokens, k);
          const values = splitCommas(tokens, k + 1, end - 1);
          for (let idx = 0; idx < values.length; idx++) {
            const range = values[idx];
            if (range === undefined) continue;
            const p = at(tokens, range[0]);
            const colName: string | undefined = names[idx];
            if (range[1] - range[0] === 1 && p !== undefined && p.kind === "param" && colName !== undefined) {
              byColumn(p, { qual: r.alias ?? r.name, col: colName }, true);
              assigned.add(range[0]);
            }
          }
          k = end;
          if (!isOp(at(tokens, k), ",")) break;
          k++;
        }
      }
    }
  }
  // SET col = :p (UPDATE and upserts)
  for (let i = 0; i < tokens.length; i++) {
    if (!isKw(at(tokens, i), "set")) continue;
    let target: string | null = null;
    let k = i - 1;
    while (k >= 0 && !isKw(at(tokens, k), "update")) k--;
    if (k >= 0) {
      let j = k + 1;
      if (isKw(at(tokens, j), "or")) j += 2;
      const r = tableRef(tokens, j);
      if (r !== null) target = r.alias ?? r.name;
      if (isKw(at(tokens, k - 1), "do")) {
        // ON CONFLICT … DO UPDATE SET: the INSERT's table
        let m = k;
        while (m >= 0 && !isKw(at(tokens, m), "into")) m--;
        const ins = m >= 0 ? tableRef(tokens, m + 1) : null;
        if (ins !== null) target = ins.alias ?? ins.name;
      }
    }
    let end = i + 1;
    let depth = 0;
    for (; end < tokens.length; end++) {
      const t = at(tokens, end);
      if (isOp(t, "(")) depth++;
      else if (isOp(t, ")")) {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && isKw(t, "from", "where", "returning", "on")) break;
    }
    for (const range of splitCommas(tokens, i + 1, end)) {
      const s = range[0];
      const col = at(tokens, s);
      const p = at(tokens, s + 2);
      if (range[1] - s === 3 && col !== undefined && isName(col) && isOp(at(tokens, s + 1), "=") && p !== undefined && p.kind === "param") {
        byColumn(p, { qual: target, col: col.value }, true);
        assigned.add(s + 2);
      }
    }
  }
  for (let j = 0; j < tokens.length; j++) {
    const p = at(tokens, j);
    if (p === undefined || p.kind !== "param" || assigned.has(j)) continue;
    const prev = at(tokens, j - 1);
    // LIMIT / OFFSET
    if (isKw(prev, "limit", "offset") || (isOp(prev, ",") && at(tokens, j - 2)?.kind === "param" && isKw(at(tokens, j - 3), "limit"))) {
      use(p, "int", false, "LIMIT / OFFSET");
      continue;
    }
    // col <op> :p, col IS [NOT] :p, col [NOT] LIKE :p
    let opAt = j - 1;
    if (isKw(prev, "not") && isKw(at(tokens, j - 2), "is")) opAt = j - 2;
    if (isKw(prev, "like", "glob") && isKw(at(tokens, j - 2), "not")) opAt = j - 2;
    const op = at(tokens, opAt);
    if ((op !== undefined && op.kind === "op" && COMPARE.has(op.value)) || isKw(op, "is", "like", "glob")) {
      const ref = colRefBefore(tokens, opAt);
      if (ref !== null) {
        byColumn(p, ref, false);
        continue;
      }
    }
    // :p <op> col
    const next = at(tokens, j + 1);
    if (next !== undefined && next.kind === "op" && COMPARE.has(next.value)) {
      const ref = colRefAt(tokens, j + 2);
      if (ref !== null) {
        byColumn(p, ref, false);
        continue;
      }
    }
    // col [NOT] IN (:a, :b)
    let open = j - 1;
    while (open >= 0 && !isOp(at(tokens, open), "(")) {
      const t = at(tokens, open);
      if (!((t !== undefined && t.kind === "param") || isOp(t, ","))) break;
      open--;
    }
    if (isOp(at(tokens, open), "(") && isKw(at(tokens, open - 1), "in")) {
      const close = skipParens(tokens, open);
      const simple = splitCommas(tokens, open + 1, close - 1).every((range) => range[1] - range[0] === 1 && at(tokens, range[0])?.kind === "param");
      const inAt = isKw(at(tokens, open - 2), "not") ? open - 2 : open - 1;
      const ref = colRefBefore(tokens, inAt);
      if (simple && ref !== null) {
        byColumn(p, ref, false);
        continue;
      }
    }
    // col [NOT] BETWEEN :a AND :b
    let betweenAt = -1;
    if (isKw(prev, "between")) betweenAt = j - 1;
    else if (isKw(prev, "and") && isKw(at(tokens, j - 3), "between")) betweenAt = j - 3;
    if (betweenAt >= 0) {
      const ref = colRefBefore(tokens, isKw(at(tokens, betweenAt - 1), "not") ? betweenAt - 1 : betweenAt);
      if (ref !== null) byColumn(p, ref, false);
    }
  }
  return { columns, uses };
}

/** A new describe session for one database's migrations, or null when a migration failed. */
export function openDescribe(migrations: readonly MigrationFile[], diags: Diagnostics): DescribeSession | null {
  const db = runMigrations(migrations, diags);
  return db === null ? null : { db, schema: null };
}
