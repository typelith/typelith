//! PostgreSQL cells and parameters on tokio-postgres. Every statement runs on
//! the extended protocol with binary results, and each column is decoded from
//! its own wire format by OID (postgres-types' typed `FromSql` would reject
//! the columns it has no Rust type for, such as NUMERIC); parameters are
//! encoded in the binary form of the type the server inferred for them.
use super::error::{Result, ServerError};
use super::Cell;
use crate::bind::{self, Param};
use bytes::BytesMut;
use postgres_types::{Format, FromSql, IsNull, Kind, ToSql, Type};
use tokio_postgres::Row;

// Built-in type OIDs (pg_type.dat)
const BOOL: u32 = 16;
const BYTEA: u32 = 17;
const CHAR: u32 = 18;
const NAME: u32 = 19;
const INT8: u32 = 20;
const INT2: u32 = 21;
const INT4: u32 = 23;
const TEXT: u32 = 25;
const OID: u32 = 26;
const JSON: u32 = 114;
const FLOAT4: u32 = 700;
const FLOAT8: u32 = 701;
const UNKNOWN: u32 = 705;
const BPCHAR: u32 = 1042;
const VARCHAR: u32 = 1043;
const DATE: u32 = 1082;
const TIME: u32 = 1083;
const TIMESTAMP: u32 = 1114;
const TIMESTAMPTZ: u32 = 1184;
const NUMERIC: u32 = 1700;
const UUID: u32 = 2950;
const JSONB: u32 = 3802;

/// Microseconds / days between 1970-01-01 and PostgreSQL's epoch 2000-01-01.
const EPOCH_DAYS: i64 = 10_957;
const EPOCH_MICROS: i64 = EPOCH_DAYS * 86_400_000_000;

/// The type's OID, a domain's as that of the type it is made of.
fn oid(ty: &Type) -> u32 {
    match ty.kind() {
        Kind::Domain(base) => oid(base),
        _ => ty.oid(),
    }
}

/// A date or time column reads as text; that text binds back in PostgreSQL's text format, for the server to parse.
fn sent_as_text(ty: &Type, p: &Param) -> bool {
    matches!(oid(ty), DATE | TIMESTAMP | TIMESTAMPTZ) && matches!(p, Param::Text(_))
}

/// The type's SQL name for messages: the built-ins by OID (also when only
/// declared by OID), anything else as the server resolved it.
fn type_name(ty: &Type) -> String {
    match oid(ty) {
        BOOL => "BOOL", BYTEA => "BYTEA", CHAR => "\"CHAR\"", NAME => "NAME", INT8 => "INT8", INT2 => "INT2",
        INT4 => "INT4", TEXT => "TEXT", OID => "OID", JSON => "JSON", FLOAT4 => "FLOAT4", FLOAT8 => "FLOAT8",
        UNKNOWN => "UNKNOWN", BPCHAR => "BPCHAR", VARCHAR => "VARCHAR", DATE => "DATE", TIME => "TIME",
        TIMESTAMP => "TIMESTAMP", TIMESTAMPTZ => "TIMESTAMPTZ", NUMERIC => "NUMERIC", UUID => "UUID", JSONB => "JSONB",
        // other built-ins upper-cased like the ones above; user types (enums, domains) as named
        _ if Type::from_oid(ty.oid()).is_some() => return ty.name().to_ascii_uppercase(),
        _ => return ty.name().to_owned(),
    }.into()
}

/// A type whose binary form is its UTF-8 text (enums, citext, and the text family).
fn textual(ty: &Type) -> bool {
    matches!(oid(ty), TEXT | VARCHAR | BPCHAR | NAME | CHAR | UNKNOWN)
        || matches!(ty.kind(), Kind::Enum(_))
        || ty.name().eq_ignore_ascii_case("citext")
}

fn unsupported(ty: &Type) -> ServerError {
    ServerError::other(format!("lith-db: PostgreSQL column type {} is not supported", type_name(ty)))
}

fn bad(ty: &Type) -> ServerError {
    ServerError::other(format!("lith-db: malformed PostgreSQL {} value", type_name(ty)))
}

fn be<const N: usize>(bytes: &[u8], ty: &Type) -> Result<[u8; N]> {
    bytes.try_into().map_err(|_| bad(ty))
}

/// The raw binary value of any column, decoded by [`binary`].
struct Raw<'a>(Option<&'a [u8]>);

