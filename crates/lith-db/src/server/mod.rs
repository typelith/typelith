//! Async server transport (PostgreSQL or MySQL): tokio-postgres for
//! PostgreSQL (with the bounded session pool of `pg_conn.rs`) and mysql_async
//! (with its own pool) for MySQL / MariaDB. A session leases one physical
//! connection across statements, so transactions, savepoints and advisory
//! locks cannot migrate between sessions.
//!
//! Every asynchronous call is a static `Completion<T>` (an `async fn` export):
//! the class arguments are cheap handles that clone their shared state when the
//! call starts. Rows come back as the shared SqlRowBatch ([`crate::batch`]) in
//! one SharedArrayBuffer per read, parameters arrive as one bindBatch segment
//! ([`crate::bind`]); no per-cell boundary call and no result side slot.
//! `pg.rs` / `mysql.rs` decode each column from its wire format.

mod error;
pub use error::{errno_kind, state_kind};
use crate::batch::CellRef;

pub const MYSQL_RESET: [&str; 2] = ["ROLLBACK", "SELECT RELEASE_ALL_LOCKS()"];

/// One decoded cell, owned so a row can cross the producer channel.
#[derive(Clone, Debug, PartialEq)]
pub enum Cell {
    Null,
    Int(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

impl Cell {
    pub fn as_ref(&self) -> CellRef<'_> {
        match self {
            Cell::Null => CellRef::Null,
            Cell::Int(v) => CellRef::Integer(*v),
            Cell::Real(v) => CellRef::Real(*v),
            Cell::Text(v) => CellRef::Text(v.as_bytes()),
            Cell::Blob(v) => CellRef::Blob(v),
        }
    }
}

/// Instantiate the native classes in the module that owns their exports.
/// The backend supplies the transport, statement metadata and error conversion.
#[macro_export]
macro_rules! server {
    () => {
pub use error::ServerError;
use $crate::server::Cell;
use $crate::batch::Builder;
use $crate::bind::{self, Param};
use error::Result;
use lith::SharedBytes;
use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use parking_lot::Mutex as StdMutex;
use std::sync::{Arc, OnceLock, Weak};
use std::time::Duration;
use tokio::sync::{mpsc, Mutex, MutexGuard, Notify, Semaphore};

/// How long a released cursor's statement may keep running before it is cancelled.
const RELEASE_GRACE: Duration = Duration::from_millis(100);

/// Batches a cursor reads ahead of its reader.
const AHEAD: usize = 2;
/// What a cursor may hold for its reader while another statement waits for the connection.
const ASIDE: usize = 64 * 1024 * 1024;

type Cancel = Pin<Box<dyn Future<Output = ()> + Send>>;

enum PoolState { Uninit(String, u32), Open(Arc<Backend>), Closed }
type Pool = StdMutex<PoolState>;

impl PoolState {
    fn backend(&mut self) -> Result<Arc<Backend>> {
        if let Self::Uninit(url, limit) = self {
            *self = Self::Open(Arc::new(Backend::open(url, *limit)?));
        }
        match self {
            Self::Open(b) => Ok(b.clone()),
            _ => Err(ServerError::new("connection", "pool closed")),
        }
    }
}

#[derive(Default)]
struct SessionState {
    conn: Option<Conn>,
}

impl Drop for SessionState {
    // A session dropped without close() may still hold a transaction or a lock.
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() { conn.discard(); }
    }
}

/// A session's connection, plus the stop signal of every cursor it runs: closing the session stops them
/// first, since a producer holds the connection lock for as long as its statement runs.
#[derive(Default)]
struct SessionShared {
    state: Mutex<SessionState>,
    cursors: StdMutex<Tracked>,
    waiting: AtomicUsize,
    wanted: Notify,
}

/// The session's live cursors; `closing` from close() until the next connect(), so a cursor started
/// while close() waits for the connection stops at once instead of taking the connection first.
#[derive(Default)]
struct Tracked {
    closing: bool,
    live: Vec<Weak<Stop>>,
}

/// One operation that waits for the connection.
struct Waiting<'a>(&'a SessionShared);

impl Drop for Waiting<'_> {
    fn drop(&mut self) { self.0.waiting.fetch_sub(1, Ordering::SeqCst); }
}

