//! feature `sqlite`: a synchronous API over rusqlite (system SQLite on Apple, bundled elsewhere); the TS layer wraps it asynchronously.
pub mod batch;
pub mod engine;
pub mod error;
mod bind;
mod export;

pub use batch::SqlRowBatch;
pub use engine::{ColumnInfo, Db, OpenOptions, Stmt};
pub use error::DbError;

#[cfg(test)]
mod tests;