impl<'a> FromSql<'a> for Raw<'a> {
    fn from_sql(_: &Type, raw: &'a [u8]) -> std::result::Result<Self, Box<dyn std::error::Error + Sync + Send>> { Ok(Raw(Some(raw))) }
    fn from_sql_null(_: &Type) -> std::result::Result<Self, Box<dyn std::error::Error + Sync + Send>> { Ok(Raw(None)) }
    fn accepts(_: &Type) -> bool { true }
}

pub(super) fn decode_row(row: &Row) -> Result<Vec<Cell>> {
    row.columns().iter().enumerate().map(|(i, column)| {
        match row.try_get::<_, Raw<'_>>(i)?.0 {
            None => Ok(Cell::Null),
            Some(b) => binary(column.type_(), b),
        }
    }).collect()
}

/// A binary-format cell.
pub(super) fn binary(ty: &Type, b: &[u8]) -> Result<Cell> {
    Ok(match oid(ty) {
        BOOL => Cell::Int(i64::from(be::<1>(b, ty)?[0] != 0)),
        INT2 => Cell::Int(i16::from_be_bytes(be(b, ty)?).into()),
        INT4 => Cell::Int(i32::from_be_bytes(be(b, ty)?).into()),
        INT8 => Cell::Int(i64::from_be_bytes(be(b, ty)?)),
        OID => Cell::Int(u32::from_be_bytes(be(b, ty)?).into()),
        FLOAT4 => Cell::Real(f32::from_be_bytes(be(b, ty)?).into()),
        FLOAT8 => Cell::Real(f64::from_be_bytes(be(b, ty)?)),
        BYTEA => Cell::Blob(b.to_vec()),
        JSON => Cell::Text(utf8(b, ty)?),
        JSONB => match b.split_first() {
            Some((1, json)) => Cell::Text(utf8(json, ty)?),
            _ => return Err(bad(ty)),
        },
        UUID => Cell::Text(uuid_text(&be::<16>(b, ty)?)),
        NUMERIC => Cell::Text(numeric_text(b).ok_or_else(|| bad(ty))?),
        TIMESTAMPTZ => Cell::Text(timestamp_text(i64::from_be_bytes(be(b, ty)?), true)),
        TIMESTAMP => Cell::Text(timestamp_text(i64::from_be_bytes(be(b, ty)?), false)),
        DATE => Cell::Text(match i32::from_be_bytes(be(b, ty)?) {
            i32::MAX => "infinity".into(),
            i32::MIN => "-infinity".into(),
            d => bind::date_text(i64::from(d) + EPOCH_DAYS),
        }),
        TIME => Cell::Text(bind::time_text(i64::from_be_bytes(be(b, ty)?), 0).trim_end_matches(".000").into()),
        _ if textual(ty) => Cell::Text(utf8(b, ty)?),
        _ => return Err(unsupported(ty)),
    })
}

fn utf8(b: &[u8], ty: &Type) -> Result<String> {
    String::from_utf8(b.to_vec()).map_err(|_| bad(ty))
}

/// ISO 8601 of PostgreSQL microseconds since 2000-01-01: `Z` for TIMESTAMPTZ (UTC on the wire),
/// none for TIMESTAMP (wall clock, which @typelith/db reads as UTC). Six fraction digits only when needed.
pub(super) fn timestamp_text(micros: i64, zoned: bool) -> String {
    match micros {
        i64::MAX => return "infinity".into(),
        i64::MIN => return "-infinity".into(),
        _ => {}
    }
    let micros = i128::from(micros) + i128::from(EPOCH_MICROS);
    let day = micros.div_euclid(86_400_000_000) as i64;
    let time = micros.rem_euclid(86_400_000_000) as i64;
    format!("{}T{}{}", bind::date_text(day), bind::time_text(time, 3), if zoned { "Z" } else { "" })
}

pub(super) fn uuid_text(b: &[u8; 16]) -> String {
    uuid::Uuid::from_bytes(*b).to_string()
}

fn uuid_bytes(s: &str) -> Option<[u8; 16]> {
    let s = s.strip_prefix('{').and_then(|s| s.strip_suffix('}')).unwrap_or(s);
    if !matches!(s.len(), 32 | 36) { return None; }
    uuid::Uuid::try_parse(s).ok().map(uuid::Uuid::into_bytes)
}

