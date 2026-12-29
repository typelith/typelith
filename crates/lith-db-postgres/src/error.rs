use lith_db::server::state_kind;

lith_db::server_error!();

impl From<tokio_postgres::Error> for ServerError {
    fn from(e: tokio_postgres::Error) -> Self {
        if let Some(db) = e.as_db_error() {
            let sql_state = db.code().code().to_owned();
            return ServerError { kind: state_kind(&sql_state), sql_state, errno: 0,
                constraint: db.constraint().map(str::to_owned), message: db.message().to_owned() };
        }
        let io = std::error::Error::source(&e).is_some_and(|s| s.is::<std::io::Error>());
        ServerError::new(if e.is_closed() || io { "connection" } else { "other" }, e.to_string())
    }
}
