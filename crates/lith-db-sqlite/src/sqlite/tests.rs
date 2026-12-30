//! `cargo test -p lith-db --features sqlite -j 4 -- --test-threads=4`
use super::batch::{self, Value as V, BLOB, INT64, INTEGER, MIXED, NULL, REAL, TEXT};
use super::engine::{Db, OpenOptions};
use super::error::{self, DbError};
use rusqlite::types::Value;

fn memory() -> Db {
    Db::open(":memory:", OpenOptions::default()).unwrap()
}

/// Runs a query and concatenates the rows of all batches
fn all(db: &mut Db, sql: &str, max: usize) -> Vec<Vec<V>> {
    let stmt = db.prepare(sql).unwrap();
    let mut out = Vec::new();
    loop {
        let b = stmt.next_batch(max).unwrap();
        out.extend(b.decode());
        if b.done {
            return out;
        }
    }
}

#[test]
fn round_trips_every_storage_class() {
    let mut db = memory();
    db.exec("create table t (i integer, r real, s text, b blob, n integer)").unwrap();
    let insert = db.prepare("insert into t values (?, ?, ?, ?, ?)").unwrap();
    assert_eq!(insert.parameter_count(), 5);
    insert.bind(1, Value::Integer(-42)).unwrap();
    insert.bind(2, Value::Real(1.5)).unwrap();
    insert.bind(3, Value::Text("héllo, 世界 \u{1F600}".into())).unwrap();
    insert.bind(4, Value::Blob(vec![0, 1, 2, 255])).unwrap();
    insert.bind(5, Value::Null).unwrap();
    assert_eq!(insert.execute().unwrap(), 1);
    assert_eq!(insert.last_insert_rowid(), 1);

    let stmt = db.prepare("select i, r, s, b, n from t").unwrap();
    let b = stmt.next_batch(16).unwrap();
    assert_eq!((b.rows, b.columns, b.done), (1, 5, true));
    assert_eq!(b.kinds, vec![INTEGER, REAL, TEXT, BLOB, NULL]);
    assert_eq!(b.data.iter().flat_map(|c| c.nulls.iter().copied()).collect::<Vec<_>>(), vec![0, 0, 0, 0, 1]);
    assert_eq!(b.data.iter().flat_map(|c| c.numbers.iter().copied()).collect::<Vec<_>>(), vec![-42.0, 1.5]);
    assert!(b.data.iter().all(|c| c.tags.is_empty()));
    assert_eq!(
        b.decode(),
        vec![vec![V::Integer(-42), V::Real(1.5), V::Text("héllo, 世界 \u{1F600}".into()), V::Blob(vec![0, 1, 2, 255]), V::Null]]
    );
}

#[test]
fn nulls_inside_typed_columns() {
    let mut db = memory();
    db.exec("create table t (x integer); insert into t values (1), (null), (3), (null), (5), (6), (7), (8), (null)").unwrap();
    let b = db.prepare("select x from t order by rowid").unwrap().next_batch(100).unwrap();
    assert_eq!(b.rows, 9);
    assert_eq!(b.kinds, vec![INTEGER]);
    // Rows 1, 3 and 8 are NULL
    assert_eq!(b.data[0].nulls, vec![0b1_0000_1010]);
    assert_eq!(b.data[0].numbers, vec![1., 0., 3., 0., 5., 6., 7., 8., 0.]);
    assert!(b.is_null(0, 8) && !b.is_null(0, 7));
}

