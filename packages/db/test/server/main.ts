// Run against disposable databases only.
import { env } from "lith:process";
import { defineSchema, query, SqlError, type Database, type Transaction } from "../../src/index.js";
import { Pool, backend } from "../../src/server.js";
import { decodeSegment, parameters, segmentDone } from "../../src/core/segment.js";

const read = query<{ id: number }, string>("read",
  { pg: "SELECT label FROM lith_probe WHERE id = $1", mysql: "SELECT label FROM lith_probe WHERE id = ?" },
  ["id"], (row) => row.text(0));

// A statement whose first row (over one 1 MiB segment, so a read hands it over at once) is followed by 30 s of
// server time: leaving it early must not hold the session.
const BIG = 1100000;
const slow = query<Record<string, never>, string>("slow", {
  pg: "SELECT CASE WHEN n = 1 THEN repeat('x', " + String(BIG) + ") ELSE pg_sleep(30)::text END AS v FROM (VALUES (1), (2)) AS t(n)",
  mysql: "SELECT CASE WHEN n = 1 THEN REPEAT('x', " + String(BIG) + ") ELSE CAST(SLEEP(30) AS CHAR) END AS v FROM (SELECT 1 AS n UNION ALL SELECT 2) AS t",
}, [], (row) => row.text(0));
// the same with a first row that fills no batch (it fills what the server itself holds back)
const EARLY = 65536;
const early = query<Record<string, never>, string>("early", {
  pg: "SELECT CASE WHEN n = 1 THEN repeat('x', " + String(EARLY) + ") ELSE pg_sleep(30)::text END AS v FROM (VALUES (1), (2)) AS t(n)",
  mysql: "SELECT CASE WHEN n = 1 THEN REPEAT('x', " + String(EARLY) + ") ELSE CAST(SLEEP(30) AS CHAR) END AS v FROM (SELECT 1 AS n UNION ALL SELECT 2) AS t",
}, [], (row) => row.text(0));
const series = query<{ base: number }, number>("series", {
  pg: "SELECT $1::int8 * 10 + g AS v FROM generate_series(1, 3) AS g ORDER BY g",
  mysql: "SELECT ? * 10 + n AS v FROM (SELECT 1 AS n UNION ALL SELECT 2 UNION ALL SELECT 3) AS t ORDER BY n",
}, ["base"], (row) => row.int(0));
const many = query<Record<string, never>, number>("many", {
  pg: "SELECT g AS v FROM generate_series(1, 1000) AS g",
  mysql: "SELECT a.d * 100 + b.d * 10 + c.d + 1 AS v FROM " + ["a", "b", "c"].map((t) =>
    "(SELECT 0 AS d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3 UNION ALL SELECT 4 UNION ALL SELECT 5" +
    " UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) AS " + t).join(", "),
}, [], (row) => row.int(0));

const BOUND_MS = 10000;

