//! SqlParameters (`bindBatch`), shared by every backend: a single positional parameter set, with
//! one tag per value and one pool section ([`SqlParameters`]; @typelith/db writes it with the generated
//! `writeSqlParameters`). Never consult the live SAB after snapshotting.
//!
//! Integers cross exactly: a safe-integer `number` is INTEGER and a `bigint` is
//! INT64, both as a little-endian i64; a non-integral (or unsafe) `number` is
//! REAL. A `Date` is DATE (epoch milliseconds as f64), so each backend can bind
//! it in its own column representation.
use crate::batch::{BLOB, INT64, INTEGER, NULL, REAL, TEXT};
pub use crate::batch::wire::{BOOL, DATE};
use lith::SharedBytes;

include!("bind_wire.gen.rs");

#[derive(Clone, Debug, PartialEq)]
pub enum Param {
    Null,
    Integer(i64),
    Real(f64),
    Bool(bool),
    Text(String),
    Blob(Vec<u8>),
    /// Epoch milliseconds of a valid JS Date
    Date(f64),
}

#[derive(Debug, PartialEq, Eq)]
pub struct Invalid;

pub fn snapshot(input: &SharedBytes, count: usize) -> Result<Vec<Param>, Invalid> {
    let len = input.len().checked_sub(64).ok_or(Invalid)?;
    let schema = SqlParameters::SCHEMA;
    let bytes = input.snapshot_segment(0, len, schema.magic_word(), schema.version(), &schema.kinds())
        .map_err(|_| Invalid)?;
    parse(&bytes, count)
}

fn parse(bytes: &[u8], count: usize) -> Result<Vec<Param>, Invalid> {
    // SegWire verified all directory bounds, strides and cumulative offsets.
    let packet = SqlParameters::decode(bytes).map_err(|_| Invalid)?;
    let n = packet.value_tags.len();
    if n > count || n != packet.values.len() { return Err(Invalid); }
    let mut values = Vec::with_capacity(n);
    for (i, &tag) in packet.value_tags.iter().enumerate() {
        let data = packet.values.item(i).ok_or(Invalid)?;
        let eight = || -> Result<[u8; 8], Invalid> { data.try_into().map_err(|_| Invalid) };
        values.push(match tag {
            NULL if data.is_empty() => Param::Null,
            INTEGER | INT64 => Param::Integer(i64::from_le_bytes(eight()?)),
            REAL => Param::Real(f64::from_le_bytes(eight()?)),
            BOOL if data.len() == 1 && data[0] <= 1 => Param::Bool(data[0] == 1),
            DATE => match f64::from_le_bytes(eight()?) {
                ms if date_ms(ms).is_some() => Param::Date(ms),
                _ => return Err(Invalid),
            },
            TEXT => Param::Text(std::str::from_utf8(data).map_err(|_| Invalid)?.to_owned()),
            BLOB => Param::Blob(data.to_vec()),
            _ => return Err(Invalid),
        });
    }
    Ok(values)
}

/// The epoch milliseconds of a valid JS Date (integral, within ±8.64e15), or `None`:
/// NaN, an infinity or a fraction never becomes an instant.
pub fn date_ms(ms: f64) -> Option<i64> {
    (ms.is_finite() && ms.fract() == 0.0 && ms.abs() <= 8.64e15).then_some(ms as i64)
}

// ---- civil time (proleptic Gregorian, UTC), for Date parameters ----

const MS_PER_DAY: i64 = 86_400_000;

/// (year, month 1..=12, day 1..=31) of a day count since 1970-01-01 (H. Hinnant's civil_from_days).
pub fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(month <= 2), month, day)
}

/// `Date.prototype.toISOString` of epoch milliseconds (years outside 0..=9999 as ±YYYYYY).
pub fn iso(ms: i64) -> String {
    let (date, time) = (ms.div_euclid(MS_PER_DAY), ms.rem_euclid(MS_PER_DAY));
    format!("{}T{}Z", date_text(date), time_text(time * 1000, 3))
}

/// `YYYY-MM-DD` of a day count since the epoch (ISO 8601 extended years outside 0..=9999).
pub fn date_text(days: i64) -> String {
    let (y, m, d) = civil(days);
    let year = if (0..=9999).contains(&y) { format!("{y:04}") } else if y < 0 { format!("-{:06}", -y) } else { format!("+{y:06}") };
    format!("{year}-{m:02}-{d:02}")
}

