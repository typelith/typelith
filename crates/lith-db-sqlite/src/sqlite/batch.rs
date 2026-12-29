//! SQLite's view of the shared SqlRowBatch ([`crate::batch`]): a rusqlite cell
//! as a [`CellRef`], and DbError for a row that does not fit a segment.
pub use crate::batch::*;
use super::error::DbError;
use rusqlite::types::ValueRef;

pub(crate) fn cell(value: ValueRef<'_>) -> CellRef<'_> {
    match value {
        ValueRef::Null => CellRef::Null,
        ValueRef::Integer(v) => CellRef::Integer(v),
        ValueRef::Real(v) => CellRef::Real(v),
        ValueRef::Text(v) => CellRef::Text(v),
        ValueRef::Blob(v) => CellRef::Blob(v),
    }
}

impl From<Oversize> for DbError {
    fn from(e: Oversize) -> Self { DbError::other(e.to_string()) }
}