function messageOf(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

async function bounded<T>(what: string, run: () => Promise<T>): Promise<T> {
  const start = Date.now();
  let out: T;
  try {
    out = await run();
  } catch (e) {
    throw new Error(what + ": " + messageOf(e));
  }
  const took = Date.now() - start;
  if (took > BOUND_MS) throw new Error(what + " took " + String(took) + " ms (bound " + String(BOUND_MS) + " ms)");
  return out;
}

async function cursors(dialect: "pg" | "mysql", url: string): Promise<void> {
  // two cursors open on ONE native statement: each reads its own rows, a released one is stale and frees nothing else
  const native = backend(url, 1);
  const session = native.session();
  await session.connect();
  await bounded(dialect + " two native cursors on one statement", async () => {
    try {
      const stmt = session.statement(dialect === "pg"
        ? "SELECT $1::int8 * 10 + g AS v FROM generate_series(1, 3) AS g ORDER BY g"
        : "SELECT ? * 10 + n AS v FROM (SELECT 1 AS n UNION ALL SELECT 2 UNION ALL SELECT 3) AS t ORDER BY n");
      // described like every driver statement (the column count fixes the width of an empty final segment)
      if ((await stmt.describe()).length !== 1) throw new Error("described columns");
      const gens = [stmt.query(parameters([1])), stmt.query(parameters([2]))];
      const rows: number[][] = [[], []];
      const done = [false, false];
      for (let i = 0; i < 5; i++) {
        for (let k = 0; k < 2; k++) {
          const g = gens[k] ?? 0;
          if (done[k] === true) continue;
          const buffer = await stmt.read(g, 1);
          const batch = decodeSegment(buffer, g, 1);
          for (let r = 0; r < batch.rowCount; r++) rows[k]?.push(Number(batch.columns[0]?.[r]));
          if (segmentDone(buffer)) done[k] = true;
        }
      }
      if (rows[0]?.join() !== "11,12,13" || rows[1]?.join() !== "21,22,23" || done.includes(false)) {
        throw new Error("concurrent cursors on one statement " + JSON.stringify(rows) + " " + JSON.stringify(done));
      }
      const third = stmt.query(parameters([3]));
      stmt.release(third);
      try {
        await stmt.read(third, 1);
        throw new Error("a released cursor still reads");
      } catch (e) {
        if (!messageOf(e).includes("stale cursor")) throw e;
      }
      const fourth = stmt.query(parameters([4]));
      const last = decodeSegment(await stmt.read(fourth, 8), fourth, 1);
      if (last.rowCount !== 3 || Number(last.columns[0]?.[0]) !== 41) throw new Error("cursor after a release " + String(last.rowCount));
    } finally {
      await session.close();
      await native.close();
    }
  });
  const schema = defineSchema({ dialect, migrations: [] });
  const pool = new Pool(url, { schema, maxConnections: 1 });
  // the database already carries check()'s migrations: lease without migrating
  const db = await pool.open(false);
  try {
    // first(): one row, then the cursor is released while the statement still runs
    const head = await bounded(dialect + " first() of a slow statement and the next query", async () => {
      const v = await db.first(slow({}));
      await db.unsafe.query("SELECT 1 AS one");
      return v;
    });
    if (head?.length !== BIG) throw new Error("slow first row " + String(head?.length));
    const small = await bounded(dialect + " first() of a slow statement with a small first row", async () => {
      const v = await db.first(early({}));
      await db.first(series({ base: 0 }));
      return v;
    });
    if (small?.length !== EARLY) throw new Error("early first row " + String(small?.length));
    // for await … break on a slow statement, then the same session again
    await bounded(dialect + " early break of a slow stream and the next query", async () => {
      for await (const v of db.stream(slow({}))) {
        if (v.length !== BIG) throw new Error("slow stream row " + String(v.length));
        break;
      }
      const one = await db.unsafe.query("SELECT 1 AS one");
      if (Number(one[0]?.["one"]) !== 1) throw new Error("query after the early break");
    });
    // a fast result left early inside a transaction drains within the grace: nothing is cancelled
    await bounded(dialect + " early break inside a transaction", () => db.transaction(async (tx) => {
      for await (const v of tx.stream(many({}))) { if (v < 1 || v > 1000) throw new Error("many " + String(v)); break; }
      const n = await tx.unsafe.query("SELECT 2 AS two");
      if (Number(n[0]?.["two"]) !== 2) throw new Error("transaction after the early break");
    }));
    // results longer than a cursor reads ahead (RL-01): another statement of the same session gets the connection
    const interleaved = async (on: Database | Transaction): Promise<void> => {
      const a = on.stream(many({}))[Symbol.asyncIterator]();
      const b = on.stream(many({}))[Symbol.asyncIterator]();
      const seen: number[][] = [[], []];
      for (let i = 0; i < 1001; i++) {
        for (const [k, it] of [[0, a], [1, b]] as const) {
          const r = await it.next();
          if (r.done !== true) seen[k]?.push(r.value);
        }
      }
      for (const rows of seen) {
        if (rows.length !== 1000 || new Set(rows).size !== 1000 || rows.join() !== seen[0]?.join()) throw new Error("interleaved rows " + String(rows.length));
      }
      let outer = 0;
      for await (const v of on.stream(many({}))) {
        outer++;
        if (v % 100 === 0 && Number((await on.unsafe.query("SELECT 3 AS three"))[0]?.["three"]) !== 3) throw new Error("query inside a stream");
      }
      if (outer !== 1000) throw new Error("outer rows " + String(outer));
    };
    await within(dialect + " long results, interleaved", BOUND_MS, interleaved(db));
    await within(dialect + " long results, interleaved in a transaction", BOUND_MS, db.transaction((tx) => interleaved(tx)));
    // two cursors of the same query, interleaved on one session (the statement cache prepares a second statement)
    await bounded(dialect + " interleaved streams", async () => {
      const a = db.stream(series({ base: 1 }))[Symbol.asyncIterator]();
      const b = db.stream(series({ base: 2 }))[Symbol.asyncIterator]();
      const got: number[][] = [[], []];
      for (let i = 0; i < 4; i++) {
        for (const [k, it] of [[0, a], [1, b]] as const) {
          const r = await it.next();
          if (r.done !== true) got[k]?.push(r.value);
        }
      }
      if (got[0]?.join() !== "11,12,13" || got[1]?.join() !== "21,22,23") throw new Error("rows " + JSON.stringify(got));
    });
  } finally {
    await db.close();
  }
  await pool.close();

  console.log(dialect, "cursors ok");
}

async function check(dialect: "pg" | "mysql", url: string): Promise<void> {
  const schema = defineSchema({ dialect, migrations: [
    { version: 1, name: "probe", sql: "CREATE TABLE lith_probe (id INTEGER PRIMARY KEY, label VARCHAR(32) NOT NULL, optional INTEGER)" },
    { version: 2, name: "big", sql: "ALTER TABLE lith_probe ADD COLUMN big BIGINT" },
  ] });
  const pool = new Pool(url, { schema, maxConnections: 1 });
  const db = await pool.open();
  try {
    await db.unsafe.execute("DELETE FROM lith_probe");
    const result = await db.unsafe.execute("INSERT INTO lith_probe VALUES (:id, :label, :optional, :big)",
      { id: 7, label: "schema ✓", optional: null, big: 9223372036854775807n });
    if (result.rowsAffected !== 1) throw new Error("insert failed");
    try {
      await db.unsafe.execute("INSERT INTO lith_probe (id, label) VALUES (7, 'duplicate')");
      throw new Error("missing unique violation");
    } catch (e) {
      if (!(e instanceof SqlError) || e.kind !== "unique_violation") throw e;
      // the database's own code and constraint come through (SQLSTATE for PostgreSQL, the error number for MySQL)
      if (dialect === "pg" && (e.code !== "23505" || e.constraint !== "lith_probe_pkey")) throw new Error("pg error detail " + String(e.code) + " " + String(e.constraint));
      if (dialect === "mysql" && e.code !== 1062) throw new Error("mysql error detail " + String(e.code));
    }
    // exec() reports structured errors too
    try {
      await db.unsafe.execute("SELECT * FROM lith_missing_table");
      throw new Error("missing error");
    } catch (e) {
      if (!(e instanceof SqlError) || e.code === null) throw e;
    }
    // 64-bit integers both ways, exactly
    for (const v of [9223372036854775807n, -9223372036854775808n, 9007199254740993n, 9007199254740991]) {
      await db.unsafe.execute("UPDATE lith_probe SET big = :v WHERE id = 7", { v });
      const rows = await db.unsafe.query("SELECT big FROM lith_probe WHERE id = 7");
      if (rows[0]?.["big"] !== v) throw new Error("int64 round trip " + String(v) + " -> " + String(rows[0]?.["big"]));
    }
    // the migrations table's own TIMESTAMPTZ / TIMESTAMP(3) column decodes
    const applied = await db.unsafe.query("SELECT version, applied_at FROM _lith_migrations ORDER BY version");
    const at = applied[0]?.["applied_at"];
    if (applied.length !== 2 || typeof at !== "string" || Number.isNaN(new Date(at.replace(" ", "T") + (at.endsWith("Z") ? "" : "Z")).getTime())) {
      throw new Error("applied_at " + String(at));
    }
    // a Date parameter binds against a timestamp column
    const since = await db.unsafe.query("SELECT count(*) AS n FROM _lith_migrations WHERE applied_at > :t", { t: new Date(0) });
    if (Number(since[0]?.["n"]) !== 2) throw new Error("date parameter " + String(since[0]?.["n"]));
    try {
      await db.transaction(async (tx) => {
        await tx.unsafe.execute("DELETE FROM lith_probe");
        throw new Error("rollback");
      });
    } catch (e) {
      if (!(e instanceof Error) || e.message !== "rollback") throw e;
    }
    if (await db.single(read({ id: 7 })) !== "schema ✓") throw new Error("rollback failed");
  } finally {
    await db.close();
  }
  // A session lock left behind (a migration that failed between lock and unlock) must not survive the pool.
  const leaky = await pool.open(false);
  if (dialect === "pg") await leaky.unsafe.execute("SET application_name = 'lith_leak'");
  await leaky.unsafe.execute(dialect === "pg" ? "SELECT pg_advisory_lock(1818850408)" : "SELECT GET_LOCK('_lith_migrations', 0)");
  await leaky.close();
  const again = await pool.open();
  if (dialect === "pg" && (await again.unsafe.query("SHOW application_name"))[0]?.["application_name"] === "lith_leak") throw new Error("setting survived pool");
  if (await again.single(read({ id: 7 })) !== "schema ✓") throw new Error("reopen failed");
  const held = await again.unsafe.query(dialect === "pg"
    ? "SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory'"
    : "SELECT count(*) AS n FROM (SELECT IS_USED_LOCK('_lith_migrations') AS l) AS x WHERE l IS NOT NULL");
  if (Number(held[0]?.["n"]) !== 0) throw new Error("advisory lock survived the pool: " + String(held[0]?.["n"]));
  if (dialect === "pg") {
    // Lose the connection before ROLLBACK. Reset must report the failure and free the pool slot.
    try { await again.unsafe.execute("SELECT pg_terminate_backend(pg_backend_pid())"); }
    catch (e) { if (!(e instanceof SqlError)) throw e; }
    let failed = false;
    try { await again.close(); } catch (e) { if (!(e instanceof SqlError)) throw e; failed = true; }
    if (!failed) throw new Error("reset of a disconnected session succeeded");
    const fresh = await pool.open(false);
    await one(fresh, "after failed reset");
    await fresh.close();
  } else await again.close();
  await pool.close();
  console.log(dialect, "ok");
}

// A step that may hang (a deadlock is the failure): it fails after `ms` instead of waiting forever.
async function within<T>(what: string, ms: number, run: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(what + " did not finish within " + String(ms) + " ms")), ms);
  });
  try {
    return await Promise.race([run, late]);
  } catch (e) {
    throw new Error(what + ": " + messageOf(e));
  } finally {
    clearTimeout(timer);
  }
}

