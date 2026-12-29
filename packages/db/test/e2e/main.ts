// @typelith/db/sqlite end to end over lith:native:db_sqlite: packages/db/test/e2e-sqlite.test.mjs builds this program (dev and release) against the
// SQLite archive and compares its output with main.expected (produced by Node over node:sqlite).
import { defineSchema, MigrationError, SqlError, type Cell } from "@typelith/db";
import { nativeSqliteDriver, open, openSync } from "@typelith/db/sqlite";
import { argv, exit } from "lith:process";
import * as app from "./db.js";
import { int64 } from "./int64.js";
import { migrate } from "./migrate.js";
import { rowid } from "./rowid.js";

if (argv[2] === "int64") { await int64(); exit(0); }
if (argv[2] === "rowid") { await rowid(); exit(0); }
if (argv[2] === "migrate") { await migrate(argv.slice(3)); exit(0); }

function hex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    out += (b < 16 ? "0" : "") + b.toString(16);
  }
  return "x'" + out + "'";
}

function show(c: Cell): string {
  if (c === null) return "null";
  if (typeof c === "number") return "number " + String(c);
  if (typeof c === "string") return "text " + JSON.stringify(c);
  if (c instanceof Uint8Array) return "blob " + hex(c);
  return typeof c + " " + String(c);
}

function user(u: app.UserRow | null): string {
  if (u === null) return "null";
  return String(u.id) + " " + u.name + " email=" + (u.email ?? "null") + " score=" + String(u.score) + " active=" + String(u.active) +
    " born=" + (u.born === null ? "null" : u.born.toISOString()) + " avatar=" + (u.avatar === null ? "null" : hex(u.avatar) + "/" + String(u.avatar.length));
}

function names(rows: readonly app.NameRow[]): string {
  return rows.map((r) => String(r.id) + ":" + r.name).join(",");
}

/** A failure as kind, code, constraint and query (and the message unless the backends word it differently). */
function failure(label: string, e: unknown, withMessage: boolean): void {
  if (e instanceof MigrationError) {
    console.log(label + ": migration " + e.reason + " version " + String(e.version) + " kind " + e.kind);
  } else if (e instanceof SqlError) {
    const code = e.code === null ? "null" : String(e.code);
    console.log(label + ": " + e.kind + " code=" + code + " constraint=" + (e.constraint ?? "-") + " query=" + (e.query ?? "-") +
      (withMessage ? " | " + e.message : ""));
  } else if (e instanceof Error) {
    console.log(label + ": " + e.message);
  } else {
    console.log(label + ": " + String(e));
  }
}

async function expectFail(label: string, withMessage: boolean, f: () => Promise<unknown>): Promise<void> {
  try {
    await f();
    console.log(label + ": no error");
  } catch (e) {
    failure(label, e, withMessage);
  }
}

function expectFailSync(label: string, withMessage: boolean, f: () => unknown): void {
  try {
    f();
    console.log(label + ": no error");
  } catch (e) {
    failure(label, e, withMessage);
  }
}

// ---- async API
const db = await open(":memory:", { schema: app.schema });
for (const row of await db.unsafe.query("select version, name from _lith_migrations order by version")) {
  console.log("migrated " + show(row["version"] ?? null) + " " + show(row["name"] ?? null));
}
console.log("migrate again " + String((await db.migrate()).length));

const ada = await db.single(app.createUser({ name: "ada", email: "ada@example.com" }));
const bob = await db.single(app.createUser({ name: "bob", email: null }));
const carol = await db.single(app.createFull({
  name: "carol", email: "carol@example.com", score: 2.5, active: false, born: new Date(Date.UTC(1990, 4, 17, 8, 30)), avatar: new Uint8Array([0, 1, 2, 254, 255]),
}));
const dave = await db.single(app.createFull({ name: "dave", email: null, score: -1, active: true, born: null, avatar: new Uint8Array(0) }));
console.log("ids " + String(ada.id) + " " + String(bob.id) + " " + String(carol.id) + " " + String(dave.id));
for (const id of [1, 2, 3, 4]) console.log("user " + user(await db.first(app.getUser({ id }))));
console.log("first missing " + user(await db.first(app.getUser({ id: 99 }))));
console.log("all " + names(await db.query(app.allUsers())));
console.log("above 0 " + names(await db.query(app.usersAbove({ min: 0 }))));
const top = await db.first(app.usersAbove({ min: 100 }));
console.log("above 100 " + (top === null ? "null" : top.name));
console.log("count " + String((await db.single(app.countUsers())).n));
const set = await db.execute(app.setScore({ id: 2, score: 7 }));
console.log("execute rowsAffected " + String(set.rowsAffected) + " lastInsertId " + String(set.lastInsertId));
const none = await db.execute(app.setScore({ id: 42, score: 7 }));
console.log("execute none rowsAffected " + String(none.rowsAffected));
await expectFail("single many", true, () => db.single(app.allUsers()));
await expectFail("single none", true, () => db.single(app.getUser({ id: 99 })));
await expectFail("query without columns", true, () => db.query(app.setScore({ id: 1, score: 1 })));

