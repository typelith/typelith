//! File-format JSON for V8 heap snapshots and embedded style metadata.
//! The shared scanner checks syntax and indexes complete subtrees.
use crate::Value as V;
use lith_core::json::Tape;
use std::io::{self, Write};

fn invalid() -> io::Error {
    io::ErrorKind::InvalidData.into()
}

fn string(token: &str) -> io::Result<String> {
    let body = &token[1..token.len() - 1];
    if !body.contains('\\') {
        return Ok(body.to_owned());
    }
    let mut units = body.encode_utf16().collect();
    lith_core::json::unescape_units(&mut units).ok_or_else(invalid)?;
    String::from_utf16(&units).map_err(|_| invalid())
}

pub fn parse(src: &str) -> io::Result<V> {
    fn read(t: &Tape<'_>, i: usize, depth: usize) -> io::Result<V> {
        if depth > 128 {
            return Err(invalid());
        }
        let token =
            |j| std::str::from_utf8(t.scalar(j).ok_or_else(invalid)?).map_err(|_| invalid());
        Ok(match t.kind(i) {
            b'{' => {
                let mut fields = std::collections::BTreeMap::new();
                let mut j = i + 1;
                while j < t.next(i) {
                    fields.insert(string(token(j)?)?.into(), read(t, j + 1, depth + 1)?);
                    j = t.next(j + 1);
                }
                V::Map(fields.into_iter().collect())
            }
            b'[' => {
                let mut a = Vec::new();
                let mut j = i + 1;
                while j < t.next(i) {
                    a.push(read(t, j, depth + 1)?);
                    j = t.next(j)
                }
                V::Array(a)
            }
            b'"' => V::Text(string(token(i)?)?.into()),
            b'n' => V::Null,
            b't' => V::Bool(true),
            b'f' => V::Bool(false),
            _ => {
                let s = token(i)?;
                if let Ok(u) = s.parse() {
                    V::Uint(u)
                } else if let Some(n) = s
                    .strip_prefix('-')
                    .and_then(|n| n.parse::<u64>().ok())
                    .and_then(|n| n.checked_sub(1))
                {
                    V::Negative(n)
                } else {
                    V::Float(
                        s.parse::<f64>()
                            .ok()
                            .filter(|f| f.is_finite())
                            .ok_or_else(invalid)?,
                    )
                }
            }
        })
    }
    read(&Tape::scan(src.as_bytes()).map_err(|_| invalid())?, 0, 0)
}

pub(crate) fn quote(out: &mut impl Write, s: &str) -> io::Result<()> {
    out.write_all(b"\"")?;
    let mut rest = s.as_bytes();
    while !rest.is_empty() {
        let n = lith_core::json::escape_run(rest);
        out.write_all(&rest[..n])?;
        let Some((&c, tail)) = rest[n..].split_first() else {
            break;
        };
        match c {
            b'"' | b'\\' => out.write_all(&[b'\\', c])?,
            0..=31 => write!(out, "\\u{c:04x}")?,
            _ => out.write_all(&[c])?,
        }
        rest = tail;
    }
    out.write_all(b"\"")
}

pub(crate) fn write(out: &mut impl Write, v: &V) -> io::Result<()> {
    match v {
        V::Null => out.write_all(b"null"),
        V::Bool(b) => write!(out, "{b}"),
        V::Uint(n) => write!(out, "{n}"),
        V::Negative(n) => write!(out, "{}", !i128::from(*n)),
        V::Float(f) if f.is_finite() => write!(out, "{f:?}"),
        V::Text(s) => quote(out, s),
        V::Array(a) => {
            out.write_all(b"[")?;
            for (i, item) in a.iter().enumerate() {
                if i != 0 {
                    out.write_all(b",")?
                }
                write(out, item)?
            }
            out.write_all(b"]")
        }
        V::Map(m) => {
            out.write_all(b"{")?;
            for (i, (k, item)) in m.iter().enumerate() {
                if i != 0 {
                    out.write_all(b",")?
                }
                quote(out, k)?;
                out.write_all(b":")?;
                write(out, item)?
            }
            out.write_all(b"}")
        }
        _ => Err(invalid()),
    }
}

#[test]
fn legacy_round_trip() {
    let v = parse(r#"{"a":["\ud83d\ude00\t\u0000\"\\",true,null,18446744073709551615,-1,-0.0]}"#)
        .unwrap();
    let mut bytes = Vec::new();
    write(&mut bytes, &v).unwrap();
    assert_eq!(v, parse(std::str::from_utf8(&bytes).unwrap()).unwrap());
    assert!(parse(r#""\ud800""#).is_err());
    assert!(write(&mut bytes, &V::Bytes(vec![0].into())).is_err());
}
