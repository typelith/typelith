//! MySQL / MariaDB cells and parameters on mysql_async. Prepared statements
//! use the binary protocol, where temporal columns arrive as `Value::Date` /
//! `Value::Time`; the text protocol's string values are accepted as well, so a
//! cell never depends on which protocol ran the query.
use super::error::{Result, ServerError};
use super::Cell;
use crate::bind::{self, Param};
use mysql_async::consts::{ColumnFlags, ColumnType};
use mysql_async::{Column, Params, Row, Value};

/// The character set number of binary strings (BINARY, VARBINARY, BLOB).
const BINARY_CHARSET: u16 = 63;

fn bad(column: &Column) -> ServerError {
    ServerError::other(format!("lith-db: malformed MySQL {:?} value in column {}", column.column_type(), column.name_str()))
}

pub(super) fn decode_row(row: &Row) -> Result<Vec<Cell>> {
    row.columns_ref().iter().enumerate().map(|(i, column)| match row.as_ref(i) {
        None | Some(Value::NULL) => Ok(Cell::Null),
        Some(value) => cell(column, value),
    }).collect()
}

fn text(column: &Column, b: &[u8]) -> Result<Cell> {
    Ok(Cell::Text(std::str::from_utf8(b).map_err(|_| bad(column))?.to_owned()))
}

pub(super) fn cell(column: &Column, value: &Value) -> Result<Cell> {
    use ColumnType::*;
    let ty = column.column_type();
    Ok(match (ty, value) {
        (_, Value::NULL) | (MYSQL_TYPE_NULL, _) => Cell::Null,
        // beyond i64 (BIGINT UNSIGNED): exact decimal text rather than a rounded number
        (_, Value::UInt(v)) if *v > i64::MAX as u64 => Cell::Text(v.to_string()),
        (_, Value::UInt(v)) => Cell::Int(*v as i64),
        (_, Value::Int(v)) => Cell::Int(*v),
        (_, Value::Float(v)) => Cell::Real(f64::from(*v)),
        (_, Value::Double(v)) => Cell::Real(*v),
        (_, &Value::Date(y, m, d, h, mi, s, us)) => {
            Cell::Text(temporal(y, m, d, h, mi, s, us, matches!(ty, MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE)).ok_or_else(|| bad(column))?)
        }
        (_, &Value::Time(negative, days, h, mi, s, us)) => Cell::Text(time(negative, days, h, mi, s, us).ok_or_else(|| bad(column))?),
        (MYSQL_TYPE_TINY | MYSQL_TYPE_SHORT | MYSQL_TYPE_INT24 | MYSQL_TYPE_LONG | MYSQL_TYPE_LONGLONG | MYSQL_TYPE_YEAR, Value::Bytes(b)) => {
            // the text protocol
            let s = std::str::from_utf8(b).map_err(|_| bad(column))?;
            match s.parse::<i64>() {
                Ok(v) => Cell::Int(v),
                Err(_) if column.flags().contains(ColumnFlags::UNSIGNED_FLAG) && s.parse::<u64>().is_ok() => Cell::Text(s.to_owned()),
                Err(_) => return Err(bad(column)),
            }
        }
        (MYSQL_TYPE_FLOAT | MYSQL_TYPE_DOUBLE, Value::Bytes(b)) => {
            Cell::Real(std::str::from_utf8(b).ok().and_then(|s| s.parse().ok()).ok_or_else(|| bad(column))?)
        }
        // DECIMAL (exact text), JSON (MySQL reports it with the binary charset), ENUM, SET, temporal text
        (MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL | MYSQL_TYPE_JSON | MYSQL_TYPE_ENUM | MYSQL_TYPE_SET | MYSQL_TYPE_DATE
            | MYSQL_TYPE_NEWDATE | MYSQL_TYPE_DATETIME | MYSQL_TYPE_DATETIME2 | MYSQL_TYPE_TIMESTAMP | MYSQL_TYPE_TIMESTAMP2
            | MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2, Value::Bytes(b)) => text(column, b)?,
        (MYSQL_TYPE_BIT | MYSQL_TYPE_GEOMETRY, Value::Bytes(b)) => Cell::Blob(b.clone()),
        // CHAR / VARCHAR / *TEXT, or BINARY / VARBINARY / *BLOB by the binary character set
        (_, Value::Bytes(b)) if column.character_set() == BINARY_CHARSET => Cell::Blob(b.clone()),
        (_, Value::Bytes(b)) => text(column, b)?,
    })
}

