// @typelith/db core pieces without a database: checksum, placeholder rewriting, schemas, query binding, row readers,
// SQLite error mapping.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { defineSchema, migrationChecksum, query, RowReader, SqlError } from '../src/index.ts';
import { isNoTransaction, rewriteNamed, sqliteError } from '../src/drivers/driver-api.ts';
import { digestHex } from '#crypto';
import { pgStatements } from '../src/sql/sql.ts';

const nodeSha = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('sha256 matches node:crypto across block boundaries', () => {
  for (const len of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000, 4097]) {
    const bytes = new Uint8Array(randomBytes(len));
    assert.equal(digestHex('sha256', bytes), nodeSha(bytes), `length ${len}`);
  }
});

test('migration checksum normalises newlines and hashes UTF-8', () => {
  const lf = 'create table t (x text default \'é\');\nselect 1;\n';
  assert.equal(migrationChecksum(lf), nodeSha(Buffer.from(lf, 'utf8')));
  assert.equal(migrationChecksum(lf.replaceAll('\n', '\r\n')), migrationChecksum(lf));
  assert.equal(migrationChecksum(lf.replaceAll('\n', '\r')), migrationChecksum(lf));
  assert.notEqual(migrationChecksum(lf + ' '), migrationChecksum(lf));
});

test('-- lith:no-transaction is read from the leading comment lines only', () => {
  assert.equal(isNoTransaction('-- lith:no-transaction\ncreate index i on t (x);'), true);
  assert.equal(isNoTransaction('\r\n-- note\r\n--lith:no-transaction\r\nselect 1;'), true);
  assert.equal(isNoTransaction('select 1;\n-- lith:no-transaction\n'), false);
  assert.equal(isNoTransaction('-- lith:no-transactions\nselect 1;'), false);
});

test('rewriteNamed: placeholders per dialect, quoting, comments and casts left alone', () => {
  const cases = [
    ['mysql', '1 # :hidden\n, '], ['mysql', '1--2 + '], ['mysql', '"a\\" :hidden", '],
    ['pg', "E'a\\' :hidden', "], ['pg', '/* nested /* inner */ :hidden */ '],
    ['pg', 'name$tag$, '], ['pg', '-- :hidden\r'],
  ];
  assert.deepEqual(cases.map(([d, s]) => rewriteNamed(s + ':v', d)),
    cases.map(([d, s]) => ({ sql: s + (d === 'pg' ? '$1' : '?'), names: ['v'] })));
  const text = "select ':a', \"col:a\", [x:a], `b:a` from t where a = :a and b = :b2 or c = :a -- :zz\n/* :yy */ and d::text = :b2";
  assert.deepEqual(rewriteNamed(text, 'sqlite'), {
    sql: "select ':a', \"col:a\", [x:a], `b:a` from t where a = ? and b = ? or c = ? -- :zz\n/* :yy */ and d::text = ?",
    names: ['a', 'b2', 'a', 'b2'],
  });
  assert.deepEqual(rewriteNamed('select :a, :b, :a, $$ :c $$, $t$ :d $t$ where x::int = :b', 'pg'), {
    sql: 'select $1, $2, $1, $$ :c $$, $t$ :d $t$ where x::int = $2', names: ['a', 'b'],
  });
  assert.deepEqual(rewriteNamed("select 'it\\'s :x', :y", 'mysql'), { sql: "select 'it\\'s :x', ?", names: ['y'] });
  assert.deepEqual(rewriteNamed("select 'it''s :x', :y", 'sqlite'), { sql: "select 'it''s :x', ?", names: ['y'] });
});

test('defineSchema validates versions and embedded checksums', () => {
  const s = defineSchema({ dialect: 'sqlite', migrations: [{ version: 1, name: 'a', sql: 'x' }, { version: 3, name: 'b', sql: '-- lith:no-transaction\ny' }] });
  assert.equal(s.migrations[0].checksum, migrationChecksum('x'));
  assert.deepEqual(s.migrations.map((m) => m.noTransaction), [false, true]);
  assert.throws(() => defineSchema({ dialect: 'sqlite', migrations: [{ version: 2, name: 'a', sql: 'x' }, { version: 2, name: 'b', sql: 'y' }] }), /strictly increase/);
  assert.throws(() => defineSchema({ dialect: 'sqlite', migrations: [{ version: 0, name: 'a', sql: 'x' }] }), /positive integer/);
  assert.throws(() => defineSchema({ dialect: 'sqlite', migrations: [{ version: 1.5, name: 'a', sql: 'x' }] }), /positive integer/);
  assert.throws(() => defineSchema({ dialect: 'sqlite', migrations: [{ version: 1, name: 'a', sql: 'x', checksum: '00' }] }), /does not match/);
  assert.doesNotThrow(() => defineSchema({ dialect: 'sqlite', migrations: [{ version: 1, name: 'a', sql: 'x', checksum: migrationChecksum('x') }] }));
});