// NUMERIC binary: ndigits i16, weight i16, sign u16, dscale u16, then base-10000 digits
// (value = Σ digit[i] · 10000^(weight − i)).
const NUMERIC_NEG: u16 = 0x4000;
const NUMERIC_NAN: u16 = 0xC000;
const NUMERIC_PINF: u16 = 0xD000;
const NUMERIC_NINF: u16 = 0xF000;

/// Exact decimal text of a binary NUMERIC.
pub(super) fn numeric_text(b: &[u8]) -> Option<String> {
    let word = |i: usize| -> Option<u16> { Some(u16::from_be_bytes(b.get(i..i + 2)?.try_into().ok()?)) };
    let (n, weight, sign, scale) = (word(0)? as usize, word(2)? as i16 as i64, word(4)?, word(6)? as usize);
    if b.len() != 8 + 2 * n { return None; }
    match sign {
        NUMERIC_NAN => return Some("NaN".into()),
        NUMERIC_PINF => return Some("Infinity".into()),
        NUMERIC_NINF => return Some("-Infinity".into()),
        0 | NUMERIC_NEG => {}
        _ => return None,
    }
    let digit = |i: i64| -> Option<u16> {
        if i < 0 || i as usize >= n { Some(0) } else { word(8 + 2 * i as usize).filter(|d| *d < 10_000) }
    };
    let mut out = String::new();
    if sign == NUMERIC_NEG { out.push('-'); }
    if weight < 0 {
        out.push('0');
    } else {
        out.push_str(&digit(0)?.to_string());
        for i in 1..=weight { out.push_str(&format!("{:04}", digit(i)?)); }
    }
    if scale > 0 {
        out.push('.');
        let mut fraction = String::new();
        let mut i = weight + 1;
        while fraction.len() < scale {
            fraction.push_str(&format!("{:04}", digit(i)?));
            i += 1;
        }
        fraction.truncate(scale);
        out.push_str(&fraction);
    }
    Some(out)
}

/// Binary NUMERIC of a decimal literal (`-12.50`, `1e-3`, `NaN`, `Infinity`).
pub(super) fn numeric_bytes(s: &str) -> Option<Vec<u8>> {
    let header = |n: u16, weight: i16, sign: u16, scale: u16| -> Vec<u8> {
        [n.to_be_bytes(), weight.to_be_bytes(), sign.to_be_bytes(), scale.to_be_bytes()].concat()
    };
    let s = s.trim();
    match s {
        "NaN" => return Some(header(0, 0, NUMERIC_NAN, 0)),
        "Infinity" | "+Infinity" => return Some(header(0, 0, NUMERIC_PINF, 0)),
        "-Infinity" => return Some(header(0, 0, NUMERIC_NINF, 0)),
        _ => {}
    }
    let (negative, s) = match s.as_bytes().first()? {
        b'-' => (true, &s[1..]),
        b'+' => (false, &s[1..]),
        _ => (false, s),
    };
    let (mantissa, exponent) = match s.find(['e', 'E']) {
        Some(at) => (&s[..at], s[at + 1..].parse::<i32>().ok()?),
        None => (s, 0),
    };
    let (int, frac) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if int.is_empty() && frac.is_empty() || !int.bytes().chain(frac.bytes()).all(|c| c.is_ascii_digit()) { return None; }
    if exponent.unsigned_abs() > 100_000 { return None; }
    // digits with the decimal point after `point` of them
    let mut digits: String = format!("{int}{frac}");
    let mut point = int.len() as i64 + i64::from(exponent);
    let scale = (frac.len() as i64 - i64::from(exponent)).max(0);
    // NUMERIC's own limit on the display scale
    if scale > 16_383 { return None; }
    let scale = scale as u16;
    if point < 0 { digits.insert_str(0, &"0".repeat((-point) as usize)); point = 0; }
    if point as usize > digits.len() { digits.push_str(&"0".repeat(point as usize - digits.len())); }
    let (int, frac) = digits.split_at(point as usize);
    let lead = (4 - int.len() % 4) % 4;
    let int = format!("{}{int}", "0".repeat(lead));
    let frac = format!("{frac}{}", "0".repeat((4 - frac.len() % 4) % 4));
    let mut groups: Vec<u16> = int.as_bytes().chunks(4).chain(frac.as_bytes().chunks(4))
        .map(|g| std::str::from_utf8(g).unwrap().parse().unwrap()).collect();
    let mut weight = (int.len() / 4) as i64 - 1;
    while groups.first() == Some(&0) { groups.remove(0); weight -= 1; }
    while groups.last() == Some(&0) { groups.pop(); }
    if groups.is_empty() { return Some(header(0, 0, 0, scale)); }
    let mut out = header(u16::try_from(groups.len()).ok()?, i16::try_from(weight).ok()?, if negative { NUMERIC_NEG } else { 0 }, scale);
    for g in groups { out.extend_from_slice(&g.to_be_bytes()); }
    Some(out)
}

