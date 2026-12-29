use super::*;

pub(super) struct Backend(Arc<pg_conn::PgPool>);
pub(super) struct Conn(pg_conn::PgConn);
pub(super) struct Described {
    pub(super) columns: usize,
    pg: Vec<postgres_types::Type>,
}

impl Backend {
    pub(super) fn open(url: &str, limit: u32) -> Result<Self> {
        if url.starts_with("postgres://") || url.starts_with("postgresql://") {
            return Ok(Self(pg_conn::PgPool::new(url, limit)?));
        }
        Err(ServerError::new("connection", "lith-db: this build has no driver for the database URL"))
    }
    pub(super) async fn acquire(&self) -> Result<Conn> { Ok(Conn(self.0.acquire().await?)) }
    pub(super) async fn close(&self) -> Result<()> { self.0.close(); Ok(()) }
}

impl Conn {
    pub(super) async fn execute(&mut self, sql: &str) -> Result<()> { self.0.script(sql).await }
    pub(super) fn reset(&self) -> impl Iterator<Item = &'static str> { pg_conn::reset_commands() }
    pub(super) fn release(self) { self.0.release(); }
    pub(super) fn discard(self) { drop(self); }
    pub(super) fn canceller(&self) -> Cancel {
        let c = &self.0;
        let (token, tls) = (c.cancel.clone(), c.tls.clone());
        Box::pin(async move { let _ = token.cancel_query(tls).await; })
    }
    pub(super) async fn settle_after_cancel(&mut self) {}
    pub(super) async fn describe(&mut self, sql: &str) -> Result<(Vec<String>, Described)> {
        let d = self.0.statement(sql).await?;
        let names: Vec<_> = d.columns().iter().map(|c| c.name().to_owned()).collect();
        let described = Described { columns: names.len(), pg: d.params().to_vec() };
        Ok((names, described))
    }
    pub(super) async fn run(&mut self, sql: &str, described: &OnceLock<Described>, params: &[Param]) -> Result<(u64, Option<u64>)> {
        let types = described.get().map_or(&[][..], |d| &d.pg[..]);
        let args = pg::arguments(params, types)?;
        if described.get().is_some() && pg::matches(&args, types) {
            let stmt = self.0.statement(sql).await?;
            if stmt.params() == types {
                return Ok((self.0.client.execute_raw(&stmt, args.iter()).await?, None));
            }
        }
        // Undescribed and mismatched values retain their own OIDs and server SQLSTATE.
        let wire: Vec<_> = pg::wire(&args).collect();
        Ok((self.0.client.execute_typed(sql, &wire).await?, None))
    }
}

/// Drain the PostgreSQL row stream even after the output cursor closes.
pub(super) async fn stream_rows(conn: &mut Conn, sql: &str, described: &OnceLock<Described>, params: &[Param], out: &mut Out<'_>) -> Result<()> {
    use futures_util::TryStreamExt;
    let types = described.get().map_or(&[][..], |d| &d.pg[..]);
    let args = pg::arguments(params, types)?;
    let stmt = if described.get().is_some() && pg::matches(&args, types) {
        Some(conn.0.statement(sql).await?)
    } else { None };
    let rows = match stmt.filter(|s| s.params() == types) {
        Some(stmt) => conn.0.client.query_raw(&stmt, args.iter()).await?,
        None => conn.0.client.query_typed_raw(sql, pg::wire(&args)).await?,
    };
    futures_util::pin_mut!(rows);
    while let Some(row) = rows.try_next().await? {
        if out.open() { out.row(pg::decode_row(&row)).await; }
    }
    Ok(())
}

#[test]
fn reset_drops_session_locks_before_pooling() {
    assert_eq!(pg_conn::RESET, ["ROLLBACK", "SELECT pg_advisory_unlock_all()"]);
}