/// ISO 8601 of a DATE / DATETIME / TIMESTAMP (no zone: sessions run with time_zone '+00:00').
#[allow(clippy::too_many_arguments)]
pub(super) fn temporal(y: u16, m: u8, d: u8, h: u8, mi: u8, s: u8, us: u32, date_only: bool) -> Option<String> {
    let date = format!("{y:04}-{m:02}-{d:02}");
    if date_only { return Some(date); }
    if h > 23 || mi > 59 || s > 59 || us > 999_999 { return None; }
    let micros = ((i64::from(h) * 60 + i64::from(mi)) * 60 + i64::from(s)) * 1_000_000 + i64::from(us);
    Some(format!("{date}T{}", bind::time_text(micros, 3)))
}

/// `[-]H:MM:SS[.ffffff]` of a TIME (hours may exceed 24).
pub(super) fn time(negative: bool, days: u32, h: u8, mi: u8, s: u8, us: u32) -> Option<String> {
    if mi > 59 || s > 59 || us > 999_999 { return None; }
    let hours = u64::from(days) * 24 + u64::from(h);
    let fraction = if us != 0 { format!(".{us:06}") } else { String::new() };
    Some(format!("{}{hours:02}:{mi:02}:{s:02}{fraction}", if negative { "-" } else { "" }))
}

/// `YYYY-MM-DD HH:MM:SS.fff` (UTC) of a Date parameter: what DATETIME and TIMESTAMP accept; `None` for
/// NaN, an infinity, a fraction or an instant outside the JS Date range.
pub(super) fn date_param(ms: f64) -> Option<String> {
    let ms = bind::date_ms(ms)?;
    Some(format!("{} {}", bind::date_text(ms.div_euclid(86_400_000)), bind::time_text(ms.rem_euclid(86_400_000) * 1000, 3)))
}

