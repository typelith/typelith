use super::*;
use mysql_async::prelude::Queryable;
use lith_db::server::MYSQL_RESET;

pub(super) struct Backend { pool: mysql_async::Pool, opts: mysql_async::Opts }
pub(super) struct Conn { conn: mysql_async::Conn, opts: mysql_async::Opts }
pub(super) struct Described { pub(super) columns: usize }

/// Run on every new MySQL connection and after every pooled reset: UTC
/// temporal values, and the session settings @typelith/db's SQL assumes.
const MYSQL_SETUP: &str = "SET sql_mode=(SELECT CONCAT(@@sql_mode, ',PIPES_AS_CONCAT,NO_ENGINE_SUBSTITUTION')),\
    time_zone='+00:00',NAMES utf8mb4 COLLATE utf8mb4_unicode_ci";

/// How long `acquire` waits for a free connection before reporting `busy`.
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(30);

impl Backend {
    pub(super) fn open(url: &str, limit: u32) -> Result<Self> {
        if url.starts_with("mysql://") {
            let opts = mysql_async::Opts::from_url(url).map_err(|e| ServerError::new("connection", e.to_string()))?;
            let max = (limit as usize).max(1);
            let constraints = mysql_async::PoolConstraints::new(0, max).expect("0 <= max");
            let opts: mysql_async::Opts = mysql_async::OptsBuilder::from_opts(opts)
                .pool_opts(mysql_async::PoolOpts::default().with_constraints(constraints))
                .setup(vec![MYSQL_SETUP]).into();
            return Ok(Self { pool: mysql_async::Pool::new(opts.clone()), opts });
        }
        Err(ServerError::new("connection", "lith-db: this build has no driver for the database URL"))
    }
    pub(super) async fn acquire(&self) -> Result<Conn> {
        match tokio::time::timeout(ACQUIRE_TIMEOUT, self.pool.get_conn()).await {
            Ok(conn) => Ok(Conn { conn: conn?, opts: self.opts.clone() }),
            Err(_) => Err(ServerError::new("busy", "lith-db: timed out waiting for a pooled connection")),
        }
    }
    /// `disconnect` waits for every leased connection; PostgreSQL's close does not, so this gives up after a
    /// second. The pool stays closed and drops each of them as it comes back.
    pub(super) async fn close(&self) -> Result<()> {
        match tokio::time::timeout(Duration::from_secs(1), self.pool.clone().disconnect()).await {
            Ok(done) => Ok(done?),
            Err(_) => Ok(()),
        }
    }
}
impl Conn {
    pub(super) async fn execute(&mut self, sql: &str) -> Result<()> { Ok(self.conn.query_drop(sql).await?) }
    pub(super) fn reset(&self) -> [&'static str; 2] { MYSQL_RESET }
    pub(super) fn release(self) { drop(self); }
    pub(super) fn discard(self) { lith::spawn(async move { let _ = self.conn.disconnect().await; }); }
    pub(super) fn canceller(&self) -> Cancel {
        let Self { conn, opts } = self;
        let (id, opts) = (conn.id(), opts.clone());
        Box::pin(async move {
            if let Ok(mut side) = mysql_async::Conn::new(opts).await {
                let _ = side.query_drop(format!("KILL QUERY {id}")).await;
                let _ = side.disconnect().await;
            }
        })
    }
    /// After a cancel: MySQL may keep a KILL QUERY that arrived once the statement had ended for the
    /// next statement, so one throwaway statement absorbs it. PostgreSQL ignores a cancel on an idle session.
    pub(super) async fn settle_after_cancel(&mut self) {
        for _ in 0..2 { if self.conn.query_drop("DO 0").await.is_ok() { break; } }
    }
    pub(super) async fn describe(&mut self, sql: &str) -> Result<(Vec<String>, Described)> {
        let d = self.conn.prep(sql).await?;
        let names: Vec<_> = d.columns().iter().map(|c| c.name_str().into_owned()).collect();
        let described = Described { columns: names.len() };
        Ok((names, described))
    }
    pub(super) async fn run(&mut self, sql: &str, _described: &OnceLock<Described>, params: &[Param]) -> Result<(u64, Option<u64>)> {
        self.conn.exec_drop(sql, mysql::arguments(params)?).await?;
        Ok((self.conn.affected_rows(), Some(self.conn.last_insert_id().unwrap_or(0))))
    }
}

/// Streams the statement's rows into `out`. Once the cursor ends (released, closed, or a row failed to
/// decode) it keeps reading to the end of the result without decoding, so the connection is never left
/// mid-result: no exit path of the row loop skips MySQL's drop_result.
pub(super) async fn stream_rows(conn: &mut Conn, sql: &str, _described: &OnceLock<Described>, params: &[Param], out: &mut Out<'_>) -> Result<()> {
    let mut result = conn.conn.exec_iter(sql, mysql::arguments(params)?).await?;
    while let Some(row) = result.next().await? {
        if out.open() { out.row(mysql::decode_row(&row)).await; }
    }
    result.drop_result().await?;
    Ok(())
}

#[test]
fn reset_drops_session_locks_before_pooling() {
    assert_eq!(MYSQL_RESET, ["ROLLBACK", "SELECT RELEASE_ALL_LOCKS()"]);
}
