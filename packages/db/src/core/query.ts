// Queries as values. Generated files build them with `query(...)`; database methods only
// decide how many rows to read.

import { SqlError } from "./errors.js";
import type { RowReader } from "./reader.js";
import type { Dialect, Value } from "./values.js";

/**
 * The SQL of one query. A generated file normally carries the text already in its dialect's placeholder form
 * (`sqlite` / `mysql`: `?`, `pg`: `$n`); `named` is the `:name` form, which the core rewrites for whichever dialect
 * the database speaks.
 */
export interface QuerySql {
  readonly sqlite?: string | undefined;
  readonly pg?: string | undefined;
  readonly mysql?: string | undefined;
  readonly named?: string | undefined;
}

/** The static part of a query: one per `-- name:` in a query file. */
export interface QueryDef<R> {
  /** Query name, unique within a database; statements are cached under it. */
  readonly name: string;
  readonly sql: QuerySql;
  /**
   * Parameter names. For dialect SQL: the parameter bound to each placeholder (sqlite / mysql: each `?` in order,
   * a parameter used twice is listed twice; pg: `$i` binds `params[i - 1]`). For `named` SQL: the declared parameters.
   */
  readonly params: readonly string[];
  /** Row decoder, or null for a statement without result columns (only `execute` accepts it). */
  readonly decode: ((row: RowReader) => R) | null;
}

/** A query bound to its arguments. */
export interface Query<R> {
  readonly def: QueryDef<R>;
  /** Argument values by parameter name. */
  readonly args: ReadonlyMap<string, Value>;
}

/**
 * Builds the function a generated file exports for one query:
 *
 * ```ts
 * export const getUser = query<{ id: number }, GetUserRow>("getUser", { sqlite: "select … where id = ?" }, ["id"],
 *   (r) => ({ id: r.int(0), name: r.text(1) }));
 * const row = await db.single(getUser({ id: 1 }));
 * ```
 *
 * `P` is the parameter object (`void` for a query without parameters); each name in `params` is read from it.
 */
export function query<P, R>(
  name: string,
  sql: QuerySql,
  params: readonly string[],
  decode: ((row: RowReader) => R) | null,
): (args: P) => Query<R> {
  const def: QueryDef<R> = { name, sql, params, decode };
  const unique: string[] = [];
  for (const p of params) if (!unique.includes(p)) unique.push(p);
  return (args: P): Query<R> => {
    const values = new Map<string, Value>();
    if (unique.length > 0) {
      const obj = args as unknown;
      if (typeof obj !== "object" || obj === null) {
        throw new SqlError("other", name + ": expected an object with parameters " + unique.join(", "), { query: name });
      }
      for (const p of unique) values.set(p, Reflect.get(obj, p) as Value);
    }
    return { def, args: values };
  };
}

/** A query's SQL for `dialect` in placeholder form, with the parameter for each placeholder. */
export interface QueryPlan {
  readonly sql: string;
  readonly names: readonly string[];
}

/** The plan for `def` on `dialect`; `rewrite` turns `named` SQL into placeholders. */
export function planFor<R>(def: QueryDef<R>, dialect: Dialect, rewrite: (text: string, dialect: Dialect) => QueryPlan): QueryPlan {
  const direct = dialect === "sqlite" ? def.sql.sqlite : dialect === "pg" ? def.sql.pg : def.sql.mysql;
  if (direct !== undefined) return { sql: direct, names: def.params };
  const named = def.sql.named;
  if (named === undefined) {
    throw new SqlError("other", def.name + ": no SQL for dialect " + dialect, { query: def.name });
  }
  const plan = rewrite(named, dialect);
  for (const n of plan.names) {
    if (!def.params.includes(n)) {
      throw new SqlError("other", def.name + ": parameter :" + n + " is not declared", { query: def.name });
    }
  }
  return plan;
}

/** Positional arguments for `plan`. */
export function bindArgs(query: string, plan: QueryPlan, args: ReadonlyMap<string, Value>): Value[] {
  const out: Value[] = [];
  for (const n of plan.names) {
    const v = args.get(n);
    if (v === undefined) throw new SqlError("other", query + ": missing parameter " + n, { query });
    out.push(v);
  }
  return out;
}
