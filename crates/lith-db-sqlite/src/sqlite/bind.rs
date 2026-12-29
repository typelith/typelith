//! SQLite's binding of the shared parameter segment ([`crate::bind`]).
use crate::bind::{self, Param};
use super::batch::MAX_SAFE;
use super::error::{DbError, Result};
use lith::SharedBytes;
use rusqlite::types::Value;

pub(super) fn snapshot(input: SharedBytes, count: usize) -> Result<Vec<Value>> {
    let params = bind::snapshot(&input, count).map_err(|_| DbError::other("lith-db: invalid parameter segment"))?;
    Ok(params.into_iter().map(value).collect())
}

fn value(param: Param) -> Value {
    match param {
        Param::Null => Value::Null,
        Param::Integer(v) => Value::Integer(v),
        Param::Real(v) => number(v),
        Param::Bool(v) => Value::Integer(i64::from(v)),
        Param::Text(v) => Value::Text(v),
        Param::Blob(v) => Value::Blob(v),
        // node:sqlite has no Date: @typelith/db stores ISO 8601 text (Date.prototype.toISOString)
        Param::Date(ms) => Value::Text(bind::iso(ms as i64)),
    }
}

pub(super) fn number(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() <= MAX_SAFE as f64 {
        Value::Integer(value as i64)
    } else {
        Value::Real(value)
    }
}