/// `HH:MM:SS.fff` of microseconds into the day, with at least `digits` (3 or 6) fraction digits;
/// six when the microseconds are not whole milliseconds.
pub fn time_text(micros: i64, digits: usize) -> String {
    let sign = if micros < 0 { "-" } else { "" };
    let micros = micros.unsigned_abs();
    let (s, us) = (micros / 1_000_000, micros % 1_000_000);
    let fraction = if digits == 6 || us % 1000 != 0 { format!("{us:06}") } else { format!("{:03}", us / 1000) };
    format!("{sign}{:02}:{:02}:{:02}.{fraction}", s / 3600, s / 60 % 60, s % 60)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lith::sab::BytePool;

    fn segment(tags: &[u8], parts: &[&[u8]]) -> Vec<u8> {
        // One SqlParameters packet (without the 64-byte control line).
        let mut values = BytePool::default();
        for p in parts { values.push(p); }
        SqlParameters { value_tags: tags.to_vec(), values }.encode().unwrap()
    }

    /// The packet @typelith/db's generated writer produced (packages/db/test/segment.test.mjs checks it writes exactly
    /// these bytes): the Rust reader must take TS's output.
    #[test]
    fn reads_the_typescript_writer_fixture() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../packages/db/test/fixtures/sql-parameters.bin");
        let bytes = std::fs::read(path).unwrap();
        assert_eq!(u32::from_le_bytes(bytes[0..4].try_into().unwrap()), 2, "the writer leaves the slot READY");
        let parsed = parse(&bytes[64..], 8).unwrap();
        assert_eq!(SqlParameters::decode(&bytes[64..]).unwrap().encode().unwrap(), bytes[64..], "decode / encode round trip");
        assert_eq!(parsed, vec![
            Param::Null, Param::Integer(-(1 << 53) + 1), Param::Integer(i64::MIN), Param::Real(1.5),
            Param::Bool(true), Param::Text("中文 😀".into()), Param::Date(86_400_000.0), Param::Blob(vec![0, 255]),
        ]);
    }

    #[test]
    fn integers_bind_exactly() {
        let values = [i64::MIN, -(1 << 53), -9_007_199_254_740_991, 0, 9_007_199_254_740_991, 1 << 53, i64::MAX];
        let bytes: Vec<[u8; 8]> = values.iter().map(|v| v.to_le_bytes()).collect();
        let parts: Vec<&[u8]> = bytes.iter().map(|b| &b[..]).collect();
        let tags = [INT64, INT64, INTEGER, INTEGER, INTEGER, INT64, INT64];
        let parsed = parse(&segment(&tags, &parts), 7).unwrap();
        assert_eq!(parsed, values.iter().map(|v| Param::Integer(*v)).collect::<Vec<_>>());
    }

    #[test]
    fn malformed_parameters_are_rejected() {
        assert_eq!(parse(&segment(&[INTEGER], &[&[1, 2, 3]]), 1), Err(Invalid));
        assert_eq!(parse(&segment(&[BOOL], &[&[2]]), 1), Err(Invalid));
        assert_eq!(parse(&segment(&[DATE], &[&f64::NAN.to_le_bytes()]), 1), Err(Invalid));
        assert_eq!(parse(&segment(&[NULL], &[&[0]]), 1), Err(Invalid));
        assert_eq!(parse(&segment(&[9], &[&[]]), 1), Err(Invalid));
        assert_eq!(parse(&segment(&[NULL, NULL], &[&[], &[]]), 1), Err(Invalid), "more values than placeholders");
        let ok = parse(&segment(&[BOOL, DATE, TEXT], &[&[1], &0f64.to_le_bytes(), "é".as_bytes()]), 3).unwrap();
        assert_eq!(ok, vec![Param::Bool(true), Param::Date(0.0), Param::Text("é".into())]);
    }

    /// Days since 1970-01-01 of a civil date.
    fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
        let y = if month <= 2 { year - 1 } else { year };
        let era = y.div_euclid(400);
        let yoe = y.rem_euclid(400);
        let m = i64::from(month);
        let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(day) - 1;
        let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        era * 146_097 + doe - 719_468
    }
    #[test]
    fn civil_time_matches_js() {
        assert_eq!(iso(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso(1_767_323_045_678), "2026-01-02T03:04:05.678Z");
        assert_eq!(iso(-1), "1969-12-31T23:59:59.999Z");
        assert_eq!(iso(-62_198_755_200_000), "-000001-01-01T00:00:00.000Z");
        assert_eq!(iso(253_402_300_800_000), "+010000-01-01T00:00:00.000Z");
        assert_eq!(iso(951_782_400_000), "2000-02-29T00:00:00.000Z");
        for days in [-800_000, -1, 0, 10_957, 2_932_896] {
            let (y, m, d) = civil(days);
            assert_eq!(days_from_civil(y, m, d), days);
        }
        assert_eq!(time_text(3_723_000_123, 3), "01:02:03.000123");
        assert_eq!(time_text(3_723_004_000, 3), "01:02:03.004");
    }
}

#[test]
fn regression_signed_time() {
    assert_eq!(time_text(-1, 3), "-00:00:00.000001");
    assert_eq!(time_text(i64::MIN, 6), "-2562047788:00:54.775808");
}