/// A parameter already in the binary form of `ty`, the type it is declared as on the wire.
#[derive(Debug)]
pub(super) struct Typed {
    pub(super) ty: Type,
    bytes: Option<Vec<u8>>,
    text: bool,
}

impl ToSql for Typed {
    fn encode_format(&self, _: &Type) -> Format {
        if self.text { Format::Text } else { Format::Binary }
    }
    fn to_sql(&self, _: &Type, out: &mut BytesMut) -> std::result::Result<IsNull, Box<dyn std::error::Error + Sync + Send>> {
        match &self.bytes {
            Some(bytes) => { out.extend_from_slice(bytes); Ok(IsNull::No) }
            None => Ok(IsNull::Yes),
        }
    }
    fn accepts(_: &Type) -> bool { true }
    postgres_types::to_sql_checked!();
}

pub(super) fn matches(args: &[Typed], types: &[Type]) -> bool {
    args.iter().map(|a| &a.ty).eq(types)
}

/// The parameters with their wire types, as `query_typed_raw` / `execute_typed` take them.
pub(super) fn wire(args: &[Typed]) -> impl ExactSizeIterator<Item = (&(dyn ToSql + Sync), Type)> {
    args.iter().map(|t| (t as &(dyn ToSql + Sync), t.ty.clone()))
}

fn natural_typed(index: usize, p: &Param) -> Result<Typed> {
    let (oid, bytes) = natural(index, p)?;
    Ok(Typed { ty: Type::from_oid(oid).expect("a built-in type"), bytes, text: false })
}

fn mismatch(index: usize, ty: &Type, what: &str) -> ServerError {
    ServerError::other(format!("lith-db: parameter ${}: cannot bind {what} to {}", index + 1, type_name(ty)))
}

/// [-2^63, 2^63) as f64: every integral f64 in it converts to i64 exactly (`as` would saturate outside).
const I64_RANGE: std::ops::Range<f64> = -9_223_372_036_854_775_808.0..9_223_372_036_854_775_808.0;

fn integer(index: usize, ty: &Type, p: &Param) -> Result<i64> {
    match *p {
        Param::Integer(v) => Ok(v),
        Param::Bool(v) => Ok(i64::from(v)),
        Param::Real(v) if v.fract() == 0.0 && I64_RANGE.contains(&v) => Ok(v as i64),
        Param::Real(v) if v.fract() == 0.0 => Err(ServerError::other(format!(
            "lith-db: parameter ${}: {v} is out of range for {}", index + 1, type_name(ty)))),
        _ => Err(mismatch(index, ty, "a non-integer")),
    }
}

/// The natural PostgreSQL type of a value whose parameter type is unknown or unrelated.
fn natural(index: usize, p: &Param) -> Result<(u32, Option<Vec<u8>>)> {
    Ok(match p {
        Param::Null => (TEXT, None),
        Param::Integer(v) => (INT8, Some(v.to_be_bytes().to_vec())),
        Param::Real(v) => (FLOAT8, Some(v.to_be_bytes().to_vec())),
        Param::Bool(v) => (BOOL, Some(vec![u8::from(*v)])),
        Param::Text(v) => (TEXT, Some(v.as_bytes().to_vec())),
        Param::Blob(v) => (BYTEA, Some(v.clone())),
        Param::Date(ms) => (TIMESTAMPTZ, Some(date_micros(index, *ms)?.to_be_bytes().to_vec())),
    })
}

/// Epoch milliseconds of a Date as PostgreSQL microseconds since 2000-01-01; NaN, an infinity, a fraction
/// or an instant outside the JS Date range is an error (`as i64` would bind 1970-01-01 or a saturated value).
fn date_ms(index: usize, ms: f64) -> Result<i64> {
    bind::date_ms(ms).ok_or_else(|| ServerError::other(format!("lith-db: parameter ${}: {ms} is not a valid Date", index + 1)))
}

