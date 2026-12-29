//! Connections and statements (pure Rust, no boundary types; the export layer is `export.rs`).
//!
//! - The connection sits in an `Rc<Connection>`; each statement object holds both a reference to it and its `rusqlite::Statement` through self_cell ([`Prepared`]).
//! - Continuing across nextBatch calls: rusqlite's `Rows` is just `&Statement` plus the current row, the read position is in the sqlite3_stmt, and dropping `Rows`
//!   calls sqlite3_reset. So after a batch the `Rows` is `mem::forget`-ten (it holds only a reference, no leak) and the next batch makes a new one with `raw_query` and keeps stepping.
//!   At the end (step returns DONE) or on error rusqlite resets itself. This depends on rusqlite 0.43's `Rows::new` not resetting and Drop resetting;
//!   the version is pinned and a unit test covers continuing across batches.
//! - Parameters are stored in the statement object first; each start of execution does clear_bindings and binds them (SQLite does not allow rebinding mid-execution).
//! - `Db::close` first clears the connection references held by all live statements (weak registry), then really closes the connection; later statement calls report `connection`.
//!   Without an explicit close (the Database object is collected) only its own reference is dropped: live statements keep working and the connection closes when the last reference goes.
use super::batch::{cell, Builder, SqlRowBatch};
use super::error::{DbError, Result};
use rusqlite::{types::Value, Connection, OpenFlags, Statement};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
};

#[derive(Clone, Copy, Debug, Default)]
pub struct OpenOptions {
    /// SQLITE_OPEN_READONLY; otherwise read-write, created if missing
    pub readonly: bool,
    /// `pragma journal_mode = wal` (on `:memory:` SQLite stays in memory mode, no error)
    pub wal: bool,
    /// sqlite3_busy_timeout; 0 means no waiting
    pub busy_timeout_ms: u32,
}

pub struct Db {
    conn: Option<Rc<Connection>>,
    statements: Vec<Weak<RefCell<State>>>,
}

impl Db {
    pub fn open(path: &str, options: OpenOptions) -> Result<Self> {
        let mut flags = OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
        flags |= if options.readonly {
            OpenFlags::SQLITE_OPEN_READ_ONLY
        } else {
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE
        };
        // sqlite3_busy_timeout takes a signed int. rusqlite panics on larger durations.
        if options.busy_timeout_ms > i32::MAX as u32 {
            return Err(DbError::other("busyTimeoutMs exceeds SQLite's signed millisecond range"));
        }
        #[cfg(target_os = "ios")]
        if options.wal {
            // Apple sqlite3.h SQLITE_OPEN_FILEPROTECTION_COMPLETEUNTILFIRSTUSERAUTHENTICATION.
            flags |= OpenFlags::from_bits_retain(0x0030_0000);
        }
        let conn = Connection::open_with_flags(path, flags)?;
        // Always set it: rusqlite defaults to 5000 ms on open. PRAGMA busy_timeout makes SQLite call sqlite3_busy_timeout internally,
        // which keeps #![forbid(unsafe_code)] and avoids the sqlite3_set_clientdata that rusqlite::Connection::busy_timeout calls
        // (only SQLite 3.44+; the system libsqlite3 of macOS 14 / 15.0–15.4 and iOS 17.0–17.3 is 3.43).
        conn.pragma_update(None, "busy_timeout", options.busy_timeout_ms)?;
        if options.wal {
            // journal_mode returns one row (the new mode); when it cannot switch, SQLite reports no error and returns the old mode
            let mode: String = conn.query_row("pragma journal_mode = wal", [], |row| row.get(0))?;
            if mode != "wal" && mode != "memory" {
                return Err(DbError::other(format!(
                    "the journal mode stayed \"{mode}\": WAL needs a file system with shared memory (not a network drive)"
                )));
            }
            #[cfg(target_os = "ios")]
            if let Some(file) = conn.path().filter(|p| !p.is_empty()) {
                // SQLite resolves file: URIs and strips their query parameters.
                for suffix in ["", "-wal", "-shm"] {
                    lith_core::platform::protect_until_first_unlock(&format!("{file}{suffix}"))
                        .map_err(|e| DbError::other(e.to_string()))?;
                }
            }
        }
        Ok(Self { conn: Some(Rc::new(conn)), statements: Vec::new() })
    }

    fn conn(&self) -> Result<&Rc<Connection>> {
        self.conn.as_ref().ok_or_else(DbError::closed)
    }

    /// Multi-statement script (sqlite3_exec), returns no rows
    pub fn exec(&self, sql: &str) -> Result<()> {
        Ok(self.conn()?.execute_batch(sql)?)
    }

