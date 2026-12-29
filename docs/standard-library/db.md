# Databases

This document describes `@typelith/db`: typed SQL for SQLite, PostgreSQL and MySQL. It is for people who use a database from a program and for people who work on the package.

## Design

Queries are written in `.sql` files, and a generator turns them into typed TypeScript. There is no inline SQL tagging. The types then exist as files on disk, so the editor and the type checker see them.

| Layer | Location |
| --- | --- |
| Public API, migration runner, error type, row reader | `packages/db` (`@typelith/db`), plain TypeScript |
| Generator and the `lith db` command | `packages/db/src/generator`, `packages/db/src/cli` |
| Drivers | `crates/lith-db`, `crates/lith-db-{sqlite,postgres,mysql}` (`rusqlite`, `tokio-postgres`, `mysql_async`) |

The three drivers are separate runtime shards, selected by what a program imports. Install them with `node tools/lith-native.mjs db-archive`. The native module `lith:native:db_sqlite` is owned by `@typelith/db`; other packages get `TSS1038` if they import it.

SQLite is not available on the web target.

## Setting up a project

```json
{
  "imports": { "#db/*": "./.lith/gen/db/*.ts" },
  "lith": { "db": [ { "name": "app", "dialect": "sqlite", "migrations": "./db/migrations", "queries": "./db/queries" } ] }
}
```

| Field | Meaning |
| --- | --- |
| `name` | Generates `.lith/gen/db/<name>.ts`, imported as `#db/<name>` |
| `dialect` | `sqlite`, `pg` or `mysql` |
| `migrations`, `queries` | Directories, relative to `package.json` |
| `types` | Optional module with named types used by overrides |
| `int64` | How 64-bit integer columns read: `auto` (`bigint`, the default), `bigint`, `number` or `string` |

- Migration files are `<version>_<name>.sql`.
- In a query file, `-- name: <name>` starts each statement.
- A column alias overrides type and nullability: `AS "x: T"`, `AS "x!"`, `AS "x?"`.
- For server dialects the generator works offline. Declare parameters with `-- param: id number`, and give computed or ambiguous result columns a typed alias, for example `AS "id!: number"`.

### Commands

```sh
lith db gen [--db <name>]          # generate the files; run before building
lith db check                      # fail if generated files are missing or stale
lith db migration new <name>       # create the next migration file
```

Generation is explicit: there is no build hook. If a build cannot find `#db/<name>`, run `lith db gen`. The command comes from the package's `"lith": { "commands" }` entry.

## Using a database

```ts
import * as sqlite from "@typelith/db/sqlite";
import { schema, getUser } from "#db/app";

const db = await sqlite.open("app.db", { schema });
const user = await db.first(getUser({ id: 1 }));
await db.close();
```

```ts
import { Pool } from "@typelith/db/postgres";   // or "@typelith/db/mysql", or "@typelith/db/server"

const pool = new Pool(url, { schema, maxConnections: 8 });
const db = await pool.open();        // migrates; open(false) only leases a connection
await db.close();
await pool.close();
```

`openSync` is the synchronous form for SQLite.

| Method | Result |
| --- | --- |
| `query(q)` | All rows |
| `first(q)` | First row or `null` |
| `single(q)` | Exactly one row; otherwise `SqlError` (`cardinality`) |
| `stream(q)` | Rows in batches; leaving the loop early closes the statement |
| `execute(q)` | A write |
| `transaction(fn)` | Commit on success, rollback on throw; a savepoint when nested |
| `unsafe.query` / `unsafe.execute` | Untyped SQL text for scripts |

### Transactions

A `Database` is one connection. While a transaction runs, send statements through the `tx` passed to the callback. A statement sent through the outer object would silently join the transaction and roll back with it, so it throws `SqlError`. Calling `transaction` or `migrate` on the same object from inside the callback would wait on itself and also throws. Concurrent work needs its own connection (`pool.open()`).

- PostgreSQL turns `COMMIT` after a failed statement into a rollback without an error. `transaction` checks for this and rejects.
- A MySQL deadlock (error 1213) rolls back the whole transaction. Later statements on `tx` throw `busy`; run the transaction again.

## SQLite

`open` accepts these options besides `schema` and `migrate`.