const thousands = ["a", "b", "c", "e", "f"].map((t) => "(SELECT 0 AS d UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3" +
  " UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7 UNION ALL SELECT 8 UNION ALL SELECT 9) AS " + t).join(", ");

const lots = query<Record<string, never>, number>("lots", {
  pg: "SELECT g AS v FROM generate_series(1, 100000) AS g",
  mysql: "SELECT a.d * 10000 + b.d * 1000 + c.d * 100 + e.d * 10 + f.d + 1 AS v FROM " + thousands,
}, [], (row) => row.int(0));
// Row 1 (over one segment, so the server sends it at once) cannot be decoded; row 2 takes 30 s of server time.
// PostgreSQL: INTERVAL has no cell form. MySQL: with character_set_results NULL a latin1 0xFF arrives as is (not UTF-8).
const undecodable = query<Record<string, never>, string>("undecodable", {
  pg: "SELECT CASE WHEN n = 1 THEN repeat('x', " + String(BIG) + ") ELSE pg_sleep(30)::text END AS v," +
    " interval '1 day' AS bad FROM (VALUES (1), (2)) AS t(n)",
  mysql: "SELECT CASE WHEN n = 1 THEN REPEAT('x', " + String(BIG) + ") ELSE CAST(SLEEP(30) AS CHAR) END AS v," +
    " CONVERT(X'FF' USING latin1) AS bad FROM (SELECT 1 AS n UNION ALL SELECT 2) AS t",
}, [], (row) => row.text(0));

