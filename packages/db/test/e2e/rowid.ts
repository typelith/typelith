// Row ids outside ±(2^53 − 1): the write took effect, so it must report success, exactly, and so must every later write on
// the connection (whose last insert id is still that one). `<exe> rowid` runs it (main.ts); it leaves rowid.db behind.
import { defineSchema } from "@typelith/db";
import { open, openSync } from "@typelith/db/sqlite";

const schema = defineSchema({ dialect: "sqlite", migrations: [{ version: 1, name: "t", sql: "create table t (id integer primary key, n integer not null)" }] });
const ids = [9007199254740991n, 9007199254740992n, 9007199254740993n, -9007199254740991n, -9007199254740993n, 9223372036854775807n, -9223372036854775808n];

export async function rowid(): Promise<void> {
  const db = await open("rowid.db", { schema });
  for (const id of ids) {
    const inserted = await db.unsafe.execute("insert into t values (?, 0)", [id]);
    const updated = await db.unsafe.execute("update t set n = n + 1 where id = ?", [id]);
    console.log("async", inserted.rowsAffected, typeof inserted.lastInsertId, String(inserted.lastInsertId), updated.rowsAffected, String(updated.lastInsertId));
  }
  await db.close();
  const sync = openSync("rowid.db", { schema });
  for (const id of ids) {
    sync.unsafe.execute("delete from t where id = ?", [id]);
    const inserted = sync.unsafe.execute("insert into t values (?, 1)", [id]);
    const updated = sync.unsafe.execute("update t set n = n + 1 where id = ?", [id]);
    console.log("sync", inserted.rowsAffected, typeof inserted.lastInsertId, String(inserted.lastInsertId), updated.rowsAffected, String(updated.lastInsertId));
  }
  sync.close();
  const again = await open("rowid.db", { schema, readonly: true });
  for (const row of await again.unsafe.query("select id, n from t order by id")) console.log(String(row["id"]), String(row["n"]));
  await again.close();
}