| Option | Default | Behaviour |
| --- | --- | --- |
| `wal` | leave the file's mode | Switch to write-ahead logging; throws if it cannot |
| `busyTimeoutMs` | `0` | Time to wait for a lock. Waiting blocks the thread |
| `readonly` | `false` | Open an existing file; no creation, no migration. Cannot be combined with `wal` or `migrate: true` |

A transaction that reads and then writes should use `{ mode: "immediate" }`; SQLite does not wait when upgrading a stale read transaction.

### Migrations

All pending migrations run in **one transaction**, together with their records in `_lith_migrations`. Either all apply or the file is unchanged, even if the process is killed. When several processes open the same file, one migrates and the others wait for the write lock (`busyTimeoutMs`), then find nothing to do.

Statements that cannot work inside that transaction are rejected with `MigrationError` before anything runs: `VACUUM`, `ATTACH`, `DETACH`, `BEGIN`, `COMMIT`, `END`, `ROLLBACK`, `SAVEPOINT`, `RELEASE`, `PRAGMA journal_mode`, `PRAGMA foreign_keys`, turning `defer_foreign_keys` off, and the `-- lith:no-transaction` header (PostgreSQL and MySQL only).

> **Rebuilding a referenced table can delete data.** Foreign keys are on during migration. Dropping a table first deletes its rows, and `ON DELETE CASCADE` then deletes the child rows. `defer_foreign_keys` delays checks, not cascades.

Prefer `ALTER TABLE` (add, rename, drop column). If a rebuild is necessary, switch foreign keys off outside the migration:

```ts
const db = openSync(path, { schema, migrate: false });
db.unsafe.execute("pragma foreign_keys = off");
db.migrate();
db.unsafe.execute("pragma foreign_keys = on");
```

With foreign keys off, the runner runs `PRAGMA foreign_key_check` before committing and rolls back on any violation.

## PostgreSQL and MySQL

| Topic | PostgreSQL | MySQL and MariaDB |
| --- | --- | --- |
| TLS | rustls; libpq `sslmode` values | `mysql_async` URL options (`require_ssl`, `verify_ca`, `verify_identity`) |
| Pool | Own bounded pool; waiting more than 30 s fails with `busy` | The `mysql_async` pool; sessions use UTC and `utf8mb4` |
| `SqlError.code` | SQLSTATE | Error number |

- `sslmode=verify-full` trusts the public web roots, or `sslrootcert=<PEM>`. `verify-ca` does not check the host name and therefore requires `sslrootcert`.
- Statements are prepared by the server and rows are decoded from the binary protocol. Date and time, `UUID`, `NUMERIC`/`DECIMAL` and `JSON` types arrive as text. Other unsupported column types raise `SqlError`.
- An integer parameter that is not an integer, or does not fit 64 bits, is an error. It is not truncated. An invalid `Date` is an error.
- Before a connection returns to the pool it is rolled back and its session locks are released. A connection that cannot be reset is closed.

### Cursors

A statement can have several cursors open at once. A background task reads rows under the session lock into a bounded buffer. A cursor left half read does not block other work on the session: the rest of its rows are buffered, up to 64 MiB, after which that cursor fails. Leaving the loop, closing the statement or closing the session stops the cursor; a statement still running after 100 ms is cancelled on the server. In a PostgreSQL transaction, such a cancellation fails the transaction.

## Errors and values

Errors are `SqlError` with a `kind`, the database code, constraint name and message. Integers outside the safe range arrive as `bigint` in the untyped API. A column typed as `number` throws if the value is outside the safe integer range. Parameters may be `number`, `bigint`, `string`, `boolean`, `Date`, `Uint8Array` or `null`.

## Notes on the implementation

- Rows cross the boundary as columnar batches, and parameters as one segment. Both layouts are declared once in `tools/wire/sab-schemas.ts`, and `node tools/gen.mjs --only sab` generates the TypeScript and Rust sides. Neither side writes offsets by hand.
- A SQLite row batch is at most 1 MiB; a larger row is sent alone.

## Tests

```sh
cargo test --locked -p lith-db -p lith-db-sqlite -p lith-db-postgres -p lith-db-mysql
node --import ./packages/host-node/src/ts-loader.mjs --test packages/db/test/*.test.mjs
```

The server test (`packages/db/test/server/main.ts`) needs `LITH_TEST_PG` and `LITH_TEST_MYSQL` and empties the table `lith_probe`, so point it only at throwaway databases.