const returning = query<Record<string, never>, string>("returning",
  { pg: "UPDATE lith_returning SET v = v + 1 RETURNING repeat('x', 10000)", mysql: "SELECT ''" }, [], (row) => row.text(0));

async function one(db: Database, what: string): Promise<void> {
  const rows = await db.unsafe.query("SELECT 1 AS one");
  if (Number(rows[0]?.["one"]) !== 1) throw new Error(what + ": SELECT 1 returned " + JSON.stringify(rows));
}

type Case = (dialect: "pg" | "mysql", url: string) => Promise<void>;

// Abandoned cursors, cursors released while a read is in flight, rows that cannot be decoded, numeric bounds.
// Each case has its own pool, so a case that hangs or fails leaves the others meaningful.
const hardening: [string, Case][] = [
  ["abandoned stream", async (dialect, url) => {
    // a stream left without break or return() fills the producer channel; close() must still end it
    const pool = new Pool(url, { schema: defineSchema({ dialect, migrations: [] }), maxConnections: 1 });
    const db = await pool.open(false);
    const it = db.stream(lots({}))[Symbol.asyncIterator]();
    const first = await it.next();
    if (first.done === true || first.value < 1 || first.value > 100000) throw new Error("first row " + JSON.stringify(first));
    await within("db.close() after an abandoned stream", BOUND_MS, db.close());
    const again = await pool.open(false);
    await within("the pooled connection after an abandoned stream", BOUND_MS, one(again, "D01"));
    await again.close();
    await pool.close();
  }],
  ["Statement close", async (dialect, url) => {
    // closing a statement releases its own cursors: the session runs the next statement at once
    const native = backend(url, 1);
    const session = native.session();
    await session.connect();
    const stmt = session.statement(dialect === "pg" ? "SELECT g AS v FROM generate_series(1, 100000) AS g" : "SELECT 1 AS v FROM " + thousands);
    await stmt.describe();
    const g = stmt.query(parameters([]));
    const head = decodeSegment(await stmt.read(g, 1), g, 1);
    if (head.rowCount !== 1) throw new Error("first read " + String(head.rowCount));
    stmt.close();
    await within("exec after Statement close", BOUND_MS, session.exec("SELECT 1"));
    let stale = "";
    try { await stmt.read(g, 1); } catch (e) { stale = messageOf(e); }
    if (!stale.includes("stale cursor")) throw new Error("a cursor of a closed statement read: " + stale);
    await within("session close after Statement close", BOUND_MS, session.close());
    await native.close();
  }],
  ["release with a read in flight", async (dialect, url) => {
    // a cursor released while its read waits on the server frees the session at once
    const native = backend(url, 1);
    const session = native.session();
    await session.connect();
    const stmt = session.statement(dialect === "pg" ? "SELECT pg_sleep(30)::text AS v" : "SELECT CAST(SLEEP(30) AS CHAR) AS v");
    await stmt.describe();
    const g = stmt.query(parameters([]));
    const pending = stmt.read(g, 1).then(() => "rows", (e: unknown) => messageOf(e));
    await new Promise<void>((resolve) => { setTimeout(() => resolve(), 300); });
    stmt.release(g);
    await within("session close after releasing a cursor with a read in flight", BOUND_MS, session.close());
    const read = await within("the in-flight read of a released cursor", BOUND_MS, pending);
    if (read === "rows") throw new Error("a released cursor returned rows");
    await native.close();
  }],
  ["decode error mid-stream", async (dialect, url) => {
    // a row that cannot be decoded fails the stream and leaves a clean connection, in the session and in the pool
    const pool = new Pool(url, { schema: defineSchema({ dialect, migrations: [] }), maxConnections: 1 });
    const db = await pool.open(false);
    if (dialect === "mysql") await db.unsafe.execute("SET character_set_results = NULL");
    let failed = "";
    try {
      await within("undecodable stream", BOUND_MS, (async () => {
        for await (const v of db.stream(undecodable({}))) throw new Error("decoded an undecodable row " + String(v.length));
      })());
    } catch (e) {
      failed = messageOf(e);
    }
    if (!failed.includes(dialect === "pg" ? "INTERVAL" : "malformed MySQL")) throw new Error("stream error " + failed);
    await within("the session after a decode error", BOUND_MS, one(db, "session"));
    if (dialect === "mysql") await db.unsafe.execute("SET character_set_results = utf8mb4");
    await within("close after a decode error", BOUND_MS, db.close());
    const again = await pool.open(false);
    await within("the pooled connection after a decode error", BOUND_MS, one(again, "pool"));
    await again.close();
    await pool.close();
  }],
  ["numeric bounds", async (dialect, url) => {
    const pool = new Pool(url, { schema: defineSchema({ dialect, migrations: [] }), maxConnections: 1 });
    const db = await pool.open(false);
    try {
      if (dialect === "pg") {
        // a TIME parameter binds from the text a TIME cell decodes to
        const same = await db.unsafe.query("SELECT :t = TIME '01:02:03.5' AS same, :t AS back", { t: "01:02:03.5" });
        if (same[0]?.["same"] !== 1 || same[0]?.["back"] !== "01:02:03.500") throw new Error("TIME parameter " + JSON.stringify(same));
        // an integral number beyond 2^63 is rejected, not saturated to INT8's maximum
        let bound = "";
        try {
          const big = await db.unsafe.query("SELECT CAST(:v AS INT8) AS v", { v: 9.25e18 });
          bound = "bound as " + String(big[0]?.["v"]);
        } catch (e) {
          bound = messageOf(e);
        }
        if (!bound.includes("out of range")) throw new Error("INT8 9.25e18 " + bound);
      } else {
        // LAST_INSERT_ID() is unsigned: an id at or beyond 2^63 comes back exactly
        await db.unsafe.execute("CREATE TEMPORARY TABLE lith_uid (id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, n INT) AUTO_INCREMENT = 9223372036854775808");
        const r = await db.unsafe.execute("INSERT INTO lith_uid (n) VALUES (1)");
        if (r.lastInsertId !== 9223372036854775808n) throw new Error("unsigned LAST_INSERT_ID " + String(r.lastInsertId));
        // the largest id the engine generates (it cannot generate 2^64 - 1 itself)
        await db.unsafe.execute("INSERT INTO lith_uid (id, n) VALUES (18446744073709551613, 2)");
        const top = await db.unsafe.execute("INSERT INTO lith_uid (n) VALUES (3)");
        if (top.lastInsertId !== 18446744073709551614n) throw new Error("LAST_INSERT_ID 2^64-2 " + String(top.lastInsertId));
      }
    } finally {
      await db.close();
    }
    await pool.close();
  }],
  ["a signal cancels the statement in flight", async (dialect, url) => {
    const pool = new Pool(url, { schema: defineSchema({ dialect, migrations: [] }), maxConnections: 1 });
    const db = await pool.open(false);
    const sleep = dialect === "pg" ? "SELECT pg_sleep(30)::text AS v" : "SELECT CAST(SLEEP(30) AS CHAR) AS v";
    for (const call of ["query", "execute"] as const) {
      const stop = new AbortController();
      setTimeout(() => stop.abort(), 300);
      let failed = "";
      try {
        const run: Promise<unknown> = call === "query"
          ? db.unsafe.query(sleep, [], { signal: stop.signal })
          : db.unsafe.execute(sleep, [], { signal: stop.signal });
        await within("an aborted " + call, BOUND_MS, run);
      } catch (e) {
        failed = messageOf(e);
      }
      // `within` rewraps the error, so its kind is read from the text
      if (failed !== "an aborted " + call + ": cancelled") throw new Error(call + ": " + failed);
      await within("the session after an aborted " + call, BOUND_MS, one(db, call));
    }
    await db.close();
    await pool.close();
  }],
  ["a date or time binds back as read", async (dialect, url) => {
    if (dialect !== "pg") return;
    const pool = new Pool(url, { schema: defineSchema({ dialect, migrations: [] }), maxConnections: 1 });
    const db = await pool.open(false);
    for (const type of ["DATE", "TIMESTAMP", "TIMESTAMPTZ"]) {
      const sql = "SELECT CAST('2000-01-02 03:04:05+00' AS " + type + ") AS v";
      const read = String((await db.unsafe.query(sql))[0]?.["v"]);
      // not `CAST(:v AS …)`: the parameter itself must be typed by the column it is compared with
      const same = await db.unsafe.query("SELECT v = :v AS same FROM (" + sql + ") AS t", { v: read });
      if (same[0]?.["same"] !== 1) throw new Error(type + " " + read);
    }
    await db.unsafe.execute("DROP TABLE IF EXISTS lith_days");
    await db.unsafe.execute("DROP DOMAIN IF EXISTS lith_day");
    await db.unsafe.execute("CREATE DOMAIN lith_day AS DATE");
    await db.unsafe.execute("CREATE TABLE lith_days (d lith_day)");
    await db.unsafe.execute("INSERT INTO lith_days VALUES (:v)", { v: "2000-01-02" });
    await db.close();
    await pool.close();
  }],
  ["a long RETURNING left after its first row still commits", async (dialect, url) => {
    if (dialect !== "pg") return;
    const pool = new Pool(url, { schema: defineSchema({ dialect, migrations: [] }), maxConnections: 1 });
    const db = await pool.open(false);
    await db.unsafe.execute("DROP TABLE IF EXISTS lith_returning");
    await db.unsafe.execute("CREATE TABLE lith_returning (v INT NOT NULL)");
    await db.unsafe.execute("INSERT INTO lith_returning SELECT 0 FROM generate_series(1, 100000)");
    await db.first(returning({}));
    const total = Number((await db.unsafe.query("SELECT sum(v) AS n FROM lith_returning"))[0]?.["n"]);
    await db.unsafe.execute("DROP TABLE lith_returning");
    await db.close();
    await pool.close();
    if (total !== 100000) throw new Error("committed " + String(total) + " of 100000");
  }],
  ["pool.close() with a database still open", async (dialect, url) => {
    const pool = new Pool(url, { schema: defineSchema({ dialect, migrations: [] }), maxConnections: 1 });
    const db = await pool.open(false);
    await within("pool.close()", BOUND_MS, pool.close());
    await db.close();
  }],
];

await check("pg", env["LITH_TEST_PG"] ?? "");
await check("mysql", env["LITH_TEST_MYSQL"] ?? "");
await cursors("pg", env["LITH_TEST_PG"] ?? "");
await cursors("mysql", env["LITH_TEST_MYSQL"] ?? "");
let failures = 0;
for (const dialect of ["pg", "mysql"] as const) {
  const url = env[dialect === "pg" ? "LITH_TEST_PG" : "LITH_TEST_MYSQL"] ?? "";
  for (const [name, run] of hardening) {
    try {
      await run(dialect, url);
      console.log(dialect, name, "ok");
    } catch (e) {
      failures++;
      console.log("FAIL", dialect, name + ":", messageOf(e));
    }
  }
}
if (failures !== 0) throw new Error(String(failures) + " hardening failure(s)");
