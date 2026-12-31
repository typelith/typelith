// An upgrade is whole or did not happen. In one process: `migrate`. With a file of its own, for upgrades that are cut off
// or meet each other: `migrate old|slow|state <path> <wal: 0|1> [busyTimeoutMs] [sync | async] [hold | lock | wait]`, driven by e2e-sqlite.test.mjs.
import { defineSchema, MigrationError, SqlError, type Migration, type Schema } from "@typelith/db";
import { existsSync, writeFileSync } from "lith:fs";
import { sleepSync } from "lith:process";
import { asyncDriver, createDatabase, createSyncDatabase, type SyncDriver } from "@typelith/db/driver";
import { nativeSqliteDriver, open, openSync } from "@typelith/db/sqlite";

const OLD: readonly Migration[] = [
  { version: 1, name: "init", sql: "create table person (id integer primary key, name text not null);\ncreate table post (id integer primary key, person integer not null references person (id) on delete cascade);" },
  { version: 2, name: "rows", sql: "insert into person values (1, 'ada'), (2, 'bob');\ninsert into post values (10, 1), (11, 2);" },
];
const MORE: readonly Migration[] = [
  { version: 3, name: "table", sql: "create table tag (id integer primary key);\nalter table person add column age integer;\nupdate person set name = upper(name);" },
  { version: 4, name: "drop", sql: "drop table post;" },
];
const next = (sql: string): Migration => ({ version: 5, name: "last", sql });
const schemaOf = (migrations: readonly Migration[]): Schema => defineSchema({ dialect: "sqlite", migrations });
const old = schemaOf(OLD);

/** All that is in a file, as the version before the upgrade sees it. */
function state(path: string): string {
  const db = openSync(path, { schema: old });
  try {
    const all = (sql: string): string => JSON.stringify(db.unsafe.query(sql));
    return [all("select name, sql from sqlite_master order by name"), all("select * from _lith_migrations order by version"), all("select * from person order by id"), all("select * from post order by id"), all("pragma integrity_check")].join("\n");
  } finally {
    db.close();
  }
}
function said(e: unknown): string {
  return e instanceof MigrationError ? e.reason + " " + String(e.version) + " " + e.kind : e instanceof SqlError ? e.kind : String(e);
}

async function together(): Promise<void> {
  for (const api of ["sync", "async"]) {
    const options = { schema: schemaOf([]), migrate: false };
    const history = api === "sync" ? openSync(":memory:", options) : await open(":memory:", options);
    try {
      await history.unsafe.execute("create table _LITH_MIGRATIONS (version integer, name text, checksum text)");
      await history.unsafe.execute("insert into _LITH_MIGRATIONS values (1, 'first', 'abc')");
      try {
        await history.migrate();
        throw new Error(api + " missed uppercase migration history");
      } catch (e) {
        if (!(e instanceof MigrationError && e.reason === "missing_migration" && e.version === 1)) throw e;
      }
    } finally {
      await history.close();
    }
    const upgrade = async (path: string, migrations: readonly Migration[], before = ""): Promise<string> => {
      const options = { schema: schemaOf([...OLD, ...migrations]), migrate: false };
      if (api === "sync") {
        const db = openSync(path, options);
        try {
          if (before !== "") db.unsafe.execute(before);
          return db.migrate().map(m => m.version).join();
        } catch (e) {
          return said(e) + (e instanceof Error ? " | " + e.message : "");
        } finally {
          db.close();
        }
      }
      const db = await open(path, options);
      try {
        if (before !== "") await db.unsafe.execute(before);
        return (await db.migrate()).map(m => m.version).join();
      } catch (e) {
        return said(e);
      } finally {
        await db.close();
      }
    };
    const fresh = (name: string): string => {
      const path = api + "-" + name + ".db";
      openSync(path, { schema: old }).close();
      return path;
    };
    const kept = async (label: string, migrations: readonly Migration[], before = ""): Promise<void> => {
      const path = fresh(label.replace(/\W/g, "-")), was = state(path), result = await upgrade(path, migrations, before);
      console.log(api + " " + label + ": " + result + (state(path) === was ? "" : " BUT THE FILE CHANGED"));
    };
    await kept("the last fails", [...MORE, next("create table a (x);\ninsert into person (id, name) values (1, 'twice');")]);
    await kept("one in the middle fails", [MORE[0]!, { version: 4, name: "bad", sql: "create tabel b (y);" }, next("create table a (x);")]);
    // SQLite has ended the transaction itself by then.
    await kept("a conflict that rolls back", [...MORE, next("create table a (x);\ninsert or rollback into person (id, name) values (1, 'twice');\ncreate table b (x);")]);
    await kept("a raise that rolls back", [...MORE, next("create trigger t before insert on person begin select raise(rollback, 'no'); end;\ninsert into person (id, name) values (3, 'eve');")]);
    for (const [label, sql] of [
      ["vacuum", "vacuum;"],
      ["commit", "create table a (x);\ncommit;"],
      ["BOM commit", "create table a (x);\n\ufeffCOMMIT; insert into missing values(1);"],
      ["commit before a text without an end", "create table a (x);\ncommit;\ninsert into person (name) values ('"],
      ["foreign keys off", "pragma foreign_keys = off;"],
      ["quoted foreign keys", "pragma main.'foreign_keys' = off;"],
      ["a marker", "-- lith:no-transaction\ncreate table a (x);"],
    ] as const) await kept(label, [...MORE, next(sql)]);
    // Who turns foreign keys off to rebuild a table is told of what it broke.
    await kept("references to nothing", [{ version: 3, name: "gone", sql: "delete from person where id = 2;" }], "pragma foreign_keys = off");

    const rebuilt = fresh("rebuilt");
    const REBUILD = "create table person2 (id integer primary key, name text not null, note text);\ninsert into person2 select id, name, null from person;\ndrop table person;\nalter table person2 rename to person;";
    const done = await upgrade(rebuilt, [{ version: 3, name: "rebuild", sql: REBUILD }], "pragma foreign_keys = off");
    const after = openSync(rebuilt, { schema: schemaOf([...OLD, { version: 3, name: "rebuild", sql: REBUILD }]) });
    console.log(api + " rebuilt: " + done + ", posts " + JSON.stringify(after.unsafe.query("select id from post order by id").map(r => r["id"])));
    after.close();

    const good = fresh("good");
    const words = next("-- commit;\ninsert into person (id, name) values (3, 'x; commit; vacuum');\ncreate table \"begin\" (\"end\" int);\ncreate trigger t after insert on person begin insert into \"begin\" values (case when 1 then new.id end); update \"begin\" set \"end\" = 5; end;\ncreate trigger t2 after insert on \"begin\" begin update \"begin\" set end = new.end + 1 where end = new.end; delete from \"begin\" where end = case new.end when 0 then 0 else -1 end; end;\ninsert into person (id, name) values (4, 'y');");
    console.log(api + " all work: " + await upgrade(good, [...MORE, words]) + ", again: [" + await upgrade(good, [...MORE, words]) + "]");
    const empty = api + "-empty.db";
    console.log(api + " a new file: " + await upgrade(empty, MORE));
  }
}