fn date_micros(index: usize, ms: f64) -> Result<i64> { Ok(date_ms(index, ms)? * 1000 - EPOCH_MICROS) }

/// Microseconds into the day of `HH:MM:SS[.f…]` (up to six fraction digits; `24:00:00` is the end of the
/// day, as PostgreSQL allows): the text a TIME cell decodes to.
fn time_micros(s: &str) -> Option<i64> {
    let (clock, fraction) = s.split_once('.').map_or((s, None), |(c, f)| (c, Some(f)));
    let b = clock.as_bytes();
    if b.len() != 8 || b[2] != b':' || b[5] != b':' { return None; }
    let two = |at: usize| -> Option<i64> {
        let d = &b[at..at + 2];
        d.iter().all(u8::is_ascii_digit).then(|| i64::from(d[0] - b'0') * 10 + i64::from(d[1] - b'0'))
    };
    let (h, m, sec) = (two(0)?, two(3)?, two(6)?);
    let us = match fraction {
        None => 0,
        Some(f) if (1..=6).contains(&f.len()) && f.bytes().all(|c| c.is_ascii_digit()) => {
            f.parse::<i64>().ok()? * 10i64.pow(6 - f.len() as u32)
        }
        Some(_) => return None,
    };
    if m > 59 || sec > 59 { return None; }
    let micros = ((h * 60 + m) * 60 + sec) * 1_000_000 + us;
    (micros <= 86_400_000_000).then_some(micros)
}

/// The binary form of `p` for parameter `index` of type `ty` (`Some(None)` is a typed NULL);
/// `None` when the pairing has no representation in that type.
pub(super) fn encode(index: usize, ty: &Type, p: &Param) -> Result<Option<Option<Vec<u8>>>> {
    if *p == Param::Null { return Ok(Some(None)); }
    let range = |v: i64, min: i64, max: i64| if (min..=max).contains(&v) { Ok(v) } else {
        Err(ServerError::other(format!("lith-db: parameter ${}: {v} is out of range for {}", index + 1, type_name(ty))))
    };
    Ok(Some(Some(match (oid(ty), p) {
        (BOOL, Param::Bool(v)) => vec![u8::from(*v)],
        (BOOL, Param::Integer(v @ (0 | 1))) => vec![*v as u8],
        (INT2, p) => (range(integer(index, ty, p)?, i16::MIN.into(), i16::MAX.into())? as i16).to_be_bytes().to_vec(),
        (INT4, p) => (range(integer(index, ty, p)?, i32::MIN.into(), i32::MAX.into())? as i32).to_be_bytes().to_vec(),
        (INT8, p) => integer(index, ty, p)?.to_be_bytes().to_vec(),
        (OID, p) => (range(integer(index, ty, p)?, 0, u32::MAX.into())? as u32).to_be_bytes().to_vec(),
        (FLOAT4, Param::Integer(v)) => (*v as f32).to_be_bytes().to_vec(),
        (FLOAT4, Param::Real(v)) => (*v as f32).to_be_bytes().to_vec(),
        (FLOAT8, Param::Integer(v)) => (*v as f64).to_be_bytes().to_vec(),
        (FLOAT8, Param::Real(v)) => v.to_be_bytes().to_vec(),
        (NUMERIC, Param::Integer(v)) => numeric_bytes(&v.to_string()).unwrap(),
        (NUMERIC, Param::Real(v)) => numeric_bytes(&if v.is_nan() { "NaN".into() } else if v.is_infinite() {
            if *v > 0.0 { "Infinity".into() } else { "-Infinity".into() } } else { v.to_string() }).unwrap(),
        (NUMERIC, Param::Text(s)) => numeric_bytes(s).ok_or_else(|| mismatch(index, ty, "a malformed decimal"))?,
        (UUID, Param::Text(s)) => uuid_bytes(s).ok_or_else(|| mismatch(index, ty, "a malformed UUID"))?.to_vec(),
        (JSON, Param::Text(s)) => s.as_bytes().to_vec(),
        (JSONB, Param::Text(s)) => [&[1u8][..], s.as_bytes()].concat(),
        (TIMESTAMPTZ | TIMESTAMP, Param::Date(ms)) => date_micros(index, *ms)?.to_be_bytes().to_vec(),
        (DATE, Param::Date(ms)) => {
            // within ±8.64e15 ms the day count fits i32
            let days = date_ms(index, *ms)?.div_euclid(86_400_000) - EPOCH_DAYS;
            (days as i32).to_be_bytes().to_vec()
        }
        (TIME, Param::Text(s)) => time_micros(s).ok_or_else(|| mismatch(index, ty, "a malformed time"))?.to_be_bytes().to_vec(),
        (BYTEA, Param::Blob(b)) => b.clone(),
        (_, Param::Text(s)) if sent_as_text(ty, p) => s.as_bytes().to_vec(),
        (_, Param::Text(s)) if textual(ty) => s.as_bytes().to_vec(),
        _ => return Ok(None),
    })))
}

