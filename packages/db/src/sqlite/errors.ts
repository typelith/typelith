import { SqlError, type SqlErrorKind } from "../core/errors.js";

/** The driver has already classified the SQLite result and extracted any
 * constraint. The message may be localized and is never parsed here. */
export function sqliteError(kind: SqlErrorKind, code: number, constraint: string | undefined, message: string): SqlError {
  return new SqlError(kind, message, {
    code: code === 0 ? null : code,
    constraint: constraint === "" ? undefined : constraint,
  });
}
