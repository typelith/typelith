use lith_db::server::errno_kind;

lith_db::server_error!();

impl From<mysql_async::Error> for ServerError {
    fn from(e: mysql_async::Error) -> Self {
        use mysql_async::{DriverError, Error};
        match e {
            Error::Server(s) => {
                let errno = u32::from(s.code);
                ServerError { kind: errno_kind(errno), sql_state: s.state, errno, constraint: None, message: s.message }
            }
            Error::Io(_) | Error::Driver(DriverError::PoolDisconnected | DriverError::ConnectionClosed) => {
                ServerError::new("connection", e.to_string())
            }
            Error::Url(_) => ServerError::new("connection", e.to_string()),
            _ => ServerError::other(e.to_string()),
        }
    }
}

#[cfg(test)]
mod mysql_tests {
    use super::*;
    #[test]
    fn mysql_errors_keep_errno_and_state() {
        let e = ServerError::from(mysql_async::Error::Server(mysql_async::ServerError {
            code: 1062, message: "Duplicate entry '7' for key 'PRIMARY'".into(), state: "23000".into() }));
        assert_eq!(e, ServerError { kind: "unique_violation", sql_state: "23000".into(), errno: 1062, constraint: None,
            message: "Duplicate entry '7' for key 'PRIMARY'".into() });
        let e = ServerError::from(mysql_async::Error::Driver(mysql_async::DriverError::PoolDisconnected));
        assert_eq!((e.kind, e.errno), ("connection", 0));
    }
}