#[test]
fn mixed_column_falls_back_to_cells() {
    let mut db = memory();
    // Untyped column: SQLite keeps each value's storage type
    db.exec("create table t (v); insert into t values (1), ('two'), (3.5), (x'0a0b'), (null), (9007199254740993)").unwrap();
    let b = db.prepare("select v from t order by rowid").unwrap().next_batch(10).unwrap();
    assert_eq!(b.kinds, vec![MIXED]);
    assert_eq!(b.data[0].tags, vec![INTEGER, TEXT, REAL, BLOB, NULL, INT64]);
    assert_eq!(b.data[0].texts.next(&mut 0), b"two");
    assert_eq!(b.data[0].blobs.next(&mut 0), &[0x0a, 0x0b]);
    assert_eq!(b.data[0].wide, vec![9_007_199_254_740_993]);
    assert_eq!(b.data[0].numbers, vec![1.0, 0.0, 3.5, 0.0, 0.0, 0.0]);
    assert_eq!(b.data[0].nulls, vec![0b0001_0000]);
    assert_eq!(
        b.decode().into_iter().map(|mut r| r.remove(0)).collect::<Vec<_>>(),
        vec![V::Integer(1), V::Text("two".into()), V::Real(3.5), V::Blob(vec![10, 11]), V::Null, V::Integer(9_007_199_254_740_993)]
    );
    // A mixed column does not affect the whole-column representation of other columns in the batch
    let b = db.prepare("select v, rowid, 'k' from t order by rowid").unwrap().next_batch(10).unwrap();
    assert_eq!(b.kinds, vec![MIXED, INTEGER, TEXT]);
    assert_eq!(b.data.iter().map(|c| c.texts.ends.len()).sum::<usize>(), 1 + 6);
    assert_eq!(b.decode()[5], vec![V::Integer(9_007_199_254_740_993), V::Integer(6), V::Text("k".into())]);
}

#[test]
fn integer_boundaries() {
    let mut db = memory();
    db.exec("create table t (x integer)").unwrap();
    let ins = db.prepare("insert into t values (?)").unwrap();
    let safe = [0, 1, -1, batch::MAX_SAFE, -batch::MAX_SAFE];
    for v in safe {
        ins.bind(1, Value::Integer(v)).unwrap();
        ins.execute().unwrap();
    }
    let b = db.prepare("select x from t order by rowid").unwrap().next_batch(100).unwrap();
    assert_eq!(b.kinds, vec![INTEGER], "±(2^53−1) stays a f64 column");
    assert_eq!(b.decode().concat(), safe.iter().map(|v| V::Integer(*v)).collect::<Vec<_>>());

    let wide = [batch::MAX_SAFE + 1, -batch::MAX_SAFE - 1, i64::MAX, i64::MIN];
    for v in wide {
        ins.bind(1, Value::Integer(v)).unwrap();
        ins.execute().unwrap();
    }
    let b = db.prepare("select x from t order by rowid").unwrap().next_batch(100).unwrap();
    assert_eq!(b.kinds, vec![INT64], "one unsafe value turns the column into i64");
    assert!(b.data[0].numbers.is_empty(), "INT64 columns live in int64s only");
    assert_eq!(b.data[0].wide, safe.iter().chain(wide.iter()).copied().collect::<Vec<_>>());
    assert_eq!(ins.last_insert_rowid(), 9);
}

#[test]
fn batch_boundaries() {
    let mut db = memory();
    db.exec("create table t (x integer)").unwrap();
    for n in 1..=8 {
        db.exec(&format!("insert into t values ({n})")).unwrap();
    }
    // 0 rows
    let empty = db.prepare("select x from t where x > 100").unwrap();
    let b = empty.next_batch(4).unwrap();
    assert_eq!((b.rows, b.columns, b.done), (0, 1, true));
    assert_eq!(b.kinds, vec![NULL]);
    assert!(b.data[0].nulls.is_empty() && b.data[0].numbers.is_empty());

    // Exactly N rows: the first batch is full and not done; the second has 0 rows and is done
    let stmt = db.prepare("select x from t where x <= 4 order by x").unwrap();
    let b = stmt.next_batch(4).unwrap();
    assert_eq!((b.rows, b.done), (4, false));
    let b = stmt.next_batch(4).unwrap();
    assert_eq!((b.rows, b.done), (0, true));
    // After done it stays at 0 rows until reset
    assert_eq!(stmt.next_batch(4).unwrap().rows, 0);
    stmt.reset();
    assert_eq!(stmt.next_batch(4).unwrap().rows, 4);

    // N + 1 rows: continued across batches, no duplicates or losses
    let stmt = db.prepare("select x from t where x <= 5 order by x").unwrap();
    let first = stmt.next_batch(4).unwrap();
    assert_eq!((first.rows, first.done), (4, false));
    let second = stmt.next_batch(4).unwrap();
    assert_eq!((second.rows, second.done), (1, true));
    assert_eq!(second.decode(), vec![vec![V::Integer(5)]]);

    // 8 rows read with 1 row per batch
    assert_eq!(all(&mut db, "select x from t order by x", 1).concat(), (1..=8).map(V::Integer).collect::<Vec<_>>());
    // Batch size 0 is an error
    assert_eq!(stmt.next_batch(0).unwrap_err().kind, error::OTHER);
    // Bitmap across words: 2 words per column with 33 rows
    for _ in 0..24 {
        db.exec("insert into t values (1)").unwrap();
    }
    db.exec("insert into t values (null)").unwrap();
    let b = db.prepare("select x, null from t order by rowid").unwrap().next_batch(256).unwrap();
    assert_eq!((b.rows, b.data.iter().flat_map(|c| c.nulls.iter().copied()).collect::<Vec<_>>()), (33, vec![0, 1, u32::MAX, 1]));
    assert!(b.is_null(0, 32) && !b.is_null(0, 31) && b.is_null(1, 31));
}

