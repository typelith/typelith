//! lith:native:db. A failure owns its fields even across nested catch blocks.
use super::{batch, bind};
use super::engine::{Db, OpenOptions, Stmt};
use super::error::DbError;
use lith::{Pinned, Scope, SharedBytes, OwnedBytes};

#[lith::class]
#[repr(C)]
pub struct SqliteFailure {
    error: DbError,
}

impl lith::Thrown for DbError {
    fn into_value<'h>(self: Box<Self>, scope: &Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
        Ok(SqliteFailure { error: *self }.into_managed(scope)?.erase())
    }
    fn message(&self) -> String { self.to_string() }
}

// Project all four fields from the caught object in one call. A later
// exception has its own payload and cannot change this result.
#[lith::record]
pub struct SqliteDetail {
    kind_code: String,
    sqlite_extended_code: u32,
    constraint: Option<String>,
    message: String,
}

#[lith::export(record = true)]
pub fn sqlite_detail(scope: &mut Scope<'_>, failure: Pinned<SqliteFailure>) -> lith::Result<SqliteDetail> {
    failure.get(scope)?.with(scope, |f| SqliteDetail {
        kind_code: f.error.kind.into(),
        sqlite_extended_code: f.error.code as u32,
        constraint: f.error.constraint.clone(),
        message: f.error.message.clone(),
    })
}

fn fail(error: DbError) -> lith::Error { lith::Error::Thrown(Box::new(error)) }

#[lith::class]
#[repr(C)]
pub struct Database {
    db: Db,
}

#[lith::methods]
impl Database {
    /// `new Database(path, readonly, wal, busyTimeoutMs)`: a path or `:memory:` (`file:` URIs too). busyTimeoutMs 0 means no waiting.
    /// The TS `new` calls the constructor entry of the manifest (`__lithNew`).
    #[lith(constructor)]
    pub fn new(path: &str, readonly: bool, wal: bool, busy_timeout_ms: u32) -> Result<Self, lith::Error> {
        let db = Db::open(path, OpenOptions { readonly, wal, busy_timeout_ms }).map_err(fail)?;
        Ok(Database { db })
    }

    /// Multi-statement script, returns no rows
    pub fn exec(&self, sql: &str) -> Result<(), lith::Error> {
        self.db.exec(sql).map_err(fail)
    }

    /// Close; later calls on this connection and its statements report `connection`. Closing again is a no-op.
    pub fn close(&mut self) -> Result<(), lith::Error> {
        self.db.close().map_err(fail)
    }

    #[lith(receiver)]
    pub fn prepare(this: Pinned<Database>, scope: &mut Scope<'_>, sql: &str) -> lith::Result<Pinned<Statement>> {
        let stmt = this.get(scope)?.with_mut(scope, |d| d.db.prepare(sql))?.map_err(fail)?;
        Statement { stmt, slot: None }.into_managed(scope)?.pin()
    }
}

/// What one execution did. The row id is exact: the two halves of the signed 64-bit integer (a record i64 stops at ±2^53).
#[lith::record]
pub struct Executed {
    rows_affected: f64,
    insert_id_high: u32,
    insert_id_low: u32,
}

#[lith::class]
#[repr(C)]
pub struct Statement {
    stmt: Stmt,
    slot: Option<SharedBytes>,
}

#[lith::methods]
impl Statement {
    pub fn bind_batch(&self, input: SharedBytes) -> lith::Result<u32> {
        let params = bind::snapshot(input, self.stmt.parameter_count()).map_err(fail)?;
        self.stmt.bind_batch(params).map_err(fail)
    }

    #[lith(record)]
    pub fn execute(&self) -> lith::Result<Executed> {
        let rows = self.stmt.execute().map_err(fail)?;
        let id = self.stmt.last_insert_rowid();
        Ok(Executed { rows_affected: rows as f64, insert_id_high: (id >> 32) as u32, insert_id_low: id as u32 })
    }

    pub fn release(&self, generation: u32) { self.stmt.release(generation); }

    pub fn finalize(&mut self) {
        self.slot = None;
        self.stmt.finalize();
    }

    pub fn next_batch(&mut self, generation: u32, max_rows: u32) -> lith::Result<SharedBytes> {
        let batch = self.stmt.next_leased(generation, max_rows as usize).map_err(fail)?;
        batch.publish(&mut self.slot, generation)
    }
}

// The record ABI carries variable-length columns as one offset pool. Each
// group contains name, declared type, table and origin (empty if absent).
#[lith::record]
pub struct PreparedMeta {
    column_names: OwnedBytes,
    column_count: u32,
    parameter_count: u32,
    readonly: bool,
}

#[lith::export(record = true)]
pub fn prepared_meta(scope: &mut Scope<'_>, statement: Pinned<Statement>) -> lith::Result<PreparedMeta> {
    statement.get(scope)?.with(scope, |s| {
        let mut pool = batch::Pool::default();
        for c in s.stmt.columns() {
            for text in [Some(c.name.as_str()), c.decl_type.as_deref(), c.table.as_deref(), c.origin.as_deref()] {
                pool.push(text.unwrap_or("").as_bytes());
            }
        }
        PreparedMeta {
            column_names: pool.owned(),
            column_count: s.stmt.columns().len() as u32,
            parameter_count: s.stmt.parameter_count() as u32,
            readonly: s.stmt.readonly(),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::bind::number;
    use rusqlite::types::Value;

    #[test]
    fn nested_errors_own_their_fields() {
        let db = Db::open(":memory:", OpenOptions::default()).unwrap();
        db.exec("pragma foreign_keys=on; create table t (x unique); insert into t values (1); create table f(y references t(x))").unwrap();
        let outer = db.exec("insert into t values (1)").unwrap_err();
        let inner = db.exec("insert into f values (2)").unwrap_err();
        assert_eq!((inner.kind, inner.code, inner.constraint), ("foreign_key_violation", 787, None));
        assert_eq!((outer.kind, outer.code, outer.constraint.as_deref()), ("unique_violation", 2067, Some("t.x")));
        assert_eq!(outer.to_string(), "UNIQUE constraint failed: t.x (sqlite 2067, unique_violation)");
        std::thread::spawn(move || assert_eq!(outer.code, 2067)).join().unwrap();
        assert_eq!(DbError::other("x").code, 0);
    }

    #[test]
    fn numbers_bind_as_integer_when_exact() {
        assert_eq!(number(3.0), Value::Integer(3));
        assert_eq!(number(-0.0), Value::Integer(0));
        assert_eq!(number(9_007_199_254_740_991.0), Value::Integer(9_007_199_254_740_991));
        assert_eq!(number(9_007_199_254_740_992.0), Value::Real(9_007_199_254_740_992.0));
        assert_eq!(number(0.5), Value::Real(0.5));
        assert!(matches!(number(f64::NAN), Value::Real(v) if v.is_nan()));
        assert_eq!(number(f64::INFINITY), Value::Real(f64::INFINITY));
    }
}
