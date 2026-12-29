//! Structured SQL errors of the server backends: the kind plus the
//! database's own code (PostgreSQL SQLSTATE, MySQL error number) and the
//! violated constraint, projected into TS through one record per failure.

/// The kind of a SQLSTATE.
pub fn state_kind(state: &str) -> &'static str {
    match state {
        "23505" => "unique_violation",
        "23503" => "foreign_key_violation",
        "23502" => "not_null_violation",
        "23514" => "check_violation",
        // serialization failure, deadlock, lock not available
        "40001" | "40P01" | "55P03" => "busy",
        "57014" => "cancelled",
        s if s.starts_with("08") => "connection",
        _ => "other",
    }
}

/// The kind of a MySQL / MariaDB error number.
pub fn errno_kind(errno: u32) -> &'static str {
    match errno {
        1062 | 1586 => "unique_violation",
        1216 | 1217 | 1451 | 1452 => "foreign_key_violation",
        1048 | 1364 => "not_null_violation",
        3819 | 4025 => "check_violation",
        1205 | 1213 => "busy",
        1317 => "cancelled",
        2002 | 2003 | 2006 | 2013 => "connection",
        _ => "other",
    }
}

#[macro_export]
macro_rules! server_error {
    () => {
use lith::{Pinned, Scope};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ServerError {
    pub kind: &'static str,
    /// SQLSTATE ("" when the failure did not come from the database)
    pub sql_state: String,
    /// MySQL error number (0 for PostgreSQL and for non-database failures)
    pub errno: u32,
    pub constraint: Option<String>,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, ServerError>;

impl ServerError {
    pub fn new(kind: &'static str, message: impl Into<String>) -> Self {
        Self { kind, sql_state: String::new(), errno: 0, constraint: None, message: message.into() }
    }
    pub fn other(message: impl Into<String>) -> Self { Self::new("other", message) }
    pub fn closed() -> Self { Self::new("connection", "session closed") }
}

impl std::fmt::Display for ServerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(&self.message) }
}

impl From<$crate::batch::Oversize> for ServerError {
    fn from(e: $crate::batch::Oversize) -> Self { ServerError::other(e.to_string()) }
}

#[lith::class]
#[repr(C)]
pub struct ServerFailure {
    error: ServerError,
}

impl lith::Thrown for ServerError {
    fn into_value<'h>(self: Box<Self>, scope: &Scope<'h>) -> lith::Result<lith::Managed<'h, lith::Any>> {
        Ok(ServerFailure { error: *self }.into_managed(scope)?.erase())
    }
    fn message(&self) -> String { self.message.clone() }
}

impl From<ServerError> for lith::Error {
    fn from(e: ServerError) -> Self { lith::Error::Thrown(Box::new(e)) }
}

// All fields of one caught failure in a single call (like sqliteDetail).
#[lith::record]
pub struct ServerDetail {
    kind_code: String,
    sql_state: String,
    errno: u32,
    constraint: Option<String>,
    message: String,
}

#[lith::export(record = true)]
pub fn server_detail(scope: &mut Scope<'_>, failure: Pinned<ServerFailure>) -> lith::Result<ServerDetail> {
    failure.get(scope)?.with(scope, |f| ServerDetail {
        kind_code: f.error.kind.into(),
        sql_state: f.error.sql_state.clone(),
        errno: f.error.errno,
        constraint: f.error.constraint.clone(),
        message: f.error.message.clone(),
    })
}

#[cfg(test)]
mod tests {
    use $crate::server::{errno_kind, state_kind};

    #[test]
    fn states_and_numbers_classify() {
        assert_eq!(state_kind("23505"), "unique_violation");
        assert_eq!(state_kind("40P01"), "busy");
        assert_eq!(state_kind("08006"), "connection");
        assert_eq!(state_kind("42P01"), "other");
        assert_eq!(errno_kind(1062), "unique_violation");
        assert_eq!(errno_kind(1452), "foreign_key_violation");
        assert_eq!(errno_kind(1213), "busy");
        assert_eq!(errno_kind(1146), "other");
        assert_eq!(errno_kind(1317), "cancelled");
        assert_eq!(state_kind("57014"), "cancelled");
    }
}
    };
}