#[test]
fn rebind_and_reexecute() {
    let mut db = memory();
    db.exec("create table t (x integer); insert into t values (1), (2), (3)").unwrap();
    let stmt = db.prepare("select x from t where x >= ?1 order by x").unwrap();
    stmt.bind(1, Value::Integer(2)).unwrap();
    let b = stmt.next_batch(1).unwrap();
    assert_eq!(b.decode(), vec![vec![V::Integer(2)]]);
    // Rebinding mid-read: the current cursor is unchanged
    stmt.bind(1, Value::Integer(1)).unwrap();
    assert_eq!(stmt.next_batch(10).unwrap().decode(), vec![vec![V::Integer(3)]]);
    // After reset the new binding applies
    stmt.reset();
    assert_eq!(stmt.next_batch(10).unwrap().rows, 3);
    // execute directly mid-read: runs from the start to the end
    stmt.reset();
    stmt.next_batch(1).unwrap();
    assert_eq!(stmt.execute().unwrap(), 0, "read-only statements affect no rows");
    assert_eq!(stmt.next_batch(10).unwrap().rows, 3);
    // Parameter index out of range
    assert!(stmt.bind(0, Value::Null).is_err());
    assert!(stmt.bind(2, Value::Null).is_err());
    stmt.clear_bindings();
    stmt.reset();
    assert_eq!(stmt.next_batch(10).unwrap().rows, 0, "unbound parameters are NULL");
}

#[test]
fn rows_affected_and_returning() {
    let mut db = memory();
    db.exec("create table t (id integer primary key, x integer); insert into t (x) values (1), (2), (3)").unwrap();
    let up = db.prepare("update t set x = x + 1 where x >= ?").unwrap();
    up.bind(1, Value::Integer(2)).unwrap();
    assert_eq!(up.execute().unwrap(), 2);
    assert_eq!(db.prepare("/* schema */ create table other (n)").unwrap().execute().unwrap(), 0);
    assert_eq!(db.prepare("pragma user_version = 1").unwrap().execute().unwrap(), 0);
    let ins = db.prepare("insert into t (x) values (?) returning id").unwrap();
    ins.bind(1, Value::Integer(7)).unwrap();
    let b = ins.next_batch(10).unwrap();
    assert_eq!(b.decode(), vec![vec![V::Integer(4)]]);
    assert!(b.done);
    assert_eq!((ins.rows_affected(), ins.last_insert_rowid()), (1, 4));
}