// stream: 1000 rows cross several 256-row batches; leaving the loop early closes the statement, which is then reusable
let sum = 0;
let seen = 0;
for await (const r of db.stream(app.series({ count: 1000 }))) {
  sum += r.n;
  seen++;
  if (seen === 700) break;
}
console.log("stream break " + String(seen) + " sum " + String(sum));
let all = 0;
for await (const r of db.stream(app.series({ count: 1000 }))) all += r.n;
console.log("stream all " + String(all));
console.log("query series " + String((await db.query(app.series({ count: 300 }))).length));

// transactions and savepoints
await db.transaction(async (tx) => {
  await tx.execute(app.createUser({ name: "eve", email: null }));
});
await expectFail("rollback", true, () => db.transaction(async (tx) => {
  await tx.execute(app.createUser({ name: "frank", email: null }));
  throw new Error("abandon frank");
}));
await db.transaction(async (tx) => {
  await tx.execute(app.createUser({ name: "gina", email: null }));
  await expectFail("savepoint", true, () => tx.transaction(async (inner) => {
    await inner.execute(app.createUser({ name: "hank", email: null }));
    console.log("inside savepoint " + names(await inner.query(app.allUsers())));
    throw new Error("abandon hank");
  }));
  await tx.transaction(async (inner) => {
    await inner.execute(app.createUser({ name: "iris", email: null }));
  });
}, { mode: "immediate" });
console.log("after transactions " + names(await db.query(app.allUsers())));

// errors
await expectFail("unique", true, () => db.single(app.createUser({ name: "ada", email: null })));
await expectFail("unique email", true, () => db.single(app.createUser({ name: "zed", email: "ada@example.com" })));
await expectFail("not null", true, () => db.unsafe.execute("insert into users (name) values (null)"));
await expectFail("check", true, () => db.execute(app.setActive({ id: 1, active: 5 })));
await expectFail("foreign key", true, () => db.execute(app.addPost({ userId: 999, title: "orphan" })));
await expectFail("check posts", true, () => db.execute(app.addPost({ userId: 1, title: "" })));
await db.execute(app.addPost({ userId: 1, title: "hello" }));
await expectFail("syntax", false, () => db.unsafe.query("selec 1"));
await expectFail("bad migration", false, () => open(":memory:", {
  schema: defineSchema({ dialect: "sqlite", migrations: [{ version: 1, name: "ok", sql: "create table a (x);" }, { version: 2, name: "bad", sql: "create tabel b (y);" }] }),
}));
await expectFail("schema dialect", true, () => open(":memory:", { schema: defineSchema({ dialect: "pg", migrations: [] }) }));

// one column, several storage classes (MIXED in a batch), NULL, BLOB
for (const v of [1, "two", 3.5, new Uint8Array([10, 11]), null, 9007199254740991, -42, "", new Uint8Array(0)]) await db.execute(app.addLoose({ v }));
for (const r of await db.query(app.allLoose())) console.log("loose " + String(r.k) + " " + show(r.v));
// (no typeof(v) here: node:sqlite binds every JS number as REAL, lith-db binds integral ones as INTEGER)
for (const row of await db.unsafe.query("select k, v from loose where k in (?, ?, ?) order by k", [1, 4, 5])) {
  console.log("unsafe " + show(row["k"] ?? null) + " " + show(row["v"] ?? null));
}
for (const row of await db.unsafe.query("select k from loose where v = :a or v = :b order by k", { a: "two", b: 3.5 })) console.log("named " + show(row["k"] ?? null));

// 64-bit integers: a safe one reads as number, one outside ±(2^53 − 1) is an error, not a rounded number
await db.unsafe.execute("insert into nums (n) values (9007199254740991), (-9007199254740991), (12)");
console.log("nums " + (await db.query(app.allNums())).map((r) => String(r.n)).join(","));
await db.unsafe.execute("insert into nums (n) values (9223372036854775807)");
await expectFail("int64 overflow", false, () => db.query(app.allNums()));
await db.unsafe.execute("delete from nums where n > 9007199254740991");
console.log("nums again " + String((await db.query(app.allNums())).length));

await db.close();
await db.close();
await expectFail("after close", true, () => db.query(app.allUsers()));

