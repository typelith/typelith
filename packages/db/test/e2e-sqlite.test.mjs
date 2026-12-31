// @typelith/db over the real SQLite backend, natively: test/e2e/main.ts (the core API against a database: migrations, queries, streams,
// transactions and savepoints, error kinds, mixed storage classes, int64 overflow, the sync API) is built in dev and release with the
// SQLite archive (`node tools/lith-native.mjs prefix`; a missing archive FAILS, it is never skipped) and must print main.expected.
// Then `lith db gen` runs over test/fixtures/gen-project and the generated module compiles and runs against the same archive.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { text } from "node:stream/consumers";
import test, { after, describe } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { buildProgramAsync } from "../../compiler/test/support/build-program.mjs";
import { nativeLith } from "../../../tools/lib/native-lith.mjs";
import { readLiblithManifest, rustTriple } from "../../compiler/src/driver/project/prefix.ts";

const lith = resolve(import.meta.dirname, "../../..");
const base = join(lith, "examples/tsconfig.base.json");

let archive;
/** Asked once: the call blocks this process, which has builds of other cases to read from. */
function defaultArchive() {
  if (archive) return archive;
  const prefix = execFileSync(process.execPath, [join(lith, "tools/lith-native.mjs"), "prefix"], { cwd: lith, encoding: "utf8" }).trim();
  const lib = join(prefix, "lib", "lith", rustTriple(process.platform, process.arch), "liblith.a");
  assert.ok(existsSync(lib), `${lib} is missing: run node tools/lith-native.mjs prefix first`);
  return archive = { prefix, lib };
}

function project(dir, extra = {}, entry = "main.ts") {
  writeFileSync(join(dir, "package.json"), JSON.stringify({
    name: "db-e2e", private: true, type: "module", imports: { "#db/*": "./.lith/gen/db/*.ts" },
    dependencies: { "@typelith/db": `file:${join(lith, "packages/db")}` },
    ...extra
  }));
  writeFileSync(join(dir, "tsconfig.json"), JSON.stringify({ extends: base, compilerOptions: { paths: {
    "@typelith/db": [join(lith, "packages/db/src/index.ts")],
    "@typelith/db/driver": [join(lith, "packages/db/src/drivers/driver-api.ts")],
    "@typelith/db/sqlite": [join(lith, "packages/db/src/sqlite/native.ts")]
  } }, files: [entry] }));
}

async function build(dir, mode, env) {
  const exe = join(dir, `out-${mode}`);
  await buildProgramAsync([`--${mode}`, "--project", join(dir, "tsconfig.json"), "-o", exe], { cwd: dir, env });
  return exe;
}

