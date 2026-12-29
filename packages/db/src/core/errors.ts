// SqlError and the helpers the core uses to attach a query name or turn an abort into an error.

export type SqlErrorKind =
  | "unique_violation"
  | "foreign_key_violation"
  | "not_null_violation"
  | "check_violation"
  | "busy"
  | "cardinality"
  | "connection"
  | "cancelled"
  | "other";

export interface SqlErrorOptions {
  /** SQLite extended result code, SQLSTATE, or MySQL error number. */
  readonly code?: number | string | null | undefined;
  /** Name of the query (the generated function's name; null for `unsafe` and internal statements). */
  readonly query?: string | null | undefined;
  readonly constraint?: string | undefined;
  readonly cause?: unknown;
}

export class SqlError extends Error {
  readonly kind: SqlErrorKind;
  readonly code: number | string | null;
  readonly query: string | null;
  readonly constraint?: string;

  constructor(kind: SqlErrorKind, message: string, options?: SqlErrorOptions) {
    super(message);
    this.name = "SqlError";
    this.kind = kind;
    this.code = options === undefined || options.code === undefined ? null : options.code;
    this.query = options === undefined || options.query === undefined ? null : options.query;
    if (options !== undefined && options.constraint !== undefined) this.constraint = options.constraint;
    if (options !== undefined && options.cause !== undefined) this.cause = options.cause;
  }
}

/** `e` as a SqlError carrying `query` (a SqlError that already names a query is returned as is). */
export function toSqlError(e: unknown, query: string | null): SqlError {
  if (e instanceof SqlError) {
    if (e.query !== null || query === null) return e;
    const opts: SqlErrorOptions = e.constraint === undefined
      ? { code: e.code, query, cause: e.cause }
      : { code: e.code, query, constraint: e.constraint, cause: e.cause };
    const copy = new SqlError(e.kind, prefixed(query, e.message), opts);
    return copy;
  }
  const message = e instanceof Error ? e.message : String(e);
  return new SqlError("other", prefixed(query, message), { query, cause: e });
}

function prefixed(query: string | null, message: string): string {
  return query === null ? message : query + ": " + message;
}

/** The error for a cancelled call. */
export function cancelledError(query: string | null, signal: AbortSignal): SqlError {
  return new SqlError("cancelled", prefixed(query, "cancelled"), { query, cause: signal.reason });
}

/** Throws the cancelled error when `signal` has fired. */
export function checkSignal(signal: AbortSignal | undefined, query: string | null): void {
  if (signal !== undefined && signal.aborted) throw cancelledError(query, signal);
}