test('query() binds parameters by name and keeps the definition', () => {
  const decode = (r) => r.int(0);
  const q = query('getThing', { sqlite: 'select ? where ? = ?' }, ['id', 'x', 'id'], decode);
  const bound = q({ id: 7, x: 'y', extra: 1 });
  assert.equal(bound.def.name, 'getThing');
  assert.equal(bound.def.decode, decode);
  assert.deepEqual([...bound.args], [['id', 7], ['x', 'y']]);
  const none = query('all', { sqlite: 'select 1' }, [], decode);
  assert.equal(none().args.size, 0);
  assert.throws(() => q(null), (e) => e instanceof SqlError && /expected an object/.test(e.message));
});

function reader(cells, names = cells.map((_, i) => 'c' + i)) {
  const r = new RowReader('q', names.map((name) => ({ name, declaredType: null, table: null, column: null })));
  r.seek({ rowCount: 1, columns: cells.map((c) => [c]) }, 0);
  return r;
}

test('RowReader: integers and int64 bounds', () => {
  const max = 9007199254740991n;
  const r = reader([42, 42n, max, -max, max + 1n, -max - 1n, 1.5, '1', null]);
  assert.equal(r.int(0), 42);
  assert.equal(r.int(1), 42);
  assert.equal(r.int(2), Number.MAX_SAFE_INTEGER);
  assert.equal(r.int(3), Number.MIN_SAFE_INTEGER);
  assert.throws(() => r.int(4), (e) => e instanceof SqlError && /outside the safe integer range/.test(e.message) && e.query === 'q');
  assert.throws(() => r.int(5), /outside the safe integer range/);
  assert.throws(() => r.int(6), /expected integer, got number 1.5/);
  assert.throws(() => r.int(7), /column 7 \(c7\): expected integer, got text/);
  assert.throws(() => r.int(8), /expected integer, got null/);
  assert.equal(r.intOrNull(8), null);
  assert.equal(r.int64(0), 42n);
  assert.equal(r.int64(1), 42n);
  assert.equal(r.int64(4), max + 1n);
  assert.equal(r.int64(5), -max - 1n);
  assert.equal(r.int64OrNull(8), null);
  assert.equal(r.int64Text(4), String(max + 1n));
  assert.equal(r.int64TextOrNull(8), null);
  assert.throws(() => r.int64(6), /expected integer, got number 1.5/);
  assert.throws(() => r.int64(7), /column 7 \(c7\): expected integer, got text/);
  assert.throws(() => r.cell(9), /no such column/);
});

test('RowReader: real, text, blob, bool, date and their OrNull forms', () => {
  const dates = reader(['2024-02-29 01:00:00+02', '2023-02-29', '2024-04-31T12:00:00-05:00', '2024-01-01T24:00:00Z']);
  assert.deepEqual([0, 1, 2, 3].map(i => {
    try { return dates.date(i).toISOString(); } catch (e) { if (e instanceof SqlError) return null; throw e; }
  }), ['2024-02-28T23:00:00.000Z', null, null, null]);
  const far = [new Date(Date.UTC(10000, 0, 2)), new Date(-1e14)];
  const years = reader([...far.map(d => d.toISOString()), '+010000-02-30T00:00:00Z', '-000001-02-29', '+10000-01-01']);
  assert.deepEqual([years.date(0), years.date(1)], far);
  for (const i of [2, 3, 4]) assert.throws(() => years.date(i), SqlError);
  const blob = new Uint8Array([1, 2]);
  const r = reader([1.25, 3n, 'hi', blob, 1, 0n, true, '2024-03-04 05:06:07', '2024-03-04T05:06:07.5+02:00', '2024-03-04', 1700000000000, 'nope', 2, null]);
  assert.equal(r.real(0), 1.25);
  assert.equal(r.real(1), 3);
  assert.equal(r.text(2), 'hi');
  assert.throws(() => r.text(0), /expected text/);
  assert.equal(r.blob(3), blob);
  assert.throws(() => r.blob(2), /expected blob/);
  assert.equal(r.bool(4), true);
  assert.equal(r.bool(5), false);
  assert.equal(r.bool(6), true);
  assert.throws(() => r.bool(12), /expected boolean/);
  assert.equal(r.date(7).toISOString(), '2024-03-04T05:06:07.000Z');
  assert.equal(r.date(8).toISOString(), '2024-03-04T03:06:07.500Z');
  assert.equal(r.date(9).toISOString(), '2024-03-04T00:00:00.000Z');
  assert.equal(r.date(10).getTime(), 1700000000000);
  assert.throws(() => r.date(11), /expected date/);
  for (const m of ['intOrNull', 'realOrNull', 'textOrNull', 'blobOrNull', 'boolOrNull', 'dateOrNull']) assert.equal(r[m](13), null, m);
  assert.equal(r.textOrNull(2), 'hi');
});