/** test/e2e built once per mode; every case runs it in a process and a directory of its own. */
const programs = new Map(), programRoot = mkdtempSync(join(tmpdir(), "lith-db-e2e-"));
after(() => rmSync(programRoot, { recursive: true, force: true }));
/** The program of a mode, built once: cases that ask while it builds wait for the same build. */
function built(mode) {
  if (!programs.has(mode)) {
    const { prefix } = defaultArchive();
    const dir = join(programRoot, mode);
    cpSync(join(import.meta.dirname, "e2e"), dir, { recursive: true });
    rmSync(join(dir, "main.expected"));
    project(dir);
    programs.set(mode, build(dir, mode, { ...process.env, LITH_HOME: prefix }));
  }
  return programs.get(mode);
}
async function e2e(mode, args = []) {
  const exe = await built(mode);
  const cwd = mkdtempSync(join(tmpdir(), "lith-db-run-"));
  try {
    const run = spawnSync(exe, args, { cwd, encoding: "utf8" });
    assert.equal(run.status, 0, run.stderr);
    return run.stdout;
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}

// The cases share nothing but the two programs: each runs in a directory of its own
describe("SQLite", { concurrency: availableParallelism() }, () => {

test("the SQLite archive grants only @typelith/db its short native specifier", () => {
  const { lib } = defaultArchive();
  const { appModules } = readLiblithManifest(readFileSync(lib), lib);
  const db = appModules.find(m => m.specifier === "lith:native:db_sqlite");
  assert.equal(db?.ownerPackage, "@typelith/db");
  assert.ok(db.classes.some(c => c.name === "Database"));
  assert.ok(!appModules.some(m => ["lith:native:db_postgres", "lith:native:db_mysql"].includes(m.specifier)));
  const symbols = execFileSync("llvm-nm", ["--defined-only", lib], { encoding: "utf8", maxBuffer: 128 << 20 });
  assert.match(symbols, /lith_db_sqlite/);
  assert.doesNotMatch(symbols, /lith_db_postgres|lith_db_mysql|tokio_postgres|mysql_async/);
  assert.ok(!appModules.some(m => m.specifier === "lith:native:lith-db"));
});

test("the SQLite archive denies a direct import from an application", () => {
  const { prefix } = defaultArchive();
  const dir = mkdtempSync(join(tmpdir(), "lith-db-denied-"));
  try {
    project(dir);
    writeFileSync(join(dir, "main.ts"), 'import { Database } from "lith:native:db_sqlite"; new Database(":memory:", false, false, 0).close();');
    const check = spawnSync(nativeLith(), ["check", "--project", join(dir, "tsconfig.json")],
      { cwd: dir, env: { ...process.env, LITH_HOME: prefix }, encoding: "utf8" });
    assert.equal(check.status, 1, check.stdout + check.stderr);
    assert.match(check.stdout + check.stderr, /TSS1038.*lith:native:db_sqlite.*@typelith\/db/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const mode of ["dev", "release"]) {
  test(`core API over SQLite prints main.expected (${mode})`, async () => {
    assert.equal(await e2e(mode), readFileSync(join(import.meta.dirname, "e2e/main.expected"), "utf8"));
  });
}

// 64-bit integers cross SqlRowBatchSegment and bindBatch exactly in both directions (e2e/int64.ts).
const INT64_EXPECTED = [
  "0 number 9007199254740991 integer 9007199254740991",
  "1 number -9007199254740991 integer -9007199254740991",
  "2 bigint 9007199254740992 integer 9007199254740992",
  "3 bigint -9007199254740992 integer -9007199254740992",
  "4 bigint 9223372036854775807 integer 9223372036854775807",
  "5 bigint -9223372036854775807 integer -9223372036854775807",
  "6 bigint -9223372036854775808 integer -9223372036854775808",
  "7 number 0 integer 0",
  "8 number 42 integer 42",
  "9 number 9007199254740992 real -",
  "eq 9223372036854775807 1",
  "eq -9223372036854775808 1",
  "eq 9007199254740993 0",
  "minus number 9007199254740991",
  "overflow other",
  "",
].join("\n");

for (const mode of ["dev", "release"]) {
  test(`INT64 values and bigint parameters round-trip exactly (${mode})`, async () => {
    assert.equal(await e2e(mode, ["int64"]), INT64_EXPECTED);
  });
}

const ROWIDS = ["9007199254740991", "9007199254740992", "9007199254740993", "-9007199254740991", "-9007199254740993", "9223372036854775807", "-9223372036854775808"];
const ROWID_EXPECTED = [
  ...["async", "sync"].flatMap(api => ROWIDS.map(id => `${api} 1 ${Number.isSafeInteger(Number(id)) ? "number" : "bigint"} ${id} 1 ${id}`)),
  ...ROWIDS.toSorted((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1)).map(id => `${id} 2`),
  "",
].join("\n");

for (const mode of ["dev", "release"]) {
  test(`a write with a row id beyond 2^53 reports success, and so do the writes after it (${mode})`, async () => {
    assert.equal(await e2e(mode, ["rowid"]), ROWID_EXPECTED);
  });
}

// An upgrade is whole or did not happen (e2e/migrate.ts). `state` is the file as the version before sees it.
const ROLLED = "(rolled back with all that were pending; the database is as it was)", UNTOUCHED = "The database was not changed", ONE = "and the pending migrations are applied in one";
const KEPT = [
  ["the last fails", "failed 5 unique_violation", `migration 5_last failed ${ROLLED}: UNIQUE constraint failed: person.id`],
  ["one in the middle fails", "failed 4 other", `migration 4_bad failed ${ROLLED}: near "tabel": syntax error`],
  ["a conflict that rolls back", "failed 5 unique_violation", `migration 5_last failed ${ROLLED}: UNIQUE constraint failed: person.id`],
  ["a raise that rolls back", "failed 5 other", `migration 5_last failed ${ROLLED}: no`],
  ["vacuum", "unsupported 5 other", `migration 5_last cannot be applied, line 1: \`VACUUM\`: it fails inside a transaction, ${ONE}; run it after opening the database. ${UNTOUCHED}`],
  ["commit", "unsupported 5 other", `migration 5_last cannot be applied, line 2: \`COMMIT\`: it would begin or end a transaction, ${ONE}. ${UNTOUCHED}`],
  ["BOM commit", "unsupported 5 other", `migration 5_last cannot be applied, line 2: \`COMMIT\`: it would begin or end a transaction, ${ONE}. ${UNTOUCHED}`],
  ["commit before a text without an end", "unsupported 5 other", `migration 5_last cannot be applied, line 2: \`COMMIT\`: it would begin or end a transaction, ${ONE}. ${UNTOUCHED}`],
  ["foreign keys off", "unsupported 5 other", `migration 5_last cannot be applied, line 1: \`PRAGMA foreign_keys\`: SQLite ignores it inside a transaction, ${ONE}; see the @typelith/db README for how to rebuild a table that others reference. ${UNTOUCHED}`],
  ["quoted foreign keys", "unsupported 5 other", `migration 5_last cannot be applied, line 1: \`PRAGMA foreign_keys\`: SQLite ignores it inside a transaction, ${ONE}; see the @typelith/db README for how to rebuild a table that others reference. ${UNTOUCHED}`],
  ["a marker", "unsupported 5 other", `migration 5_last cannot be applied, line 1: \`-- lith:no-transaction\`: SQLite's pending migrations are applied in one transaction, none can opt out. ${UNTOUCHED}`],
  ["references to nothing", "foreign_key_violation", "after the pending migrations rows refer to others that are not there, in post (rolled back; the database is as it was)"],
];
const MIGRATE_EXPECTED = ["sync", "async"].flatMap(api => [
  ...KEPT.map(([label, kind, message]) => `${api} ${label}: ${kind}${api === "sync" ? ` | ${message}` : ""}`),
  `${api} rebuilt: 3, posts [10,11]`, `${api} all work: 3,4,5, again: []`, `${api} a new file: 1,2,3,4`,
]).join("\n") + "\n";

for (const mode of ["dev", "release"]) {
  test(`pending migrations are applied whole or not at all (${mode})`, async () => {
    assert.equal(await e2e(mode, ["migrate"]), MIGRATE_EXPECTED);
  });
}

test("lith db gen output compiles and runs against SQLite (dev and release)", async () => {
  const { prefix } = defaultArchive();
  const dir = mkdtempSync(join(tmpdir(), "lith-db-gen-e2e-"));
  try {
    const fixture = join(import.meta.dirname, "fixtures/gen-project");
    cpSync(join(fixture, "db"), join(dir, "db"), { recursive: true });
    cpSync(join(fixture, "src"), join(dir, "src"), { recursive: true });
    const db = JSON.parse(readFileSync(join(fixture, "package.json"), "utf8")).lith.db;
    project(dir, { lith: { db } }, "src/main.ts");
    const gen = spawnSync(nativeLith(), ["db", "gen"], { cwd: dir, encoding: "utf8" });
    assert.equal(gen.status, 0, gen.stdout + gen.stderr);
    assert.ok(existsSync(join(dir, ".lith/gen/db/app.ts")));
    const check = spawnSync(nativeLith(), ["db", "check"], { cwd: dir, encoding: "utf8" });
    assert.equal(check.status, 0, check.stdout + check.stderr);
    const outputs = await Promise.all(["dev", "release"].map(async mode => {
      const exe = await build(dir, mode, { ...process.env, LITH_HOME: prefix });
      const run = spawnSync(exe, [], { cwd: dir, encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      return run.stdout;
    }));
    assert.equal(outputs[0], outputs[1], "dev and release print the same");
    // the generated module's decoders, brands, JSON column, Date parameter and aggregate rows against a real database
    assert.match(outputs[0], /^ids 1 2$/m);
    assert.match(outputs[0], /^user 1 ada ada@example\.com 0 1n true 2026-01-02T03:04:05\.000Z null dark 14$/m);
    assert.match(outputs[0], /^missing null$/m);
    assert.match(outputs[0], /^done\n$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("lith db: usage, a command it does not know, stale checks and a new migration", () => {
  const { prefix } = defaultArchive();
  const env = { ...process.env, LITH_HOME: prefix };
  const fixture = join(import.meta.dirname, "fixtures/gen-project");
  const db = JSON.parse(readFileSync(join(fixture, "package.json"), "utf8")).lith.db;
  const dir = mkdtempSync(join(tmpdir(), "lith-db-cli-"));
  try {
    cpSync(join(fixture, "db"), join(dir, "db"), { recursive: true });
    cpSync(join(fixture, "src"), join(dir, "src"), { recursive: true });
    project(dir, { lith: { db } }, "src/main.ts");
    const cli = (args, status) => {
      const r = spawnSync(nativeLith(), ["db", ...args], { cwd: dir, env, encoding: "utf8" });
      assert.equal(r.status, status, `lith db ${args.join(" ")}\n${r.stdout}${r.stderr}`);
      return r;
    };
    assert.match(cli(["help"], 0).stdout, /^usage: lith db <command> \[options\]\n/);
    assert.match(cli([], 2).stderr, /^usage: lith db <command> \[options\]\n/);
    assert.match(cli(["bogus"], 2).stderr, /^lith db: unknown command "bogus"\n\nusage: lith db/);
    cli(["check"], 1);
    assert.match(cli(["gen"], 0).stdout, /^generated \.lith\/gen\/db\/app\.ts$/m);
    assert.match(cli(["gen"], 0).stdout, /^up to date \.lith\/gen\/db\/app\.ts$/m);
    cli(["check"], 0);
    assert.match(cli(["gen", "--db", "nope"], 1).stderr, /no database named "nope"/);
    assert.equal(cli(["migration", "new", "add_x"], 0).stdout, "created db/migrations/0004_add_x.sql\n");
    assert.equal(readFileSync(join(dir, "db/migrations/0004_add_x.sql"), "utf8"), "-- add_x\n");
    cli(["check"], 1);
    cli(["gen", "--db=app"], 0);
    cli(["check"], 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

}); // describe

// After the others, one at a time: a program here holds the lock for at most 30 s until this process releases it, and this
// process must not be busy with the calls of another case by then.
for (const mode of ["dev", "release"]) {
  for (const api of ["sync", "async"]) for (const wal of ["0", "1"]) {
    test(`an upgrade that is killed, and one that another process is at (${mode}, ${api}, ${wal === "1" ? "WAL" : "rollback journal"})`, async () => {
      await e2e(mode, ["migrate", "old", "made.db", wal]); // builds the program
      const cwd = mkdtempSync(join(tmpdir(), "lith-db-upgrade-")), exe = await built(mode), path = join(cwd, "a.db");
      const run = (...args) => { const r = spawnSync(exe, ["migrate", ...args], { cwd, encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
      const children = new Set();
      const start = async role => {
        const marker = join(cwd, role);
        rmSync(marker, { force: true });
        // Nothing here waits by the clock: on a slow disk under load one of these upgrades takes minutes, and the gate ends a hung file.
        const child = spawn(exe, ["migrate", "slow", path, wal, "3600000", api, role], { cwd, stdio: ["ignore", "pipe", "inherit"] });
        const out = text(child.stdout), ended = once(child, "exit");
        children.add(child);
        while (!existsSync(marker)) {
          assert.equal(child.exitCode, null, role);
          assert.equal(child.signalCode, null, role);
          await sleep(5);
        }
        return { child, out, ended };
      };
      const sizes = () => [path, `${path}-wal`, `${path}-journal`].map(f => statSync(f, { throwIfNoEntry: false })?.size ?? 0);
      try {
        run("old", path, wal);
        const was = run("state", path);
        assert.match(was, /"ada"[^]*"integrity_check":"ok"/);
        for (let i = 0; i < 3; i++) {
          const { child, out, ended } = await start("hold");
          child.kill("SIGKILL");
          assert.equal((await ended)[1], "SIGKILL");
          // It was in the middle: much is on the disk, and it had not said that it was done.
          assert.equal(await out, "");
          const [main, log, journal] = sizes();
          assert.equal(run("state", path), was);
          assert.ok(main + log >= 20 << 20, `whole, but the upgrade was still in memory: file ${main}, WAL ${log}, journal ${journal}`);
        }
        const first = await start("lock");
        assert.match(run("slow", path, wal, "50", api), /^busy: the pending migrations were not applied: another connection uses the database and did not let go of it within `busyTimeoutMs`/);
        // This one waits, and then finds it done.
        const waiter = await start("wait");
        writeFileSync(join(cwd, "release"), "");
        assert.deepEqual(await waiter.ended, [0, null]);
        assert.equal(await waiter.out, "applied []\n");
        assert.deepEqual(await first.ended, [0, null]);
        assert.equal(await first.out, "applied [3,4,5,6]\n");
      } finally {
        for (const child of children) if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await once(child, "exit");
        }
        rmSync(cwd, { recursive: true, force: true });
      }
    });
  }
}