#[test]
fn column_descriptions() {
    let mut db = memory();
    db.exec("create table users (id integer primary key, name text not null, born BIGINT)").unwrap();
    let stmt = db.prepare("select u.id, name as n, born, count(*) as c, ?1 + 1 from users u where id = ?1").unwrap();
    assert_eq!(stmt.parameter_count(), 1);
    let cols = stmt.columns();
    assert_eq!(cols.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), ["id", "n", "born", "c", "?1 + 1"]);
    assert_eq!(cols.iter().map(|c| c.decl_type.as_deref()).collect::<Vec<_>>(), [Some("INTEGER"), Some("TEXT"), Some("BIGINT"), None, None]);
    assert_eq!(cols.iter().map(|c| c.table.as_deref()).collect::<Vec<_>>(), [Some("users"), Some("users"), Some("users"), None, None]);
    assert_eq!(cols.iter().map(|c| c.origin.as_deref()).collect::<Vec<_>>(), [Some("id"), Some("name"), Some("born"), None, None]);
    assert_eq!(cols[0].database.as_deref(), Some("main"));
    assert!(stmt.readonly());
    let named = db.prepare("insert into users (name) values (:name)").unwrap();
    assert_eq!((named.parameter_count(), named.columns().len(), named.readonly()), (1, 0, false));
}

fn failure(db: &Db, sql: &str) -> DbError {
    db.exec(sql).unwrap_err()
}

#[test]
fn error_mapping() {
    let mut db = memory();
    db.exec(
        "pragma foreign_keys = on;
         create table p (id integer primary key);
         create table c (id integer primary key, p integer references p(id), name text not null unique,
                         age integer constraint age_positive check (age > 0));
         insert into p values (1);
         insert into c values (1, 1, 'a', 1);",
    )
    .unwrap();
    let e = failure(&db, "insert into c values (2, 1, 'a', 1)");
    assert_eq!((e.kind, e.code, e.constraint.as_deref()), (error::UNIQUE_VIOLATION, 2067, Some("c.name")));
    let e = failure(&db, "insert into c values (1, 1, 'b', 1)");
    assert_eq!((e.kind, e.code, e.constraint.as_deref()), (error::UNIQUE_VIOLATION, 1555, Some("c.id")));
    let e = failure(&db, "insert into c values (3, 9, 'c', 1)");
    assert_eq!((e.kind, e.code, e.constraint), (error::FOREIGN_KEY_VIOLATION, 787, None));
    let e = failure(&db, "insert into c values (4, 1, null, 1)");
    assert_eq!((e.kind, e.code, e.constraint.as_deref()), (error::NOT_NULL_VIOLATION, 1299, Some("c.name")));
    let e = failure(&db, "insert into c values (5, 1, 'e', 0)");
    assert_eq!((e.kind, e.code, e.constraint.as_deref()), (error::CHECK_VIOLATION, 275, Some("age_positive")));
    let e = failure(&db, "select * from nope");
    assert_eq!((e.kind, e.code), (error::OTHER, 1));
    assert!(e.message.contains("no such table"), "{}", e.message);
    // Syntax error of prepare
    let e = db.prepare("selec 1").err().unwrap();
    assert_eq!((e.kind, e.code), (error::OTHER, 1));
    // A constraint error at execution takes the same path and resets the statement
    let ins = db.prepare("insert into c (id, p, name, age) values (?, 1, ?, 1)").unwrap();
    ins.bind(1, Value::Integer(10)).unwrap();
    ins.bind(2, Value::Text("a".into())).unwrap();
    assert_eq!(ins.execute().unwrap_err().kind, error::UNIQUE_VIOLATION);
    ins.bind(2, Value::Text("z".into())).unwrap();
    assert_eq!(ins.execute().unwrap(), 1);
    // Cannot open; the display text carries the extended code and kind
    let e = Db::open("/nonexistent-dir/x/y.db", OpenOptions::default()).err().unwrap();
    assert_eq!((e.kind, e.code), (error::CONNECTION, 14));
    assert_eq!(e.to_string(), format!("{} (sqlite 14, connection)", e.message));
}