    pub fn prepare(&mut self, sql: &str) -> Result<Stmt> {
        let prepared = Prepared::try_new(self.conn()?.clone(), |conn| conn.prepare(sql))?;
        let stmt = prepared.borrow_dependent();
        let decl: Vec<Option<String>> = stmt.columns().map(|c| c.decl_type().map(str::to_string)).collect();
        let columns = stmt
            .columns_with_metadata()
            .zip(decl)
            .map(|(m, decl_type)| ColumnInfo {
                name: m.name().to_string(),
                decl_type,
                database: m.database_name().map(str::to_string),
                table: m.table_name().map(str::to_string),
                origin: m.origin_name().map(str::to_string),
            })
            .collect::<Vec<_>>();
        let params = stmt.parameter_count();
        let readonly = stmt.readonly();
        let state = Rc::new(RefCell::new(State {
            prepared: Some(prepared),
            params: vec![Value::Null; params],
            pending_row: None,
            generation: 0,
            leased: false,
            active: false,
            done: false,
            changes_before: 0,
            rows_affected: 0,
            last_insert_rowid: 0,
        }));
        self.statements.retain(|s| s.strong_count() > 0);
        self.statements.push(Rc::downgrade(&state));
        Ok(Stmt { state, columns, readonly })
    }

    /// Close: finalizes all live statements first, then sqlite3_close. Closing again is a no-op.
    pub fn close(&mut self) -> Result<()> {
        for statement in self.statements.drain(..) {
            if let Some(state) = statement.upgrade() {
                state.borrow_mut().close();
            }
        }
        let Some(conn) = self.conn.take() else { return Ok(()) };
        // Release a headless writer before reporting task completion, after finalizing readers.
        if !conn.is_autocommit() { conn.execute_batch("ROLLBACK")?; }
        match Rc::try_unwrap(conn) {
            Ok(conn) => conn.close().map_err(|(_, e)| e.into()),
            // Cannot happen: all statement references were cleared above
            Err(_) => Err(DbError::other("lith-db: connection still referenced at close")),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ColumnInfo {
    pub name: String,
    pub decl_type: Option<String>,
    pub database: Option<String>,
    pub table: Option<String>,
    pub origin: Option<String>,
}

self_cell::self_cell!(
    struct Prepared {
        owner: Rc<Connection>,
        #[covariant]
        dependent: Statement,
    }
);

struct State {
    /// None: finalized or connection closed
    prepared: Option<Prepared>,
    params: Vec<Value>,
    /// Partly read (the sqlite3_stmt is parked on a row)
    generation: u32,
    leased: bool,
    pending_row: Option<Builder>,
    active: bool,
    /// Reached the end; nextBatch returns 0 rows until reset / execute
    done: bool,
    changes_before: u64,
    rows_affected: u64,
    last_insert_rowid: i64,
}

impl State {
    fn prepared(&mut self) -> Result<&mut Prepared> {
        self.prepared.as_mut().ok_or_else(DbError::closed)
    }

    /// Resets and binds the current parameters
    fn start(&mut self) -> Result<()> {
        self.pending_row = None;
        let active = std::mem::replace(&mut self.active, false);
        self.done = false;
        let State { prepared, params, .. } = self;
        let prepared = prepared.as_mut().ok_or_else(DbError::closed)?;
        self.changes_before = prepared.borrow_owner().total_changes();
        prepared.with_dependent_mut(|_, stmt| -> Result<()> {
            if active {
                drop(stmt.raw_query()); // Drop of Rows: sqlite3_reset
            }
            stmt.clear_bindings();
            for (index, value) in params.iter().enumerate() {
                stmt.raw_bind_parameter(index + 1, value)?;
            }
            Ok(())
        })
    }

    // DDL and PRAGMA leave changes() stale. Gate it on actual writes, preserving DML RETURNING and excluding trigger rows.
    fn finished(&mut self, readonly: bool) -> Result<()> {
        let conn = self.prepared()?.borrow_owner().clone();
        self.rows_affected = if readonly || conn.total_changes() == self.changes_before { 0 } else { conn.changes() };
        self.last_insert_rowid = conn.last_insert_rowid();
        self.active = false;
        self.done = true;
        Ok(())
    }

    fn close(&mut self) {
        self.pending_row = None;
        self.leased = false;
        self.prepared = None;
    }

    fn reset(&mut self) {
        self.pending_row = None;
        self.leased = false;
        if std::mem::replace(&mut self.active, false) {
            if let Some(prepared) = self.prepared.as_mut() {
                prepared.with_dependent_mut(|_, stmt| drop(stmt.raw_query()));
            }
        }
        self.done = false;
    }
}

pub struct Stmt {
    state: Rc<RefCell<State>>,
    columns: Vec<ColumnInfo>,
    readonly: bool,
}

impl Stmt {
    pub(crate) fn bind_batch(&self, mut values: Vec<Value>) -> Result<u32> {
        let mut state = self.state.borrow_mut();
        state.prepared()?;
        if values.len() > state.params.len() {
            return Err(DbError::other("lith-db: too many parameters"));
        }
        let generation = state.generation.checked_add(1)
            .ok_or_else(|| DbError::other("lith-db: cursor generation exhausted"))?;
        state.reset();
        values.resize(state.params.len(), Value::Null);
        state.params = values;
        state.generation = generation;
        state.leased = true;
        Ok(generation)
    }

    pub(crate) fn release(&self, generation: u32) {
        let mut state = self.state.borrow_mut();
        if state.leased && state.generation == generation { state.reset(); }
    }

    pub(crate) fn next_leased(&self, generation: u32, max: usize) -> Result<SqlRowBatch> {
        {
            let state = self.state.borrow();
            if state.prepared.is_none() { return Err(DbError::closed()); }
            if !state.leased || state.generation != generation {
                return Err(DbError::other("lith-db: stale cursor"));
            }
        }
        let result = self.next_batch(max);
        match &result {
            Err(_) => self.release(generation),
            Ok(batch) if batch.done => self.state.borrow_mut().leased = false,
            Ok(_) => {}
        }
        result
    }

    pub fn parameter_count(&self) -> usize {
        self.state.borrow().params.len()
    }
    pub fn columns(&self) -> &[ColumnInfo] {
        &self.columns
    }
    /// sqlite3_stmt_readonly
    pub fn readonly(&self) -> bool {
        self.readonly
    }

    /// Positional parameter, from 1 (like SQLite's `?NNN`). The binding applies at the next start of execution; a cursor being read is unaffected.
    pub fn bind(&self, index: usize, value: Value) -> Result<()> {
        let mut state = self.state.borrow_mut();
        let count = state.params.len();
        let slot = index
            .checked_sub(1)
            .and_then(|i| state.params.get_mut(i))
            .ok_or_else(|| DbError::other(format!("lith-db: parameter index {index} out of range 1..={count}")))?;
        *slot = value;
        Ok(())
    }

    pub fn clear_bindings(&self) {
        self.state.borrow_mut().params.fill(Value::Null);
    }

    /// Drops the partly read cursor (sqlite3_reset); the next nextBatch starts over
    pub fn reset(&self) {
        self.state.borrow_mut().reset();
    }

    /// Runs from the start to the end (discarding rows) and returns the number of affected rows
    pub fn execute(&self) -> Result<u64> {
        let mut state = self.state.borrow_mut();
        state.leased = false;
        state.start()?;
        state.prepared()?.with_dependent_mut(|_, stmt| -> Result<()> {
            let mut rows = stmt.raw_query();
            while rows.next()?.is_some() {}
            Ok(())
        })?;
        state.finished(self.readonly)?;
        state.done = false;
        Ok(state.rows_affected)
    }

    pub fn rows_affected(&self) -> u64 {
        self.state.borrow().rows_affected
    }
    pub fn last_insert_rowid(&self) -> i64 {
        self.state.borrow().last_insert_rowid
    }

    /// Fetches the next batch of at most `max_rows` rows (≥ 1). Starts from the beginning when not reading; after the end it is `done` and returns 0 rows until reset / execute.
    /// On error the statement is reset, and the next call starts over.
    pub fn next_batch(&self, max_rows: usize) -> Result<SqlRowBatch> {
        if max_rows == 0 {
            return Err(DbError::other("lith-db: nextBatch needs maxRows >= 1"));
        }
        let mut state = self.state.borrow_mut();
        let columns = self.columns.len();
        if state.done {
            return Ok(Builder::new(columns).finish(true));
        }
        if !state.active {
            state.start()?;
        }
        let mut builder = state.pending_row.take().unwrap_or_else(|| Builder::new(columns));
        let mut pending_row = None;
        let mut done = false;
        let step = state.prepared()?.with_dependent_mut(|_, stmt| -> Result<()> {
            let mut rows = stmt.raw_query();
            while builder.rows < max_rows && !builder.full() {
                match rows.next()? {
                    Some(row) => {
                        pending_row = builder.push_row(|i| Ok::<_, DbError>(cell(row.get_ref(i)?)))?;
                        if pending_row.is_some() { break; }
                    }
                    None => {
                        done = true;
                        break;
                    }
                }
            }
            if !done {
                // Parked on a row: keep the Drop of Rows from resetting; the next batch keeps stepping
                std::mem::forget(rows);
            }
            Ok(())
        });
        if let Err(error) = step {
            // On a rows.next() error rusqlite has already reset; on a push_row error the normal Drop of Rows resets too
            state.active = false;
            return Err(error);
        }
        if done {
            state.finished(self.readonly)?;
        } else {
            state.pending_row = pending_row;
            state.active = true;
        }
        Ok(builder.finish(done))
    }

    /// Releases the statement early (sqlite3_finalize; later calls report `connection`)
    pub fn finalize(&self) {
        self.state.borrow_mut().close();
    }
}