pub(super) fn arguments(params: &[Param]) -> Result<Params> {
    if params.is_empty() { return Ok(Params::Empty); }
    Ok(Params::Positional(params.iter().enumerate().map(|(i, p)| Ok(match p {
        Param::Null => Value::NULL,
        Param::Integer(v) => Value::Int(*v),
        Param::Real(v) => Value::Double(*v),
        Param::Bool(v) => Value::Int(i64::from(*v)),
        Param::Text(v) => Value::Bytes(v.as_bytes().to_vec()),
        Param::Blob(v) => Value::Bytes(v.clone()),
        Param::Date(ms) => Value::Bytes(date_param(*ms).ok_or_else(|| {
            ServerError::other(format!("lith-db: parameter {}: {ms} is not a valid Date", i + 1))
        })?.into_bytes()),
    })).collect::<Result<_>>()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn column(ty: ColumnType, charset: u16) -> Column { Column::new(ty).with_character_set(charset) }

    #[test]
    fn temporal_values_decode_in_both_protocols() {
        use ColumnType::*;
        let dt = column(MYSQL_TYPE_DATETIME, BINARY_CHARSET);
        assert_eq!(cell(&dt, &Value::Date(2026, 1, 2, 3, 4, 5, 678_000)).unwrap(), Cell::Text("2026-01-02T03:04:05.678".into()));
        assert_eq!(cell(&dt, &Value::Date(2026, 1, 2, 3, 4, 5, 0)).unwrap(), Cell::Text("2026-01-02T03:04:05.000".into()));
        let date = column(MYSQL_TYPE_DATE, BINARY_CHARSET);
        assert_eq!(cell(&date, &Value::Date(2026, 1, 2, 0, 0, 0, 0)).unwrap(), Cell::Text("2026-01-02".into()));
        assert_eq!(cell(&date, &Value::Date(0, 0, 0, 0, 0, 0, 0)).unwrap(), Cell::Text("0000-00-00".into()));
        assert_eq!(cell(&dt, &Value::Bytes(b"2026-01-02 03:04:05.678".to_vec())).unwrap(), Cell::Text("2026-01-02 03:04:05.678".into()));
        assert!(cell(&dt, &Value::Date(2026, 1, 2, 25, 0, 0, 0)).is_err());
        let t = column(MYSQL_TYPE_TIME, BINARY_CHARSET);
        for (mi, s, us) in [(60, 0, 0), (0, 60, 0), (0, 0, 1_000_000)] {
            assert!(cell(&t, &Value::Time(false, 0, 0, mi, s, us)).is_err());
        }
        assert_eq!(cell(&t, &Value::Time(true, 1, 2, 3, 4, 5)).unwrap(), Cell::Text("-26:03:04.000005".into()));
        assert_eq!(cell(&t, &Value::Bytes(b"838:59:59".to_vec())).unwrap(), Cell::Text("838:59:59".into()));
        assert_eq!(date_param(1_767_323_045_678.0).unwrap(), "2026-01-02 03:04:05.678");
        assert_eq!(date_param(-1.0).unwrap(), "1969-12-31 23:59:59.999");
    }

    #[test]
    fn strings_numbers_and_json_decode() {
        use ColumnType::*;
        let big = column(MYSQL_TYPE_LONGLONG, BINARY_CHARSET).with_flags(ColumnFlags::UNSIGNED_FLAG);
        assert_eq!(cell(&big, &Value::UInt(u64::MAX)).unwrap(), Cell::Text("18446744073709551615".into()));
        assert_eq!(cell(&big, &Value::UInt(7)).unwrap(), Cell::Int(7));
        assert_eq!(cell(&big, &Value::Bytes(b"18446744073709551615".to_vec())).unwrap(), Cell::Text("18446744073709551615".into()));
        assert_eq!(cell(&column(MYSQL_TYPE_LONGLONG, BINARY_CHARSET), &Value::Int(i64::MIN)).unwrap(), Cell::Int(i64::MIN));
        assert_eq!(cell(&column(MYSQL_TYPE_NEWDECIMAL, BINARY_CHARSET), &Value::Bytes(b"12345.678".to_vec())).unwrap(), Cell::Text("12345.678".into()));
        assert_eq!(cell(&column(MYSQL_TYPE_JSON, BINARY_CHARSET), &Value::Bytes(b"{\"a\": 1}".to_vec())).unwrap(), Cell::Text("{\"a\": 1}".into()));
        assert_eq!(cell(&column(MYSQL_TYPE_BLOB, BINARY_CHARSET), &Value::Bytes(vec![0, 255])).unwrap(), Cell::Blob(vec![0, 255]));
        assert_eq!(cell(&column(MYSQL_TYPE_VAR_STRING, 45), &Value::Bytes("é".as_bytes().to_vec())).unwrap(), Cell::Text("é".into()));
        assert!(cell(&column(MYSQL_TYPE_VAR_STRING, 45), &Value::Bytes(vec![0xff])).is_err());
        assert_eq!(cell(&column(MYSQL_TYPE_DOUBLE, BINARY_CHARSET), &Value::Double(0.5)).unwrap(), Cell::Real(0.5));
        assert_eq!(cell(&column(MYSQL_TYPE_LONG, 45), &Value::NULL).unwrap(), Cell::Null);
    }

    #[test]
    fn every_parameter_binds() {
        let params = [Param::Null, Param::Integer(i64::MIN), Param::Integer(i64::MAX), Param::Real(0.5), Param::Bool(true),
            Param::Text("é".into()), Param::Blob(vec![0, 255]), Param::Date(0.0)];
        let Ok(Params::Positional(values)) = arguments(&params) else { panic!("positional") };
        assert_eq!(values, [Value::NULL, Value::Int(i64::MIN), Value::Int(i64::MAX), Value::Double(0.5), Value::Int(1),
            Value::Bytes("é".as_bytes().to_vec()), Value::Bytes(vec![0, 255]), Value::Bytes(b"1970-01-01 00:00:00.000".to_vec())]);
        assert_eq!(arguments(&[]).unwrap(), Params::Empty);
    }

    #[test]
    fn dates_outside_the_js_range_never_bind() {
        // a NaN Date used to bind as 1970-01-01 00:00:00.000
        for ms in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 8.64e15 + 1.0, 0.5] {
            assert_eq!(date_param(ms), None, "{ms}");
            assert!(arguments(&[Param::Null, Param::Date(ms)]).unwrap_err().message.contains("parameter 2"), "{ms}");
        }
        assert_eq!(date_param(8.64e15).unwrap(), "+275760-09-13 00:00:00.000");
        assert_eq!(date_param(-8.64e15).unwrap(), "-271821-04-20 00:00:00.000");
    }
}
