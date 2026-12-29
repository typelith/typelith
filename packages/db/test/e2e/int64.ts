// INT64 ⇄ bigint over the native SQLite backend: every value is bound (a safe `number` as INTEGER, a
// `bigint` as INT64), stored, and read back through SqlRowBatchSegment; SQLite's own `cast(v as text)` shows the stored integer.
// (node:sqlite gives the same bigint rows; it binds every JS number as REAL where lith-db binds integral ones as INTEGER.)
// `<exe> int64` runs it (main.ts); e2e-sqlite.test.mjs checks the output line by line in dev and release.
import { defineSchema, SqlError } from "@typelith/db";
import { open } from "@typelith/db/sqlite";

export async function int64(): Promise<void> {
  const db = await open(":memory:", {
    schema: defineSchema({ dialect: "sqlite", migrations: [{ version: 1, name: "n", sql: "create table n (k integer primary key, v)" }] }),
  });
  const values: (number | bigint)[] = [
    9007199254740991, -9007199254740991, 9007199254740992n, -9007199254740992n,
    9223372036854775807n, -9223372036854775807n, -9223372036854775808n, 0n, 42, 9007199254740992,
  ];
  for (let k = 0; k < values.length; k++) await db.unsafe.execute("insert into n (k, v) values (?, ?)", [k, values[k] ?? null]);
  for (const row of await db.unsafe.query("select k, v, typeof(v) as t, case typeof(v) when 'integer' then cast(v as text) else '-' end as s from n order by k")) {
    const v = row["v"] ?? null;
    console.log(String(row["k"]) + " " + typeof v + " " + String(v) + " " + String(row["t"]) + " " + String(row["s"]));
  }
  // a bigint parameter compares exactly against the stored INT64
  for (const probe of [9223372036854775807n, -9223372036854775808n, 9007199254740993n]) {
    const hit = await db.unsafe.query("select k from n where v = ?", [probe]);
    console.log("eq " + String(probe) + " " + String(hit.length));
  }
  // arithmetic on the far side of 2^53 stays exact
  const sum = await db.unsafe.query("select v - 1 as w from n where k = 2");
  console.log("minus " + typeof sum[0]?.["w"] + " " + String(sum[0]?.["w"]));
  try {
    await db.unsafe.execute("insert into n (k, v) values (?, ?)", [99, 9223372036854775808n]);
    console.log("overflow bound");
  } catch (e) {
    console.log("overflow " + (e instanceof SqlError ? e.kind : "?"));
  }
  await db.close();
}