impl SessionShared {
    /// The connection, once nothing else uses it. A cursor that has it and waits for its own reader hears that it
    /// is wanted: that reader may be the caller, who reads on only after this.
    async fn lock(&self) -> MutexGuard<'_, SessionState> {
        if let Ok(state) = self.state.try_lock() { return state; }
        self.waiting.fetch_add(1, Ordering::SeqCst);
        let _waiting = Waiting(self);
        self.wanted.notify_waiters();
        self.state.lock().await
    }
    /// Resolves while an operation waits for the connection.
    async fn wanted(&self) {
        loop {
            let notified = self.wanted.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.waiting.load(Ordering::SeqCst) > 0 { return; }
            notified.await;
        }
    }
    fn track(&self, stop: &Arc<Stop>) {
        let mut cursors = self.cursors.lock();
        if cursors.closing { stop.fire(); return; }
        cursors.live.retain(|c| c.strong_count() > 0);
        cursors.live.push(Arc::downgrade(stop));
    }
    fn stop_cursors(&self) {
        let live = {
            let mut cursors = self.cursors.lock();
            cursors.closing = true;
            std::mem::take(&mut cursors.live)
        };
        for stop in live.iter().filter_map(Weak::upgrade) { stop.fire(); }
    }
    fn reopen(&self) { self.cursors.lock().closing = false; }
}

type Session = Arc<SessionShared>;

/// The end of one cursor (released, its statement or session closed, or a row it could not decode). Fired
/// once; every await of the cursor's producer watches it, so a full channel or a slow server never keeps
/// the producer, and with it the session lock, past the cursor's end.
#[derive(Default)]
struct Stop {
    fired: AtomicBool,
    notify: Notify,
}

impl Stop {
    fn fire(&self) {
        self.fired.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }
    fn fired(&self) -> bool { self.fired.load(Ordering::SeqCst) }
    async fn wait(&self) {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            // registered before the check, so a fire() in between is not lost
            notified.as_mut().enable();
            if self.fired() { return; }
            notified.await;
        }
    }
}

#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct ServerPool {
    pool: Arc<Pool>,
}

#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct ServerSession {
    pool: Arc<Pool>,
    session: Session,
}

#[lith::class]
#[repr(C)]
#[derive(Clone)]
pub struct ServerStatement {
    session: Session,
    sql: Arc<str>,
    described: Arc<OnceLock<Described>>,
    cursors: Arc<StdMutex<Cursors>>,
    /// The stop signal of the `server_execute` in flight.
    running: Arc<StdMutex<Option<Arc<Stop>>>>,
}

$crate::server_handles!(ServerPool, ServerSession, ServerStatement);

#[lith::methods]
impl ServerPool {
    #[lith(constructor)]
    pub fn new(url: String, limit: u32) -> Self {
        Self { pool: Arc::new(Pool::new(PoolState::Uninit(url, limit))) }
    }

    pub fn session(&self) -> ServerSession {
        ServerSession { pool: self.pool.clone(), session: Session::default() }
    }

    pub async fn close(pool: ServerPool) -> std::result::Result<(), ServerError> {
        let old = std::mem::replace(&mut *pool.pool.lock(), PoolState::Closed);
        if let PoolState::Open(backend) = old { backend.close().await?; }
        Ok(())
    }
}

#[lith::methods]
impl ServerSession {
    pub async fn connect(session: ServerSession) -> std::result::Result<(), ServerError> {
        let mut state = session.session.lock().await;
        if state.conn.is_none() {
            let backend = session.pool.lock().backend()?;
            let conn = backend.acquire().await?;
            if matches!(*session.pool.lock(), PoolState::Closed) {
                conn.discard();
                return Err(ServerError::new("connection", "pool closed"));
            }
            state.conn = Some(conn);
        }
        session.session.reopen();
        Ok(())
    }

    /// A script without parameters or rows (the simple query protocol).
    pub async fn exec(session: ServerSession, sql: String) -> std::result::Result<(), ServerError> {
        let mut state = session.session.lock().await;
        state.conn.as_mut().ok_or_else(ServerError::closed)?.execute(&sql).await
    }