#[test]
fn error_kind_table() {
    // The former TS lookup's full contract, exercised at the sole classifier.
    for (code, expected) in [
        (2067, "unique_violation"), (1555, "unique_violation"), (787, "foreign_key_violation"),
        (1299, "not_null_violation"), (275, "check_violation"), (5, "busy"), (517, "busy"),
        (6, "busy"), (9, "cancelled"), (14, "connection"), (26, "connection"), (1, "other"), (19, "other"),
    ] {
        assert_eq!(error::kind_of(code), expected, "{code}");
    }
    use rusqlite::ffi;
    assert_eq!(error::kind_of(ffi::SQLITE_BUSY), error::BUSY);
    assert_eq!(error::kind_of(ffi::SQLITE_BUSY_SNAPSHOT), error::BUSY);
    assert_eq!(error::kind_of(ffi::SQLITE_LOCKED_SHAREDCACHE), error::BUSY);
    assert_eq!(error::kind_of(ffi::SQLITE_INTERRUPT), error::CANCELLED);
    assert_eq!(error::kind_of(ffi::SQLITE_CANTOPEN), error::CONNECTION);
    assert_eq!(error::kind_of(ffi::SQLITE_NOTADB), error::CONNECTION);
    assert_eq!(error::kind_of(ffi::SQLITE_CONSTRAINT_TRIGGER), error::OTHER);
    assert_eq!(error::kind_of(ffi::SQLITE_ERROR), error::OTHER);
}

#[test]
fn busy_between_connections() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("busy.db");
    let path = path.to_str().unwrap();
    let a = Db::open(path, OpenOptions { wal: true, ..OpenOptions::default() }).unwrap();
    a.exec("create table t (x)").unwrap();
    a.exec("begin immediate; insert into t values (1)").unwrap();
    let b = Db::open(path, OpenOptions { busy_timeout_ms: 0, ..OpenOptions::default() }).unwrap();
    let e = b.exec("begin immediate").unwrap_err();
    assert_eq!(e.kind, error::BUSY);
    a.exec("commit").unwrap();
    b.exec("begin immediate; insert into t values (2); commit").unwrap();
    // A read-only connection cannot write
    let mut ro = Db::open(path, OpenOptions { readonly: true, ..OpenOptions::default() }).unwrap();
    assert_eq!(all(&mut ro, "select count(*) from t", 4), vec![vec![V::Integer(2)]]);
    let e = ro.exec("insert into t values (3)").unwrap_err();
    assert_eq!((e.kind, e.code), (error::OTHER, rusqlite::ffi::SQLITE_READONLY));
    drop((a, b, ro));
    dir.close().unwrap();
}

#[test]
fn transactions() {
    let mut db = memory();
    db.exec("create table t (x integer unique)").unwrap();
    db.exec("begin").unwrap();
    db.exec("insert into t values (1)").unwrap();
    db.exec("rollback").unwrap();
    assert_eq!(all(&mut db, "select count(*) from t", 8), vec![vec![V::Integer(0)]]);

    db.exec("begin immediate; insert into t values (1); savepoint s1; insert into t values (2)").unwrap();
    db.exec("rollback to s1; release s1; commit").unwrap();
    assert_eq!(all(&mut db, "select x from t", 8), vec![vec![V::Integer(1)]]);

    // A constraint failure does not end an explicit transaction; the caller decides to roll back
    db.exec("begin").unwrap();
    db.exec("insert into t values (5)").unwrap();
    assert_eq!(failure(&db, "insert into t values (1)").kind, error::UNIQUE_VIOLATION);
    db.exec("rollback").unwrap();
    assert_eq!(all(&mut db, "select x from t order by x", 8), vec![vec![V::Integer(1)]]);
}

#[test]
fn close_finalizes_statements() {
    let mut db = memory();
    db.exec("create table t (x); insert into t values (1), (2)").unwrap();
    let reading = db.prepare("select x from t").unwrap();
    assert_eq!(reading.next_batch(1).unwrap().rows, 1);
    let idle = db.prepare("select 1").unwrap();
    db.close().unwrap();
    db.close().unwrap();
    assert_eq!(reading.next_batch(1).unwrap_err().kind, error::CONNECTION);
    assert_eq!(idle.execute().unwrap_err().kind, error::CONNECTION);
    assert_eq!(db.exec("select 1").unwrap_err().kind, error::CONNECTION);
    assert!(db.prepare("select 1").is_err());

    // Without an explicit close, dropping Db does not affect live statements
    let mut db = memory();
    let stmt = db.prepare("select 7").unwrap();
    drop(db);
    assert_eq!(stmt.next_batch(1).unwrap().decode(), vec![vec![V::Integer(7)]]);
    // After finalize: connection
    stmt.finalize();
    stmt.reset();
    assert_eq!(stmt.next_batch(1).unwrap_err().kind, error::CONNECTION);
}