// ---- synchronous API
const s = openSync(":memory:", { schema: app.schema });
s.single(app.createUser({ name: "sync-ada", email: null }));
s.transaction((tx) => {
  tx.execute(app.createUser({ name: "sync-bob", email: null }));
  expectFailSync("sync savepoint", true, () => tx.transaction((inner) => {
    inner.execute(app.createUser({ name: "sync-gone", email: null }));
    throw new Error("abandon");
  }));
});
expectFailSync("sync rollback", true, () => s.transaction((tx) => {
  tx.execute(app.createUser({ name: "sync-gone-too", email: null }));
  throw new Error("abandon too");
}));
console.log("sync all " + names(s.query(app.allUsers())));
let n = 0;
for (const r of s.stream(app.series({ count: 600 }))) {
  n += r.n;
  if (r.n === 300) break;
}
console.log("sync stream " + String(n));
console.log("sync first " + user(s.first(app.getUser({ id: 1 }))));
expectFailSync("sync unique", true, () => s.single(app.createUser({ name: "sync-ada", email: null })));
s.close();
expectFailSync("sync after close", true, () => s.query(app.allUsers()));
console.log("done");

// Silent assertions keep the Node transcript unchanged.
function checkLeases(): void {
  const driver = nativeSqliteDriver(":memory:");
  driver.exec("create table p(x unique); insert into p values(1); create table f(y references p(x))");
  let nested = false;
  try {
    driver.exec("insert into p values(1)");
  } catch (outer) {
    try {
      driver.exec("insert into f values(2)");
    } catch (inner) {
      if (!(inner instanceof SqlError) || inner.kind !== "foreign_key_violation" || inner.code !== 787) throw inner;
      nested = true;
    }
    if (!(outer instanceof SqlError) || outer.kind !== "unique_violation" || outer.code !== 2067 || outer.constraint !== "p.x") throw outer;
  }
  if (!nested) throw new Error("missing nested SQL errors");
  const s = driver.prepare("select ? as b union all select x'ff'");
  if (!s.info.readonly || s.info.paramCount !== 1 || s.info.columns[0]?.name !== "b") throw new Error("prepared metadata");
  const old = s.query([new Uint8Array([0, 7, 8]).subarray(1)]);
  const blob = old.next(1)?.columns[0]?.[0];
  const current = s.query([new Uint8Array([9, 10])]);
  let stale = false;
  try { old.next(1); } catch (e) {
    if (!(e instanceof SqlError) || e.message !== "lith-db: stale cursor") throw e;
    stale = true;
  }
  let rejected = false;
  try { s.query([1, 2]); } catch (e) {
    if (!(e instanceof SqlError) || e.message !== "lith-db: invalid parameter segment") throw e;
    rejected = true;
  }
  if (!rejected) throw new Error("too many bindings");
  const fresh = current.next(1)?.columns[0]?.[0];
  current.next(1);
  if (!stale || !(fresh instanceof Uint8Array) || fresh[0] !== 9 ||
      !(blob instanceof Uint8Array) || blob.length !== 2 || blob[0] !== 7 || blob[1] !== 8) throw new Error("cursor lease");
  s.close();
  let closed = false;
  try { current.next(1); } catch (e) {
    if (!(e instanceof SqlError) || e.kind !== "connection") throw e;
    closed = true;
  }
  if (!closed) throw new Error("read after finalize");
  const pools = driver.prepare("select ?, ?, ?, ?, ?, ?, ?");
  const batch = pools.query(["雪", "🌊", new Uint8Array([1, 2]), new Uint8Array([3]), null, true, 1.25]).next(8);
  const first = batch?.columns[2]?.[0];
  const second = batch?.columns[3]?.[0];
  if (batch?.columns[0]?.[0] !== "雪" || batch?.columns[1]?.[0] !== "🌊" ||
      !(first instanceof Uint8Array) || first[1] !== 2 || !(second instanceof Uint8Array) || second[0] !== 3 ||
      batch?.columns[4]?.[0] !== null || batch?.columns[5]?.[0] !== 1 || batch?.columns[6]?.[0] !== 1.25) {
    throw new Error("multiple variable-length columns");
  }
  pools.close();
  const writes = driver.prepare("insert into p values(2),(3),(4) returning x, case x when 3 then zeroblob(52428800) else x'42' end");
  const returning = writes.query([]);
  if (returning.next(8)?.columns[0]?.[0] !== 2) throw new Error("first returning row");
  const huge = returning.next(8)?.columns[1]?.[0];
  if (!(huge instanceof Uint8Array) || huge.length !== 52428800 || huge[52428799] !== 0) throw new Error("overflow segment");
  if (returning.next(8)?.columns[0]?.[0] !== 4 || returning.next(8) !== null) throw new Error("last returning row");
  writes.close();
  const count = driver.prepare("select count(*) from p");
  if (count.query([]).next(1)?.columns[0]?.[0] !== 4) throw new Error("replayed returning");
  count.close();
  driver.close();
}
checkLeases();