    pub fn statement(&self, sql: String) -> ServerStatement {
        ServerStatement { session: self.session.clone(), sql: sql.into(), described: Arc::default(), cursors: Arc::default(), running: Arc::default() }
    }

    /// Returns the connection to the pool after ROLLBACK and dropping every
    /// session-level lock; a connection that cannot be reset is closed instead.
    /// Open cursors end first: an abandoned one would otherwise hold the session lock forever.
    pub async fn close(session: ServerSession) -> std::result::Result<(), ServerError> {
        session.session.stop_cursors();
        let mut state = session.session.lock().await;
        let Some(mut conn) = state.conn.take() else { return Ok(()) };
        for sql in conn.reset() {
            if let Err(e) = conn.execute(sql).await {
                conn.discard();
                return Err(e);
            }
        }
        conn.release();
        Ok(())
    }
}

type Row = Vec<Cell>;
type Item = Result<Option<Vec<Row>>>;

/// How a batch went into the channel: within `AHEAD`, or set aside (its size).
enum Kept { Ahead, Aside(usize) }

struct Channel {
    session: Session,
    room: Semaphore,
    aside: AtomicUsize,
}

struct Sink {
    tx: mpsc::UnboundedSender<(Item, Kept)>,
    channel: Arc<Channel>,
}

struct Rows {
    rx: mpsc::UnboundedReceiver<(Item, Kept)>,
    channel: Arc<Channel>,
}

fn channel(session: Session, ahead: usize) -> (Sink, Rows) {
    let (tx, rx) = mpsc::unbounded_channel();
    let channel = Arc::new(Channel { session, room: Semaphore::new(ahead), aside: AtomicUsize::new(0) });
    (Sink { tx, channel: channel.clone() }, Rows { rx, channel })
}

impl Rows {
    async fn recv(&mut self) -> Option<Item> {
        let (item, kept) = self.rx.recv().await?;
        match kept {
            Kept::Ahead => self.channel.room.add_permits(1),
            Kept::Aside(bytes) => { self.channel.aside.fetch_sub(bytes, Ordering::SeqCst); }
        }
        Some(item)
    }
}

/// The open cursor of a statement: rows from the producer task, plus the row
/// that did not fit the previous segment.
struct Reader {
    rows: Rows,
    batch: std::vec::IntoIter<Row>,
    pending: Option<Builder>,
    done: bool,
}

/// One open cursor. The stop signal lives beside the reader, not in it: a read in flight holds the reader.
struct Slot {
    reader: Arc<Mutex<Reader>>,
    stop: Arc<Stop>,
}

/// The open cursors of a statement by generation: concurrent cursors on one
/// statement each read their own rows, and a released or finished generation
/// is gone (a later read of it is a stale cursor).
#[derive(Default)]
struct Cursors {
    last: u32,
    open: HashMap<u32, Slot>,
}

/// The producer's side of a cursor: rows go to the reader until the cursor stops or the reader is gone.
struct Out<'a> {
    tx: &'a Sink,
    stop: &'a Stop,
    batch: Vec<Row>,
    bytes: usize,
    started: bool,
}

impl<'a> Out<'a> {
    fn new(tx: &'a Sink, stop: &'a Stop) -> Self {
        Self { tx, stop, batch: Vec::new(), bytes: 0, started: false }
    }

    async fn flush(&mut self) {
        if self.batch.is_empty() { return; }
        let rows = std::mem::take(&mut self.batch);
        let bytes = std::mem::take(&mut self.bytes) + rows.capacity() * std::mem::size_of::<Row>();
        self.send(Ok(Some(rows)), bytes).await;
    }

