// What a SQLite migration cannot contain. All pending migrations run in one transaction, so that a database is upgraded
// whole or stays as it was: a statement that ends that transaction would break this, and one that does nothing inside a
// transaction, or fails there, would not do what the migration says.

import { at, isKw, isName, isOp, LexError, splitStatements, type Statement, tokenize, type Token } from "../sql/lexer.js";

export interface Unsupported {
  /** Into the text given. */
  readonly offset: number;
  /** What it is and why it cannot be there. */
  readonly why: string;
}

const ENDS = "it would begin or end a transaction, and the pending migrations are applied in one";
const NEVER: ReadonlyMap<string, string> = new Map([
  ["begin", ENDS], ["commit", ENDS], ["end", ENDS], ["rollback", ENDS], ["savepoint", ENDS], ["release", ENDS],
  ["vacuum", "it fails inside a transaction, and the pending migrations are applied in one; run it after opening the database"],
  ["attach", "a file cannot be attached inside a transaction, and the pending migrations are applied in one"],
  ["detach", "a file cannot be detached inside a transaction, and the pending migrations are applied in one"],
]);
const PRAGMAS: ReadonlyMap<string, string> = new Map([
  ["journal_mode", "it cannot change inside a transaction, and the pending migrations are applied in one; open the database with `wal`"],
  ["foreign_keys", "SQLite ignores it inside a transaction, and the pending migrations are applied in one; see the @typelith/db README for how to rebuild a table that others reference"],
]);

/** Of one statement. */
export function unsupportedStatement(st: Statement): Unsupported | null {
  const first: Token | undefined = at(st.tokens, 0);
  if (first === undefined || first.kind !== "word") return null;
  if (isKw(first, "pragma")) {
    // pragma [schema .] name
    const i = isOp(at(st.tokens, 2), ".") ? 3 : 1;
    const name: Token | undefined = at(st.tokens, i);
    if (name === undefined || (!isName(name) && name.kind !== "string")) return null;
    if (name.value.toLowerCase() === "defer_foreign_keys" && isOp(at(st.tokens, i + 1), "=", "==", "(")) {
      // SQLite treats unknown values as false. Turning deferral off forgets violations from earlier files.
      const value = at(st.tokens, i + 2);
      if (value !== undefined && ["1", "on", "true", "yes"].includes(value.value.toLowerCase())) return null;
      return { offset: st.start, why: "`PRAGMA defer_foreign_keys`: turning it off can discard pending foreign key violations" };
    }
    const why = PRAGMAS.get(name.value.toLowerCase());
    return why === undefined ? null : { offset: st.start, why: "`PRAGMA " + name.value + "`: " + why };
  }
  const why = NEVER.get(first.value);
  return why === undefined ? null : { offset: st.start, why: "`" + first.text.toUpperCase() + "`: " + why };
}

export const NO_TRANSACTION = "`-- lith:no-transaction`: SQLite's pending migrations are applied in one transaction, none can opt out";

/** The first thing in a migration that cannot be there; null when there is none. */
export function unsupportedIn(sql: string): Unsupported | null {
  let statements: Statement[];
  try {
    statements = splitStatements(tokenize(sql));
  } catch (e) {
    if (!(e instanceof LexError)) throw e;
    // SQLite says what is wrong there, but only after it has run what comes before.
    return unsupportedIn(sql.slice(0, e.offset));
  }
  for (const st of statements) {
    const found = unsupportedStatement(st);
    if (found !== null) return found;
  }
  return null;
}