#[test]
fn many_columns_and_rows() {
    let mut db = memory();
    db.exec("create table t (a integer, b real, c text, d blob)").unwrap();
    let ins = db.prepare("insert into t values (?, ?, ?, ?)").unwrap();
    db.exec("begin").unwrap();
    for i in 0..1000i64 {
        ins.bind(1, if i % 7 == 0 { Value::Null } else { Value::Integer(i) }).unwrap();
        ins.bind(2, Value::Real(i as f64 / 4.0)).unwrap();
        ins.bind(3, Value::Text(format!("row {i}"))).unwrap();
        ins.bind(4, Value::Blob(i.to_le_bytes().to_vec())).unwrap();
        ins.execute().unwrap();
    }
    db.exec("commit").unwrap();
    let rows = all(&mut db, "select a, b, c, d from t order by rowid", 256);
    assert_eq!(rows.len(), 1000);
    for (i, row) in rows.iter().enumerate() {
        let i = i as i64;
        let a = if i % 7 == 0 { V::Null } else { V::Integer(i) };
        assert_eq!(row, &vec![a, V::Real(i as f64 / 4.0), V::Text(format!("row {i}")), V::Blob(i.to_le_bytes().to_vec())]);
    }
}

/// A lock released within the timeout is waited for; a database SQLite cannot switch to WAL says so instead of staying quiet.
#[test]
fn busy_timeout_waits_and_wal_must_take() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("wait.db").to_str().unwrap().to_owned();
    Db::open(&path, OpenOptions { wal: true, ..OpenOptions::default() }).unwrap().exec("create table t (x)").unwrap();
    let (held, wait) = std::sync::mpsc::channel();
    let writer = std::thread::spawn({
        let path = path.clone();
        move || {
            let db = Db::open(&path, OpenOptions::default()).unwrap();
            db.exec("begin immediate; insert into t values (1)").unwrap();
            held.send(()).unwrap();
            std::thread::sleep(std::time::Duration::from_millis(100));
            db.exec("commit").unwrap();
        }
    });
    wait.recv().unwrap();
    let db = Db::open(&path, OpenOptions { busy_timeout_ms: 30_000, ..OpenOptions::default() }).unwrap();
    db.exec("begin immediate; insert into t values (2); commit").unwrap();
    writer.join().unwrap();

    // SQLite keeps the mode of a temporary database (the empty path), whatever library the system has. vfs=unix-none has no
    // shared memory, as a network drive; Apple's SQLite switches it all the same
    let mut refused = vec![String::new()];
    if cfg!(all(unix, not(target_vendor = "apple"))) {
        refused.push(format!("file:{}?vfs=unix-none", dir.path().join("plain.db").display()));
    }
    for path in refused {
        let e = Db::open(&path, OpenOptions { wal: true, ..OpenOptions::default() }).err().unwrap();
        assert!(e.message.starts_with("the journal mode stayed \"delete\""), "{path}: {}", e.message);
    }
    drop(db);
    dir.close().unwrap();
}

#[test]
fn wal_and_memory_options() {
    // A WAL request on :memory: is not an error (SQLite stays in memory mode)
    let mut db = Db::open(":memory:", OpenOptions { wal: true, busy_timeout_ms: 50, ..OpenOptions::default() }).unwrap();
    assert_eq!(all(&mut db, "pragma journal_mode", 1), vec![vec![V::Text("memory".into())]]);
    // Two :memory: databases are unrelated
    let mut other = memory();
    db.exec("create table only_here (x)").unwrap();
    assert_eq!(all(&mut other, "select count(*) from sqlite_master", 1), vec![vec![V::Integer(0)]]);
}