    /// Whether rows are still wanted (otherwise the result is only drained, without decoding).
    fn open(&self) -> bool { !self.stop.fired() && !self.tx.tx.is_closed() }
    /// Waits for room in the channel, but never past the cursor's end, and not while another operation waits for
    /// the connection: the rows are set aside then, so that the statement ends and lets go of it.
    async fn send(&self, item: Item, bytes: usize) {
        if !self.open() { return; }
        let channel = &self.tx.channel;
        let kept = tokio::select! {
            biased;
            () = Self::ended(self.tx, self.stop) => return,
            room = channel.room.acquire() => {
                if let Ok(room) = room { room.forget(); }
                Kept::Ahead
            }
            () = channel.session.wanted() => Kept::Aside(bytes),
        };
        if matches!(kept, Kept::Aside(_)) && channel.aside.fetch_add(bytes, Ordering::SeqCst) + bytes > ASIDE {
            let full = ServerError::other(format!("lith-db: another statement needs the connection, and more than {} MiB of this result is unread: read it to its end first, or use another connection", ASIDE >> 20));
            let _ = self.tx.tx.send((Err(full), Kept::Aside(bytes)));
            self.stop.fire();
            return;
        }
        let _ = self.tx.tx.send((item, kept));
    }
    /// A decoded row; a row that cannot be decoded ends the cursor with its error, and the rest of the
    /// result is drained or cancelled like a released cursor's.
    async fn row(&mut self, cells: Result<Row>) {
        if !self.open() { return; }
        match cells {
            Ok(cells) => {
                const BYTES: usize = 256 * 1024;
                let mut size = cells.capacity() * std::mem::size_of::<Cell>();
                for cell in &cells {
                    size += match cell { Cell::Text(s) => s.capacity(), Cell::Blob(b) => b.capacity(), _ => 0 };
                }
                if self.bytes + size > BYTES { self.flush().await; }
                self.batch.push(cells);
                self.bytes += size;
                // the first row goes at once: its reader may want no other, and the next one may be long in coming
                let first = !std::mem::replace(&mut self.started, true);
                if first || self.batch.len() == 128 || self.bytes >= BYTES { self.flush().await; }
            }
            Err(e) => {
                self.flush().await;
                self.send(Err(e), 0).await;
                self.stop.fire();
            }
        }
    }
    /// Resolves once rows are no longer wanted.
    async fn ended(tx: &Sink, stop: &Stop) {
        tokio::select! {
            biased;
            () = stop.wait() => {}
            () = tx.tx.closed() => {}
        }
    }
}

fn invalid() -> ServerError { ServerError::other("lith-db: invalid parameter segment") }

async fn produce(session: Session, sql: Arc<str>, described: Arc<OnceLock<Described>>, params: Vec<Param>,
                 out: &mut Out<'_>) -> Result<()> {
    let (tx, stop) = (out.tx, out.stop);
    // a cursor that ends while it waits for the session never runs its statement
    let mut state = tokio::select! {
        biased;
        () = Out::ended(tx, stop) => return Ok(()),
        state = session.lock() => state,
    };
    let conn = state.conn.as_mut().ok_or_else(ServerError::closed)?;
    let cancel = conn.canceller();
    let cancelled = {
        let work = stream_rows(conn, &sql, &described, &params, out);
        tokio::pin!(work);
        // Waiting on the server (a slow statement, or the next row) must not outlive the cursor:
        // once it ends, the statement gets a short grace to finish, then is cancelled, and the
        // session lock is released as soon as the connection is idle again.
        tokio::select! {
            biased;
            () = Out::ended(tx, stop) => {}
            result = &mut work => return result,
        }
        let grace = tokio::time::sleep(RELEASE_GRACE);
        tokio::pin!(grace);
        tokio::select! {
            biased;
            _ = &mut work => false,
            () = &mut grace => {
                cancel.await;
                let _ = work.await;
                true
            }
        }
    };
    if cancelled { conn.settle_after_cancel().await; }
    Ok(())
}

impl ServerStatement {
    fn reader(&self, generation: u32) -> Result<(Arc<Mutex<Reader>>, Arc<Stop>)> {
        self.cursors.lock().open.get(&generation).map(|s| (s.reader.clone(), s.stop.clone()))
            .ok_or_else(|| ServerError::other("lith-db: stale cursor"))
    }
    /// Forgets cursor `generation` (released, finished or failed) and stops its producer, also while
    /// a read of it is still in flight.
    fn forget(&self, generation: u32) {
        let slot = self.cursors.lock().open.remove(&generation);
        if let Some(slot) = slot { slot.stop.fire(); }
    }
}