test('SQLite structured failures preserve SqlError kinds and constraints', () => {
  const cases = [[2067, 'unique_violation'], [1555, 'unique_violation'], [787, 'foreign_key_violation'], [1299, 'not_null_violation'],
    [275, 'check_violation'], [5, 'busy'], [517, 'busy'], [6, 'busy'], [9, 'cancelled'], [14, 'connection'], [26, 'connection'], [1, 'other'], [19, 'other']];
  // sqlite::tests::error_kind_table checks the code -> kind mapping in the engine.
  for (const [code, kind] of cases) {
    const failure = sqliteError(kind, code, '', 'localized');
    assert.equal(failure.kind, kind, String(code));
    assert.equal(failure.code, code);
    assert.equal(failure.message, 'localized');
  }
  const e = sqliteError('unique_violation', 2067, 'users.name, users.org', 'UNIQUE constraint failed: users.name, users.org');
  assert.equal(e.kind, 'unique_violation');
  assert.equal(e.code, 2067);
  assert.equal(e.constraint, 'users.name, users.org');
  assert.equal(sqliteError('check_violation', 275, 'positive', 'CHECK constraint failed: positive').constraint, 'positive');
  assert.equal(sqliteError('foreign_key_violation', 787, '', 'FOREIGN KEY constraint failed').constraint, undefined);
  assert.ok(e instanceof Error && e.name === 'SqlError');
});

test('a placeholder count the driver reports must match the bound parameters', async () => {
  const { asyncDriver, createDatabase, createSyncDatabase } = await import('../src/drivers/driver-api.ts');
  let closed = 0;
  const driver = {
    dialect: 'sqlite',
    prepare: () => ({ info: { columns: [], paramCount: 1 }, query() { throw new Error('unreachable'); }, execute: () => ({ rowsAffected: 0, lastInsertId: null }), close() { closed++; } }),
    exec() {},
    close() {},
  };
  const schema = defineSchema({ dialect: 'sqlite', migrations: [] });
  const two = query('two', { sqlite: 'update t set a = ? where b = ?' }, ['a', 'b'], null);
  const one = query('one', { sqlite: 'update t set a = ?' }, ['a'], null);
  const sync = createSyncDatabase(driver, schema);
  assert.throws(() => sync.execute(two({ a: 1, b: 2 })), (e) => e instanceof SqlError && e.query === 'two' && /1 placeholders but 2 parameters/.test(e.message));
  assert.equal(closed, 1);
  assert.deepEqual(sync.execute(one({ a: 1 })), { rowsAffected: 0, lastInsertId: null });
  const db = createDatabase(asyncDriver(driver), schema);
  await assert.rejects(db.execute(two({ a: 1, b: 2 })), /1 placeholders but 2 parameters/);
  assert.equal(closed, 2);
});

test("a synchronous database refuses to migrate a server, and does not send it SQLite SQL", async () => {
  const { createSyncDatabase } = await import("../src/drivers/driver-api.ts");
  const refuse = () => assert.fail("nothing may be sent");
  for (const dialect of ["pg", "mysql"]) {
    const db = createSyncDatabase({ dialect, exec: refuse, prepare: refuse, close() {} }, defineSchema({ dialect, migrations: [{ version: 1, name: "first", sql: "select 1" }] }));
    assert.throws(() => db.migrate(), /asyncDriver/);
    db.close();
  }
});