/// Arguments for a statement whose parameter types the server described (`types`; empty when it was not).
pub(super) fn arguments(params: &[Param], types: &[Type]) -> Result<Vec<Typed>> {
    params.iter().enumerate().map(|(i, p)| Ok(match types.get(i) {
        Some(ty) => match encode(i, ty, p)? {
            Some(bytes) => Typed { ty: ty.clone(), bytes, text: sent_as_text(ty, p) },
            // No representation for this pairing: send the value's own type, so the server
            // reports the mismatch with its SQLSTATE instead of reading misencoded bytes.
            None => natural_typed(i, p)?,
        },
        None => natural_typed(i, p)?,
    })).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn ty(oid: u32) -> Type { Type::from_oid(oid).unwrap() }

    #[test]
    fn the_text_of_a_date_cell_binds_back_as_text() {
        for (oid, text) in [(DATE, "1999-12-31"), (TIMESTAMP, "2000-01-01T00:00:00.000123"), (TIMESTAMPTZ, "2026-01-02T03:04:05.678Z")] {
            let args = arguments(&[Param::Text(text.into())], &[ty(oid)]).unwrap();
            assert!(matches(&args, &[ty(oid)]) && matches!(args[0].encode_format(&ty(oid)), Format::Text), "{text}");
        }
        let args = arguments(&[Param::Text("x".into())], &[ty(TEXT)]).unwrap();
        assert!(matches!(args[0].encode_format(&ty(TEXT)), Format::Binary));
    }

    #[test]
    fn migrations_table_columns_decode() {
        // applied_at TIMESTAMPTZ DEFAULT now(): 2026-01-02 03:04:05.678 UTC
        let micros = (1_767_323_045_678i64 * 1000 - EPOCH_MICROS).to_be_bytes();
        assert_eq!(binary(&ty(TIMESTAMPTZ), &micros).unwrap(), Cell::Text("2026-01-02T03:04:05.678Z".into()));
        assert_eq!(binary(&ty(TIMESTAMP), &(123i64).to_be_bytes()).unwrap(), Cell::Text("2000-01-01T00:00:00.000123".into()));
        assert_eq!(binary(&ty(TIMESTAMPTZ), &i64::MAX.to_be_bytes()).unwrap(), Cell::Text("infinity".into()));
        assert_eq!(binary(&ty(DATE), &(-1i32).to_be_bytes()).unwrap(), Cell::Text("1999-12-31".into()));
        assert_eq!(binary(&ty(INT8), &i64::MIN.to_be_bytes()).unwrap(), Cell::Int(i64::MIN));
        assert_eq!(binary(&ty(TEXT), b"0001_init").unwrap(), Cell::Text("0001_init".into()));
        assert_eq!(binary(&ty(TIME), &(3_723_000_000i64).to_be_bytes()).unwrap(), Cell::Text("01:02:03".into()));
        assert!(binary(&ty(INT4), &[0, 1]).is_err(), "a short value is malformed, not padded");
        // a type the server resolved (INTERVAL) that has no cell representation
        assert!(binary(&Type::INTERVAL, &[0; 16]).unwrap_err().message.contains("INTERVAL"));
    }

    #[test]
    fn uuid_json_numeric_decode() {
        let id = [0x55, 0x0e, 0x84, 0x00, 0xe2, 0x9b, 0x41, 0xd4, 0xa7, 0x16, 0x44, 0x66, 0x55, 0x44, 0x00, 0x00];
        assert_eq!(binary(&ty(UUID), &id).unwrap(), Cell::Text("550e8400-e29b-41d4-a716-446655440000".into()));
        assert_eq!(uuid_bytes("550E8400-E29B-41D4-A716-446655440000"), Some(id));
        assert_eq!(uuid_bytes("{550e8400e29b41d4a716446655440000}"), Some(id));
        assert_eq!(uuid_bytes("550e8400"), None);
        assert_eq!(uuid_bytes("550e840-0e29b-41d4-a716-446655440000"), None);
        assert_eq!(binary(&ty(JSONB), b"\x01{\"a\":1}").unwrap(), Cell::Text("{\"a\":1}".into()));
        assert!(binary(&ty(JSONB), b"\x02{}").is_err());
        assert_eq!(binary(&ty(JSON), b"[1, 2]").unwrap(), Cell::Text("[1, 2]".into()));
        for s in ["0", "1", "-1", "12345.6789", "0.0001", "-0.00012", "10000", "123456789012345678901234567890.5",
                  "0.50", "1.000", "NaN", "Infinity", "-Infinity", "9999.9999", "100000000"] {
            let b = numeric_bytes(s).unwrap();
            assert_eq!(numeric_text(&b).as_deref(), Some(s), "{s}");
        }
        assert_eq!(numeric_text(&numeric_bytes("1e3").unwrap()).as_deref(), Some("1000"));
        assert_eq!(numeric_text(&numeric_bytes("1.5e-3").unwrap()).as_deref(), Some("0.0015"));
        assert_eq!(numeric_text(&numeric_bytes("+007.10").unwrap()).as_deref(), Some("7.10"));
        // the server's own encoding of 12345.678 (ndigits 3, weight 1, dscale 3: 1 2345 6780)
        let server = [0, 3, 0, 1, 0, 0, 0, 3, 0, 1, 0x09, 0x29, 0x1a, 0x7c];
        assert_eq!(numeric_text(&server).as_deref(), Some("12345.678"));
        assert_eq!(numeric_bytes("12345.678").unwrap(), server);
        for bad in ["", "-", "1.2.3", "abc", "1e", "--1"] { assert_eq!(numeric_bytes(bad), None, "{bad}"); }
        let huge_groups = format!("{}.{}", "1".repeat(250_000), "1".repeat(16_000));
        assert_eq!(numeric_bytes(&huge_groups), None, "ndigits > u16::MAX must return None rather than truncate");
    }

    #[test]
    fn parameters_follow_the_described_types() {
        let i = Param::Integer(1 << 53);
        let some = |b: Vec<u8>| Some(Some(b));
        assert_eq!(encode(0, &ty(INT8), &i).unwrap(), some((1i64 << 53).to_be_bytes().to_vec()));
        assert_eq!(encode(0, &ty(INT8), &Param::Integer(i64::MIN)).unwrap(), some(i64::MIN.to_be_bytes().to_vec()));
        assert!(encode(0, &ty(INT4), &i).unwrap_err().message.contains("out of range"));
        assert_eq!(encode(0, &ty(INT2), &Param::Integer(-2)).unwrap(), some((-2i16).to_be_bytes().to_vec()));
        assert_eq!(encode(0, &ty(NUMERIC), &Param::Integer(i64::MAX)).unwrap(), some(numeric_bytes("9223372036854775807").unwrap()));
        assert_eq!(encode(0, &ty(NUMERIC), &Param::Real(0.1)).unwrap(), some(numeric_bytes("0.1").unwrap()));
        assert_eq!(encode(0, &ty(JSONB), &Param::Text("{}".into())).unwrap(), some(b"\x01{}".to_vec()));
        let at = 1_767_323_045_678f64;
        assert_eq!(encode(0, &ty(TIMESTAMPTZ), &Param::Date(at)).unwrap(),
            some((1_767_323_045_678i64 * 1000 - EPOCH_MICROS).to_be_bytes().to_vec()));
        assert_eq!(encode(0, &ty(DATE), &Param::Date(-1.0)).unwrap(), some((-EPOCH_DAYS as i32 - 1).to_be_bytes().to_vec()));
        assert_eq!(encode(0, &ty(TIMESTAMPTZ), &Param::Null).unwrap(), Some(None), "a typed NULL");
        assert_eq!(encode(0, &ty(UUID), &Param::Blob(vec![1])).unwrap(), None, "no UUID form of a blob");
        assert!(encode(1, &ty(UUID), &Param::Text("x".into())).unwrap_err().message.contains("$2"));
        // round trip through the decoder
        let micros = encode(0, &ty(TIMESTAMPTZ), &Param::Date(at)).unwrap().unwrap().unwrap();
        assert_eq!(binary(&ty(TIMESTAMPTZ), &micros).unwrap(), Cell::Text("2026-01-02T03:04:05.678Z".into()));
        // an unrelated pairing falls back to the value's own type and lets the server report it
        assert!(arguments(&[Param::Blob(vec![1])], &[ty(UUID)]).is_ok());
        assert!(arguments(&[Param::Text("x".into())], &[ty(UUID)]).is_err());
    }

    #[test]
    fn integral_reals_bind_within_the_exact_int64_range() {
        // [2^63, 9.3e18) used to saturate to i64::MAX instead of failing
        let int8 = |v: f64| encode(0, &ty(INT8), &Param::Real(v));
        assert_eq!(int8(-9_223_372_036_854_775_808.0).unwrap(), Some(Some(i64::MIN.to_be_bytes().to_vec())));
        assert_eq!(int8(9_223_372_036_854_774_784.0).unwrap(), Some(Some(9_223_372_036_854_774_784i64.to_be_bytes().to_vec())),
            "the largest f64 below 2^63");
        for v in [9_223_372_036_854_775_808.0, 9.25e18, -9_223_372_036_854_777_856.0, 1e300] {
            assert!(int8(v).unwrap_err().message.contains("out of range for INT8"), "{v}");
        }
        for v in [f64::INFINITY, f64::NEG_INFINITY, f64::NAN, 0.5] {
            assert!(int8(v).unwrap_err().message.contains("non-integer"), "{v}");
        }
        assert!(encode(0, &ty(INT4), &Param::Real(9.25e18)).unwrap_err().message.contains("out of range for INT4"));
        assert!(encode(0, &ty(INT4), &Param::Real(4_294_967_296.0)).unwrap_err().message.contains("out of range for INT4"));
    }

    #[test]
    fn dates_outside_the_js_range_never_bind() {
        // a NaN or out-of-range Date used to become 1970-01-01 (or a saturated instant)
        for ms in [f64::NAN, f64::INFINITY, 8.64e15 + 1.0, 1e300, 0.5] {
            for t in [TIMESTAMPTZ, TIMESTAMP, DATE] {
                assert!(encode(0, &ty(t), &Param::Date(ms)).is_err(), "{ms} as {t}");
            }
            assert!(arguments(&[Param::Date(ms)], &[]).is_err(), "{ms} untyped");
        }
        assert_eq!(encode(0, &ty(TIMESTAMPTZ), &Param::Date(-8.64e15)).unwrap(),
            Some(Some((-8_640_000_000_000_000_000i64 - EPOCH_MICROS).to_be_bytes().to_vec())));
    }

    #[test]
    fn time_parameters_bind_from_the_text_time_cells_decode_to() {
        // TIME parameters fell back to TEXT, which the server rejects (time = text)
        let time = |s: &str| encode(0, &ty(TIME), &Param::Text(s.into()));
        let micros = |v: i64| Some(Some(v.to_be_bytes().to_vec()));
        assert_eq!(time("01:02:03").unwrap(), micros(3_723_000_000));
        assert_eq!(time("00:00:00").unwrap(), micros(0));
        assert_eq!(time("23:59:59.999999").unwrap(), micros(86_399_999_999));
        assert_eq!(time("01:02:03.5").unwrap(), micros(3_723_500_000));
        assert_eq!(time("24:00:00").unwrap(), micros(86_400_000_000));
        for bad in ["", "1:02:03", "01:02", "24:00:01", "25:00:00", "01:60:00", "01:02:60", "01:02:03.", "01:02:03.1234567", "01:02:03Z", "ab:cd:ef"] {
            assert!(time(bad).unwrap_err().message.contains("malformed time"), "{bad}");
        }
        // what a TIME cell decodes to binds back to the same value
        for v in [0i64, 3_723_000_000, 3_723_000_123, 86_399_999_999] {
            let Cell::Text(text) = binary(&ty(TIME), &v.to_be_bytes()).unwrap() else { panic!("text") };
            assert_eq!(time(&text).unwrap(), micros(v), "{text}");
        }
        assert_eq!(encode(0, &ty(TIME), &Param::Null).unwrap(), Some(None));
    }
}