#[lith::methods]
impl ServerStatement {
    /// The result column names; also records the parameter types the server
    /// inferred, which typed NULLs and non-text parameters bind as.
    pub async fn describe(stmt: ServerStatement) -> std::result::Result<Vec<String>, ServerError> {
        let mut state = stmt.session.lock().await;
        let conn = state.conn.as_mut().ok_or_else(ServerError::closed)?;
        let (names, described) = conn.describe(&stmt.sql).await?;
        let _ = stmt.described.set(described);
        Ok(names)
    }

    /// Starts the query and returns its cursor generation. Rows stream from a
    /// producer task with backpressure, which ends when the cursor is released.
    pub fn query(&self, params: SharedBytes) -> std::result::Result<u32, ServerError> {
        let params = bind::snapshot(&params, usize::MAX).map_err(|_| invalid())?;
        let (tx, rows) = channel(self.session.clone(), AHEAD);
        let stop = Arc::new(Stop::default());
        let generation = {
            let mut cursors = self.cursors.lock();
            let generation = cursors.last.checked_add(1).ok_or_else(|| ServerError::other("lith-db: cursor generation exhausted"))?;
            cursors.last = generation;
            let reader = Arc::new(Mutex::new(Reader { rows, batch: Vec::new().into_iter(), pending: None, done: false }));
            cursors.open.insert(generation, Slot { reader, stop: stop.clone() });
            generation
        };
        self.session.track(&stop);
        let (session, sql, described) = (self.session.clone(), self.sql.clone(), self.described.clone());
        lith::spawn(async move {
            let mut out = Out::new(&tx, &stop);
            let result = produce(session, sql, described, params, &mut out).await;
            out.flush().await;
            out.send(result.map(|()| None), 0).await;
        });
        Ok(generation)
    }

    /// Up to `limit` rows of cursor `generation` as one SqlRowBatch; its `done` word ends the cursor.
    pub async fn read(stmt: ServerStatement, generation: u32, limit: u32) -> std::result::Result<SharedBytes, ServerError> {
        if limit == 0 { return Err(ServerError::other("lith-db: read needs limit >= 1")); }
        let (reader, stop) = stmt.reader(generation)?;
        let mut r = reader.lock().await;
        let result = Self::read_batch(&mut r, &stop, stmt.described.get().map(|d| d.columns), limit).await;
        drop(r);
        match result {
            Ok((builder, done)) => {
                if done { stmt.forget(generation); }
                builder.finish(done).publish(&mut None, generation).map_err(|e| ServerError::other(e.to_string()))
            }
            Err(e) => { stmt.forget(generation); Err(e) }
        }
    }

    /// Ends cursor `generation` early: its producer stops sending rows at once, lets a statement that is
    /// still running finish briefly, then cancels it and frees the session.
    pub fn release(&self, generation: u32) {
        self.forget(generation);
    }

    /// Cancels the `server_execute` in flight, if any: it fails as cancelled unless it had already finished.
    pub fn interrupt(&self) {
        if let Some(stop) = self.running.lock().as_ref() { stop.fire(); }
    }

    /// Ends every open cursor of the statement, as `release` ends one.
    pub fn close(&self) {
        let open = std::mem::take(&mut self.cursors.lock().open);
        for slot in open.into_values() { slot.stop.fire(); }
    }
}

impl ServerStatement {
    /// Up to `limit` rows into one segment builder, and whether the cursor ended.
    /// A stopped cursor's producer sends nothing more and drops its sender once the connection is idle.
    async fn read_batch(r: &mut Reader, stop: &Stop, width: Option<usize>, limit: u32) -> Result<(Builder, bool)> {
        let mut builder = r.pending.take().unwrap_or_else(|| Builder::new(width.unwrap_or(0)));
        let mut done = r.done;
        while !done && builder.rows < limit as usize && !builder.full() {
            let Some(row) = r.batch.next() else {
                // Return available rows before waiting for a producer that may itself be waiting on the reader.
                if builder.rows > 0 && r.rows.rx.is_empty() { break; }
                match r.rows.recv().await {
                    None if stop.fired() => { r.done = true; return Err(ServerError::other("lith-db: cursor closed")); }
                    None => { r.done = true; return Err(ServerError::closed()); }
                    Some(Err(e)) => { r.done = true; return Err(e); }
                    Some(Ok(None)) => done = true,
                    Some(Ok(Some(rows))) => r.batch = rows.into_iter(),
                }
                continue;
            };
            if row.len() != builder.width() {
                if width.is_some() || builder.rows != 0 {
                    r.done = true;
                    return Err(ServerError::other("lith-db: row width differs from the described columns"));
                }
                builder = Builder::new(row.len());
            }
            if let Some(next) = builder.push_row(|i| Ok::<_, ServerError>(row[i].as_ref()))? {
                r.pending = Some(next);
                break;
            }
        }
        r.done = done;
        Ok((builder, done))
    }
}