test('cancellation stops unsent work and still records a committed migration', async () => {
  const { asyncDriver, createDatabase } = await import('../src/drivers/driver-api.ts');
  const sent = [];
  const driver = {
    dialect: 'sqlite',
    prepare: (sql) => ({
      info: { columns: [], paramCount: null },
      query() { sent.push(sql); return { next: () => null, close() {} }; },
      execute() { sent.push(sql); return { rowsAffected: 1, lastInsertId: null }; },
      close() {},
    }),
    exec(sql) { if (sql === migration.sql) committed.abort(); },
    close() {},
  };
  const committed = new AbortController();
  const migration = { version: 1, name: 'increment', sql: '-- lith:no-transaction\nupdate counters set n=n+1' };
  const migrating = createDatabase(asyncDriver({ ...driver, dialect: 'pg' }), defineSchema({ dialect: 'pg', migrations: [migration] }));
  assert.equal((await migrating.migrate({ signal: committed.signal })).length, 1);
  assert.equal(committed.signal.aborted, true);
  assert.match(sent.at(-1), /^insert into _lith_migrations/i);
  assert.match(sent.at(-1), /VALUES \(\$1, \$2, \$3\)/);
  sent.length = 0;
  const db = createDatabase(asyncDriver(driver), defineSchema({ dialect: 'sqlite', migrations: [] }));
  const write = query('write', { sqlite: 'insert' }, [], null);
  const read = query('read', { sqlite: 'select' }, [], (r) => r.int(0));
  const calls = {
    execute: (o) => db.execute(write(), o),
    query: (o) => db.query(read(), o),
    stream: async (o) => { for await (const _ of db.stream(read(), o)); },
    'unsafe.execute': (o) => db.unsafe.execute('insert', undefined, o),
    'unsafe.query': (o) => db.unsafe.query('select', undefined, o),
  };
  for (const cache of ['cold', 'warm']) for (const [name, call] of Object.entries(calls)) {
    const c = new AbortController();
    const pending = call({ signal: c.signal });
    c.abort();
    await assert.rejects(pending, (e) => e instanceof SqlError && e.kind === 'cancelled', `${name}, ${cache}`);
    assert.deepEqual(sent, [], `${name}, ${cache}`);
    await call({}); // the statement is free again
    assert.equal(sent.length, 1, `${name}, ${cache}`);
    sent.length = 0;
  }
});

test('unsafe statements prepared across rollback close without dispatch', async () => {
  const { createDatabase } = await import('../src/drivers/driver-api.ts');
  const gate = Promise.withResolvers();
  const events = [];
  const db = createDatabase({
    dialect: 'sqlite',
    async exec(sql) { events.push(sql); },
    async prepare(sql) {
      events.push(sql);
      await gate.promise;
      return {
        info: { columns: [], paramCount: null },
        async execute() { events.push('executed'); },
        async query() { events.push('queried'); },
        async close() { events.push('closed'); },
      };
    },
    async close() {},
  }, defineSchema({ dialect: 'sqlite', migrations: [] }));
  const pending = [];
  await assert.rejects(db.transaction(async tx => {
    pending.push(tx.unsafe.execute('insert into t values (1)'), tx.unsafe.query('select 1'));
    await Promise.all([...pending, Promise.reject(new Error('rollback now'))]);
  }), /rollback now/);
  assert.deepEqual(events.slice(1, 3), ['insert into t values (1)', 'select 1']);
  assert.match(events.at(-1), /^rollback/i);
  gate.resolve();
  for (const work of pending) await assert.rejects(work, /transaction has already finished/);
  assert.deepEqual(events.slice(4), ['closed', 'closed']);
  await db.close();
});

test('failed pool connection releases the session and preserves the connect error', async () => {
  const { BasePool } = await import('../src/drivers/server-core.ts');
  let closed = 0;
  const pool = new BasePool('postgres://host/db', { schema: defineSchema({ dialect: 'pg', migrations: [] }) }, 'pg', () => ({
    session: () => ({
      async connect() { throw new Error('connect failed'); },
      async close() { closed++; throw new Error('close failed'); },
    }),
  }));
  await assert.rejects(pool.open(), /connect failed/);
  assert.equal(closed, 1);
});

