// The open options of @typelith/db/sqlite over a real file: WAL, the busy timeout, readonly, and what a wrong combination says.
import { defineSchema, SqlError } from "@typelith/db";
import { open, openSync, type SqliteOpenOptions } from "@typelith/db/sqlite";

const schema = defineSchema({ dialect: "sqlite", migrations: [{ version: 1, name: "t", sql: "create table t (x integer not null)" }] });
const path = "open.db";

function failure(options: SqliteOpenOptions, file: string = path): string {
  try {
    openSync(file, options).close();
    return "opened";
  } catch (e) {
    return e instanceof SqlError ? "SqlError " + e.kind : e instanceof Error ? e.name + " " + e.message : "?";
  }
}

console.log("missing " + failure({ schema, readonly: true }));

const plain = openSync(path, { schema });
console.log("default " + String(plain.unsafe.query("pragma journal_mode")[0]?.["journal_mode"]) + " " + String(plain.unsafe.query("pragma busy_timeout")[0]?.["timeout"]));
plain.close();

const writer = await open(path, { schema, wal: true, busyTimeoutMs: 250 });
console.log("writer " + String((await writer.unsafe.query("pragma journal_mode"))[0]?.["journal_mode"]) + " " + String((await writer.unsafe.query("pragma busy_timeout"))[0]?.["timeout"]));

const reader = await open(path, { schema, readonly: true });
const other = openSync(path, { schema, busyTimeoutMs: 250 });
await writer.transaction(async (tx) => {
  await tx.unsafe.execute("insert into t (x) values (7)");
  // WAL: a reader is not blocked by the open write transaction and does not see it
  console.log("during " + String((await reader.unsafe.query("select count(*) as n from t"))[0]?.["n"]));
  const start = performance.now();
  try {
    other.unsafe.execute("insert into t (x) values (8)");
    console.log("second writer got in");
  } catch (e) {
    console.log("second writer " + (e instanceof SqlError ? e.kind : "?") + " waited " + String(performance.now() - start >= 200));
  }
}, { mode: "immediate" });
console.log("after " + String((await reader.unsafe.query("select count(*) as n from t"))[0]?.["n"]));
try {
  await reader.unsafe.execute("insert into t (x) values (9)");
  console.log("readonly wrote");
} catch (e) {
  console.log("readonly " + (e instanceof SqlError ? e.kind + " " + String(e.code) : "?"));
}
other.close();
await reader.close();
await writer.close();

console.log(failure({ schema, readonly: true, wal: true }));
console.log(failure({ schema, readonly: true, migrate: true }));
console.log(failure({ schema, busyTimeoutMs: -1 }));
console.log(failure({ schema, busyTimeoutMs: 1.5 }));