#[test]
fn prepare_errors_carry_the_sqlite_message_only() {
    let mut db = memory();
    db.exec("create table t (x integer)").unwrap();
    for (sql, message) in [("selec 1", "near \"selec\": syntax error"), ("select nope from t", "no such column: nope")] {
        let e = db.prepare(sql).err().expect(sql);
        assert_eq!(e.message, message);
    }
}

#[test]
fn cursor_generation_rejects_stale_read_and_release() {
    let mut db = memory();
    let s = db.prepare("select ? union all select 2").unwrap();
    let first = s.bind_batch(vec![Value::Integer(1)]).unwrap();
    assert_eq!(s.next_leased(first, 1).unwrap().decode(), vec![vec![V::Integer(1)]]);
    let second = s.bind_batch(vec![]).unwrap();
    assert_ne!(first, second);
    assert!(s.next_leased(first, 1).is_err());
    s.release(first);
    assert_eq!(s.next_leased(second, 1).unwrap().decode(), vec![vec![V::Null]]);
    s.release(second);
    assert!(s.next_leased(second, 1).is_err());
    let third = s.bind_batch(vec![]).unwrap();
    s.finalize();
    assert_eq!(s.next_leased(third, 1).unwrap_err().kind, error::CONNECTION);
    assert!(s.bind_batch(vec![]).is_err());
}

#[test]
fn returning_spills_without_replaying_write() {
    let mut db = memory();
    db.exec("create table t(id integer primary key)").unwrap();
    let s = db.prepare("insert into t values(1),(2),(3) returning id, zeroblob(600000)").unwrap();
    let generation = s.bind_batch(vec![]).unwrap();
    for i in 1..=3 {
        let batch = s.next_leased(generation, 100).unwrap();
        assert_eq!(batch.rows, 1);
        assert_eq!(batch.data[0].numbers, [i as f64]);
        assert_eq!(batch.data[1].blobs.next(&mut 0).len(), 600000);
        assert_eq!(batch.done, i == 3);
    }
    assert!(s.next_leased(generation, 100).is_err());
    assert_eq!(s.rows_affected(), 3);
    assert_eq!(all(&mut db, "select count(*) from t", 1), vec![vec![V::Integer(3)]]);
}

#[test]
fn oversized_pending_row_owns_its_entire_blob() {
    let mut db = memory();
    let s = db.prepare("select x'01' union all select zeroblob(52428800) union all select x'ff'").unwrap();
    let first = s.next_batch(100).unwrap();
    let huge = s.next_batch(100).unwrap();
    let tail = s.next_batch(100).unwrap();
    assert_eq!((first.rows, huge.rows, tail.rows), (1, 1, 1));
    assert_eq!(first.data[0].blobs.next(&mut 0), &[1]);
    assert_eq!(huge.data[0].blobs.next(&mut 0).len(), 50 * 1024 * 1024);
    assert_eq!(tail.data[0].blobs.next(&mut 0), &[255]);
    assert!(tail.done);
}

#[test]
fn wal_task_close_rolls_back_and_releases_the_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("task.db");
    let path = path.to_str().unwrap();
    let options = OpenOptions { wal: true, busy_timeout_ms: 25, ..OpenOptions::default() };
    assert!(Db::open(path, OpenOptions { busy_timeout_ms: u32::MAX, ..options }).is_err());
    let mut task = Db::open(path, options).unwrap();
    task.exec("create table t(x); begin immediate; insert into t values (1)").unwrap();
    let stmt = task.prepare("select x from t").unwrap();
    let mut next = Db::open(path, options).unwrap();
    assert_eq!(all(&mut next, "pragma busy_timeout", 1), vec![vec![V::Integer(25)]]);
    assert_eq!(next.exec("begin immediate").unwrap_err().kind, error::BUSY);
    task.close().unwrap();
    assert!(stmt.next_batch(1).is_err());
    next.exec("begin immediate; insert into t values (2); commit").unwrap();
    assert_eq!(all(&mut next, "select x from t", 4), vec![vec![V::Integer(2)]]);
    next.close().unwrap();
    dir.close().unwrap();
}