// A driver that logs what reaches the connection; `fail` maps a statement to the error it raises.
async function logged(dialect, fail = {}, migrations = []) {
  const { createDatabase } = await import('../src/core/database.ts');
  const events = [];
  const run = sql => { events.push(sql); if (fail[sql] !== undefined) throw fail[sql]; };
  const db = createDatabase({
    dialect,
    async exec(sql) { run(sql); },
    async prepare(sql) {
      return {
        info: { columns: [], paramCount: null },
        async execute() { run(sql); return { rowsAffected: 1, lastInsertId: null }; },
        async query() { run(sql); return { async next() { return null; }, async close() {} }; },
        async close() {},
      };
    },
    async migrationLock() { events.push('lock'); return { async release() { events.push('unlock'); } }; },
    async close() {},
  }, defineSchema({ dialect, migrations }));
  return { db, events };
}

test('a transaction refuses self-deadlock inside its callback and serializes external queries behind it', async () => {
  const { db, events } = await logged('pg');
  const release = Promise.withResolvers(), entered = Promise.withResolvers();
  const running = db.transaction(async tx => {
    await assert.rejects(db.transaction(async () => {}), /would wait for itself/);
    await assert.rejects(db.migrate(), /would wait for itself/);
    await assert.rejects(db.unsafe.execute('inside-exec'), /would wait for itself/);
    await assert.rejects(db.unsafe.query('inside-query'), /would wait for itself/);
    await assert.rejects(tx.transaction(() => tx.transaction(async () => {})), /would wait for itself/);
    entered.resolve();
    await release.promise;
    await tx.unsafe.execute('in-tx');
  });
  await entered.promise;
  // External statements serialize cleanly behind the active transaction instead of interleaving or failing.
  const extExec = db.unsafe.execute('outside-exec');
  const extQuery = db.unsafe.query('outside-query');
  const next = db.transaction(async () => 'after');
  await new Promise(r => setImmediate(r));
  assert.equal(events.includes('outside-exec'), false);
  assert.equal(events.includes('outside-query'), false);
  release.resolve();
  await running;
  await extExec;
  await extQuery;
  assert.equal(await next, 'after');
  await db.unsafe.execute('later');
  const commitIdx = events.indexOf('COMMIT');
  assert.ok(commitIdx > events.indexOf('in-tx'));
  assert.ok(events.indexOf('outside-exec') > commitIdx);
  assert.ok(events.indexOf('outside-query') > events.indexOf('outside-exec'));
});

test('a transaction the server has given up does not resolve', async () => {
  const aborted = new SqlError('other', 'current transaction is aborted', { code: '25P02' });
  const deadlock = new SqlError('other', 'Deadlock found', { code: 1213 });
  for (const [dialect, fail, expected] of [
    ['pg', { 'SELECT 1': aborted }, /aborted/],
    ['mysql', { bad: deadlock }, /rolled the transaction back/],
  ]) {
    const { db, events } = await logged(dialect, fail);
    await assert.rejects(db.transaction(async tx => {
      try { await tx.unsafe.execute('bad'); } catch {}
      if (dialect === 'mysql') await assert.rejects(tx.unsafe.execute('autocommits'), /rolled the transaction back/);
    }), expected, dialect);
    assert.deepEqual([events.includes('autocommits'), events.includes('COMMIT'), events.at(-1)], [false, false, 'ROLLBACK'], dialect);
    await db.transaction(async () => {}).catch(e => assert.match(e.message, /aborted/));
  }
});

test('server migrations: the table under the lock, no-transaction statements one at a time, honest failure notes', async () => {
  const sql = "-- lith:no-transaction\ncreate index a on t (x);\ncreate function f() returns int as $$ select 1; $$ language sql;\n";
  const pg = await logged('pg', {}, [{ version: 1, name: 'a', sql }]);
  await pg.db.migrate();
  assert.deepEqual([pg.events[0], pg.events[1].startsWith('CREATE TABLE IF NOT EXISTS _lith_migrations')], ['lock', true]);
  const sent = pg.events.filter(e => e.includes('create '));
  assert.equal(sent.length, 2);
  assert.match(sent[1], /\$\$ select 1; \$\$ language sql$/);
  const my = await logged('mysql', { bad: new Error('no') }, [{ version: 1, name: 'a', sql: 'bad' }]);
  await assert.rejects(my.db.migrate(), /MySQL commits schema changes/);
});

test('rewriteNamed leaves a pg array slice alone', () => {
  assert.deepEqual(rewriteNamed('select a[lo:hi], a[1:n] from t where id = :id', 'pg'),
    { sql: 'select a[lo:hi], a[1:n] from t where id = $1', names: ['id'] });
  const atomic = 'create function f() returns int language sql begin atomic select 1; select 2; end; select 3';
  assert.deepEqual(pgStatements(atomic), [atomic]);
});
