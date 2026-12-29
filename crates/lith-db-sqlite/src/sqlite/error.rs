//! SQLite errors → `kind`.
use rusqlite::ffi;

/// The error that crosses the boundary: `kind` is the classification, `code` the SQLite extended error code (0 for errors not from SQLite),
/// `constraint` the constraint recoverable from SQLite's error text (`users.email` in `UNIQUE constraint failed: users.email`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DbError {
    pub kind: &'static str,
    pub code: i32,
    pub constraint: Option<String>,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, DbError>;

pub const UNIQUE_VIOLATION: &str = "unique_violation";
pub const FOREIGN_KEY_VIOLATION: &str = "foreign_key_violation";
pub const NOT_NULL_VIOLATION: &str = "not_null_violation";
pub const CHECK_VIOLATION: &str = "check_violation";
pub const BUSY: &str = "busy";
pub const CONNECTION: &str = "connection";
pub const CANCELLED: &str = "cancelled";
pub const OTHER: &str = "other";

/// Extended error code → kind. The primary code is in the low 8 bits.
pub fn kind_of(extended: i32) -> &'static str {
    match extended {
        ffi::SQLITE_CONSTRAINT_UNIQUE | ffi::SQLITE_CONSTRAINT_PRIMARYKEY => UNIQUE_VIOLATION,
        ffi::SQLITE_CONSTRAINT_FOREIGNKEY => FOREIGN_KEY_VIOLATION,
        ffi::SQLITE_CONSTRAINT_NOTNULL => NOT_NULL_VIOLATION,
        ffi::SQLITE_CONSTRAINT_CHECK => CHECK_VIOLATION,
        _ => match extended & 0xff {
            ffi::SQLITE_BUSY | ffi::SQLITE_LOCKED => BUSY,
            ffi::SQLITE_INTERRUPT => CANCELLED,
            ffi::SQLITE_CANTOPEN | ffi::SQLITE_NOTADB => CONNECTION,
            _ => OTHER,
        },
    }
}

/// The constraint part of `… constraint failed: <constraint>` (UNIQUE / NOT NULL give `table.column[, table.column]`, CHECK the constraint name or expression);
/// FOREIGN KEY error text carries no constraint: None.
fn constraint_of(message: &str) -> Option<String> {
    let (_, rest) = message.split_once("constraint failed: ")?;
    let rest = rest.trim();
    (!rest.is_empty()).then(|| rest.to_string())
}

impl DbError {
    pub fn new(kind: &'static str, code: i32, message: impl Into<String>) -> Self {
        Self { kind, code, constraint: None, message: message.into() }
    }
    pub fn other(message: impl Into<String>) -> Self {
        Self::new(OTHER, 0, message)
    }
    pub fn closed() -> Self {
        Self::new(CONNECTION, 0, "lith-db: the database connection is closed")
    }
}

impl From<rusqlite::Error> for DbError {
    fn from(error: rusqlite::Error) -> Self {
        let (e, message) = match &error {
            rusqlite::Error::SqliteFailure(e, text) => (e, text.clone().unwrap_or_else(|| e.to_string())),
            // Syntax error of prepare: message is sqlite3_errmsg, the same as node:sqlite (the `lith db` generator locates by it)
            rusqlite::Error::SqlInputError { error: e, msg, .. } => (e, msg.clone()),
            _ => return Self::other(error.to_string()),
        };
        let constraint = if e.code == rusqlite::ErrorCode::ConstraintViolation { constraint_of(&message) } else { None };
        Self { kind: kind_of(e.extended_code), code: e.extended_code, constraint, message }
    }
}

impl std::fmt::Display for DbError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.code != 0 {
            write!(f, "{} (sqlite {}, {})", self.message, self.code, self.kind)
        } else {
            f.write_str(&self.message)
        }
    }
}
impl std::error::Error for DbError {}