/** Far more than the page cache that `controlled` allows: most of it is on the disk before the pause, in both journal modes. */
const BIG = "create table big (n integer primary key, t text);\ninsert into big with recursive s(n) as (select 1 union all select n + 1 from s where n < 240000) select n, zeroblob(120) from s;";
const SLOW: readonly Migration[] = [
  ...MORE,
  { version: 5, name: "big", sql: BIG },
  { version: 6, name: "end", sql: "drop table big;" },
];
// The file already has its journal mode. For contention, pause before a rollback journal spills and excludes readers.
function controlled(path: string, role: string, timeout: number): SyncDriver {
  const db = nativeSqliteDriver(path);
  db.exec("pragma busy_timeout = " + timeout);
  // Said here, because each SQLite has its own idea of it, and on macOS this is the one of the system.
  db.exec("pragma cache_size = 500");
  db.exec("pragma cache_spill = 500");
  return {
    dialect: db.dialect,
    prepare: sql => db.prepare(sql),
    close: () => db.close(),
    exec(sql: string): void {
      if (role === "wait" && sql === "BEGIN IMMEDIATE") writeFileSync("wait", "");
      db.exec(sql);
      if ((role === "hold" && sql === BIG) || (role === "lock" && sql === "BEGIN IMMEDIATE")) {
        writeFileSync(role, "");
        const deadline = Date.now() + 30000;
        while (!existsSync("release")) {
          if (Date.now() >= deadline) throw new Error("no release from parent");
          sleepSync(5);
        }
      }
    },
  };
}

export async function migrate(args: readonly string[]): Promise<void> {
  const [what = "", path = "", wal = "0", timeout = "0", api = "sync", role = ""] = args;
  const options = { wal: wal === "1", busyTimeoutMs: Number(timeout) };
  if (what === "") return together();
  if (what === "old") openSync(path, { schema: old, ...options }).close();
  if (what === "state") console.log(state(path));
  if (what === "slow") {
    try {
      const schema = schemaOf([...OLD, ...SLOW]);
      const all = { schema, migrate: false, ...options };
      const driver = role === "" ? null : controlled(path, role, options.busyTimeoutMs);
      const db = driver === null ? (api === "async" ? await open(path, all) : openSync(path, all))
        : api === "async" ? createDatabase(asyncDriver(driver), schema) : createSyncDatabase(driver, schema);
      try {
        console.log("applied [" + (await db.migrate()).map(m => m.version).join() + "]");
      } finally {
        await db.close();
      }
    } catch (e) {
      console.log(said(e) + ": " + (e instanceof Error ? e.message : ""));
    }
  }
}