#[lith::record]
pub struct ExecDone {
    rows_affected: f64,
    /// MySQL's LAST_INSERT_ID(), an unsigned 64-bit id, as its two 32-bit halves
    /// (a record i64 stops at ±2^53); PostgreSQL has none (use RETURNING).
    has_insert_id: bool,
    insert_id_high: u32,
    insert_id_low: u32,
}

/// Runs the statement to completion with one parameter segment.
#[lith::export(record = true)]
pub async fn server_execute(stmt: ServerStatement, params: SharedBytes) -> std::result::Result<ExecDone, ServerError> {
    let params = bind::snapshot(&params, usize::MAX).map_err(|_| invalid())?;
    let stop = Arc::new(Stop::default());
    *stmt.running.lock() = Some(stop.clone());
    let mut state = tokio::select! {
        biased;
        () = stop.wait() => return Err(ServerError::new("cancelled", "lith-db: cancelled")),
        state = stmt.session.lock() => state,
    };
    let conn = state.conn.as_mut().ok_or_else(ServerError::closed)?;
    let cancel = conn.canceller();
    let (result, cancelled) = {
        let work = conn.run(&stmt.sql, &stmt.described, &params);
        tokio::pin!(work);
        tokio::select! {
            biased;
            result = &mut work => (result, false),
            () = stop.wait() => {
                cancel.await;
                (work.await, true)
            }
        }
    };
    if cancelled { conn.settle_after_cancel().await; }
    let (rows, id) = result?;
    let (insert_id_high, insert_id_low) = halves(id.unwrap_or(0));
    Ok(ExecDone { rows_affected: rows as f64, has_insert_id: id.is_some(), insert_id_high, insert_id_low })
}

/// The two 32-bit halves of an unsigned 64-bit id, high first.
fn halves(id: u64) -> (u32, u32) { ((id >> 32) as u32, id as u32) }

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(flavor = "current_thread")]
    async fn ps3_row_sends() {
        let (tx, rx) = channel(Session::default(), 1025);
        let stop = Stop::default();
        let mut out = Out::new(&tx, &stop);
        for i in 0..1025 { out.row(Ok(vec![Cell::Int(i)])).await; }
        out.flush().await;
        eprintln!("PS3 data_sends={}", rx.rx.len());
        assert_eq!(rx.rx.len(), 9);
        out.send(Ok(None), 0).await;
        let mut reader = Reader { rows: rx, batch: Vec::new().into_iter(), pending: None, done: false };
        let mut seen = 0;
        loop {
            let (builder, done) = ServerStatement::read_batch(&mut reader, &stop, Some(1), 37).await.unwrap();
            for row in builder.finish(done).decode() {
                assert_eq!(row, vec![$crate::batch::Value::Integer(seen)]);
                seen += 1;
            }
            if done { break; }
        }
        assert_eq!(seen, 1025);
    }


    #[test]
    fn insert_ids_cross_as_unsigned_halves() {
        // an id at or beyond 2^63 used to wrap to a negative int64
        assert_eq!(halves(0), (0, 0));
        assert_eq!(halves((1 << 53) + 1), (0x0020_0000, 1));
        assert_eq!(halves(1 << 63), (0x8000_0000, 0));
        assert_eq!(halves(u64::MAX), (u32::MAX, u32::MAX));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_stopped_cursor_never_waits_on_a_full_channel() {
        let pool = ServerPool::new("invalid".into(), 1);
        let pending = pool.session();
        ServerPool::close(pool).await.unwrap();
        assert_eq!(ServerSession::connect(pending).await.unwrap_err().message, "pool closed");
        // the producer of an abandoned cursor parks in send() on a full channel; stopping it must free it
        let (tx, mut rx) = channel(Session::default(), 1);
        let stop = Stop::default();
        let out = Out::new(&tx, &stop);
        out.send(Ok(None), 0).await;
        let parked = out.send(Ok(None), 0);
        tokio::pin!(parked);
        assert!(tokio::time::timeout(Duration::from_millis(50), parked.as_mut()).await.is_err(), "the channel is full");
        stop.fire();
        tokio::time::timeout(Duration::from_secs(5), parked).await.expect("a stopped send returns");
        assert!(!out.open());
        out.send(Ok(None), 0).await;
        tokio::time::timeout(Duration::from_secs(5), Out::ended(&tx, &stop)).await.expect("ended once stopped");
        assert!(rx.recv().await.is_some() && rx.rx.try_recv().is_err(), "nothing is sent after the stop");
    }

    #[tokio::test(flavor = "current_thread")]
    async fn the_first_row_does_not_wait_for_the_second() {
        let (tx, mut rx) = channel(Session::default(), 4);
        let stop = Stop::default();
        let mut out = Out::new(&tx, &stop);
        out.row(Ok(vec![Cell::Int(1)])).await;
        assert_eq!(rx.rx.try_recv().map(|(item, _)| item.unwrap()), Ok(Some(vec![vec![Cell::Int(1)]])));
        out.row(Ok(vec![Cell::Int(2)])).await;
        assert!(rx.rx.try_recv().is_err(), "the others go in batches");
        out.flush().await;
        assert_eq!(rx.recv().await.unwrap().unwrap(), Some(vec![vec![Cell::Int(2)]]));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_stream_read_does_not_wait_for_row_257() {
        let (tx, rx) = channel(Session::default(), 4);
        let stop = Stop::default();
        let mut out = Out::new(&tx, &stop);
        for i in 0..256 { out.row(Ok(vec![Cell::Int(i)])).await; }
        let mut reader = Reader { rows: rx, batch: Vec::new().into_iter(), pending: None, done: false };
        let (batch, done) = tokio::time::timeout(Duration::from_secs(5),
            ServerStatement::read_batch(&mut reader, &stop, Some(1), 256)).await.unwrap().unwrap();
        assert!(!done && batch.rows > 0);
        assert_eq!(batch.finish(done).decode()[0], vec![$crate::batch::Value::Integer(0)]);
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_waiting_operation_gets_the_connection_from_a_cursor_nobody_reads() {
        let session = Session::default();
        let (tx, mut rx) = channel(session.clone(), 1);
        let stop = Stop::default();
        let out = Out::new(&tx, &stop);
        let running = session.lock().await;
        out.send(Ok(Some(vec![vec![Cell::Int(1)]])), 8).await;
        let parked = async {
            for i in 2..5 { out.send(Ok(Some(vec![vec![Cell::Int(i)]])), 8).await; }
        };
        tokio::pin!(parked);
        assert!(tokio::time::timeout(Duration::from_millis(50), parked.as_mut()).await.is_err(), "the reader is behind");
        let next = session.lock();
        tokio::pin!(next);
        assert!(tokio::time::timeout(Duration::from_millis(1), next.as_mut()).await.is_err());
        tokio::time::timeout(Duration::from_secs(5), parked).await.expect("the rows are set aside");
        drop(running);
        drop(next.await);
        for i in 1..5 { assert_eq!(rx.recv().await.unwrap().unwrap(), Some(vec![vec![Cell::Int(i)]])); }
        assert_eq!((tx.channel.aside.load(Ordering::SeqCst), session.waiting.load(Ordering::SeqCst)), (0, 0));
        // nobody waits any more: the cursor is held back by its reader again
        out.send(Ok(None), 0).await;
        assert!(tokio::time::timeout(Duration::from_millis(50), out.send(Ok(None), 0)).await.is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn what_is_set_aside_is_limited() {
        let session = Session::default();
        let (tx, mut rx) = channel(session.clone(), 0);
        let stop = Stop::default();
        let mut out = Out::new(&tx, &stop);
        let _running = session.lock().await;
        let next = session.lock();
        tokio::pin!(next);
        assert!(tokio::time::timeout(Duration::from_millis(1), next.as_mut()).await.is_err());
        out.send(Ok(Some(vec![vec![Cell::Int(1)]])), ASIDE).await;
        assert!(!stop.fired());
        out.row(Ok(Vec::new())).await; // even a zero-column row occupies a slot in the batch
        assert!(stop.fired(), "the statement ends, and the connection is free");
        assert_eq!(rx.recv().await.unwrap().unwrap(), Some(vec![vec![Cell::Int(1)]]));
        assert!(rx.recv().await.unwrap().unwrap_err().message.contains("more than 64 MiB of this result is unread"));
    }

    #[tokio::test(flavor = "current_thread")]
    async fn a_decode_error_ends_the_cursor_after_reporting_it() {
        // the error reaches the reader, then the cursor stops (the rest is drained or cancelled)
        let (tx, mut rx) = channel(Session::default(), 4);
        let stop = Stop::default();
        let mut out = Out::new(&tx, &stop);
        out.row(Ok(vec![Cell::Int(1)])).await;
        out.row(Err(ServerError::other("bad cell"))).await;
        assert!(stop.fired() && !out.open());
        out.row(Ok(vec![Cell::Int(2)])).await;
        assert_eq!(rx.recv().await.unwrap().unwrap(), Some(vec![vec![Cell::Int(1)]]));
        assert_eq!(rx.recv().await.unwrap().unwrap_err().message, "bad cell");
        assert!(rx.rx.try_recv().is_err());
    }

    #[test]
    fn closing_a_session_stops_its_live_cursors() {
        // ServerSession::close fires every cursor before it waits for the connection lock
        let shared = SessionShared::default();
        let (a, b) = (Arc::new(Stop::default()), Arc::new(Stop::default()));
        shared.track(&a);
        shared.track(&b);
        drop(b);
        shared.track(&Arc::new(Stop::default()));
        assert_eq!(shared.cursors.lock().live.len(), 2, "finished cursors are pruned");
        shared.stop_cursors();
        assert!(a.fired());
        assert!(shared.cursors.lock().live.is_empty());
        // a cursor started while close() waits for the connection stops at once; a reconnected session runs cursors again
        let late = Arc::new(Stop::default());
        shared.track(&late);
        assert!(late.fired());
        shared.reopen();
        let next = Arc::new(Stop::default());
        shared.track(&next);
        assert!(!next.fired());
    }

    #[test]
    fn cells_feed_the_shared_segment() {
        let rows = [vec![Cell::Int(1), Cell::Text("a".into())], vec![Cell::Int(i64::MIN), Cell::Null],
                    vec![Cell::Real(0.5), Cell::Blob(vec![7])]];
        let mut b = Builder::new(2);
        for row in &rows { assert!(b.push_row(|i| Ok::<_, ServerError>(row[i].as_ref())).unwrap().is_none()); }
        let seg = b.finish(true);
        assert_eq!(seg.kinds, [$crate::batch::MIXED, $crate::batch::MIXED]);
        use $crate::batch::Value as V;
        assert_eq!(seg.decode(), vec![vec![V::Integer(1), V::Text("a".into())], vec![V::Integer(i64::MIN), V::Null],
                                      vec![V::Real(0.5), V::Blob(vec![7])]]);
    }
}
    };
}

/// The class arguments of the static async calls: decoding clones the handle's
/// shared state from the managed object (no Pinned crosses into the future).
#[doc(hidden)]
#[macro_export]
macro_rules! server_handles {
    ($($class:ident),+) => {$(
        impl lith::ValueCodec for $class {
            fn encode<'h>(self, scope: &lith::Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
                Ok(self.into_managed(scope)?.erase())
            }
            fn decode(value: lith::Managed<'_, lith::Any>) -> lith::Result<Self> {
                let mut scope = value.decode_scope();
                value.downcast::<$class>()?.with(&mut scope, |v| v.clone())
            }
        }
    )+};
}
