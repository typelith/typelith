//! D-Bus type signatures (spec "Type System"): parsing with the spec's limits (at most 255 bytes, arrays and structs
//! each nested at most 32 deep, dict entries only as array elements with a basic key), printing and alignment.
use crate::{Error, Result};
use std::fmt;

/// One complete D-Bus type. A dict (`a{KV}`) is its own variant: an array whose elements are dict entries.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Sig {
    Byte,
    Bool,
    I16,
    U16,
    I32,
    U32,
    I64,
    U64,
    F64,
    Str,
    Path,
    Signature,
    Fd,
    Variant,
    Array(Box<Sig>),
    Dict(Box<Sig>, Box<Sig>),
    Struct(Vec<Sig>),
}

pub const MAX_SIGNATURE: usize = 255;
pub const MAX_ARRAY_DEPTH: u32 = 32;
pub const MAX_STRUCT_DEPTH: u32 = 32;

impl Sig {
    /// The marshalling alignment of a value of this type.
    pub fn alignment(&self) -> usize {
        match self {
            Sig::Byte | Sig::Signature | Sig::Variant => 1,
            Sig::I16 | Sig::U16 => 2,
            Sig::Bool | Sig::I32 | Sig::U32 | Sig::Str | Sig::Path | Sig::Fd | Sig::Array(_) | Sig::Dict(..) => 4,
            Sig::I64 | Sig::U64 | Sig::F64 | Sig::Struct(_) => 8,
        }
    }

    /// A basic type: what a dict key may be.
    pub fn is_basic(&self) -> bool {
        !matches!(self, Sig::Variant | Sig::Array(_) | Sig::Dict(..) | Sig::Struct(_))
    }

    /// Parses one complete type (a variant's signature): exactly one type, nothing after it.
    pub fn parse_single(s: &str) -> Result<Sig> {
        let all = parse(s)?;
        if all.len() != 1 {
            return Err(Error::Signature(format!("\"{s}\" is not a single complete type")));
        }
        Ok(all.into_iter().next().unwrap())
    }
}

/// Parses a signature: a sequence of complete types (a body or a header field signature; empty is valid).
pub fn parse(s: &str) -> Result<Vec<Sig>> {
    let b = s.as_bytes();
    if b.len() > MAX_SIGNATURE {
        return Err(Error::Signature(format!("longer than {MAX_SIGNATURE} bytes")));
    }
    let mut at = 0;
    let mut out = Vec::new();
    while at < b.len() {
        out.push(one(b, &mut at, 0, 0)?);
    }
    Ok(out)
}

fn one(b: &[u8], at: &mut usize, arrays: u32, structs: u32) -> Result<Sig> {
    let start = *at;
    let bad = |m: &str| Error::Signature(format!("{m} (type at byte {start} of \"{}\")", String::from_utf8_lossy(b)));
    let Some(&c) = b.get(*at) else { return Err(bad("missing element type")) };
    *at += 1;
    Ok(match c {
        b'y' => Sig::Byte,
        b'b' => Sig::Bool,
        b'n' => Sig::I16,
        b'q' => Sig::U16,
        b'i' => Sig::I32,
        b'u' => Sig::U32,
        b'x' => Sig::I64,
        b't' => Sig::U64,
        b'd' => Sig::F64,
        b's' => Sig::Str,
        b'o' => Sig::Path,
        b'g' => Sig::Signature,
        b'h' => Sig::Fd,
        b'v' => Sig::Variant,
        b'a' => {
            if arrays + 1 > MAX_ARRAY_DEPTH {
                return Err(bad("arrays nested deeper than 32"));
            }
            if b.get(*at) == Some(&b'{') {
                *at += 1;
                if structs + 1 > MAX_STRUCT_DEPTH {
                    return Err(bad("structs nested deeper than 32"));
                }
                let k = one(b, at, arrays + 1, structs + 1)?;
                if !k.is_basic() {
                    return Err(bad("a dict key must be a basic type"));
                }
                let v = one(b, at, arrays + 1, structs + 1)?;
                if b.get(*at) != Some(&b'}') {
                    return Err(bad("a dict entry has exactly two types"));
                }
                *at += 1;
                Sig::Dict(Box::new(k), Box::new(v))
            } else {
                Sig::Array(Box::new(one(b, at, arrays + 1, structs)?))
            }
        }
        b'(' => {
            if structs + 1 > MAX_STRUCT_DEPTH {
                return Err(bad("structs nested deeper than 32"));
            }
            let mut fields = Vec::new();
            loop {
                match b.get(*at) {
                    Some(b')') => {
                        *at += 1;
                        break;
                    }
                    None => return Err(bad("unterminated struct")),
                    _ => fields.push(one(b, at, arrays, structs + 1)?),
                }
            }
            if fields.is_empty() {
                return Err(bad("an empty struct"));
            }
            Sig::Struct(fields)
        }
        b'{' => return Err(bad("a dict entry outside an array")),
        _ => return Err(bad(&format!("unknown type code '{}'", c as char))),
    })
}

impl fmt::Display for Sig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Sig::Byte => f.write_str("y"),
            Sig::Bool => f.write_str("b"),
            Sig::I16 => f.write_str("n"),
            Sig::U16 => f.write_str("q"),
            Sig::I32 => f.write_str("i"),
            Sig::U32 => f.write_str("u"),
            Sig::I64 => f.write_str("x"),
            Sig::U64 => f.write_str("t"),
            Sig::F64 => f.write_str("d"),
            Sig::Str => f.write_str("s"),
            Sig::Path => f.write_str("o"),
            Sig::Signature => f.write_str("g"),
            Sig::Fd => f.write_str("h"),
            Sig::Variant => f.write_str("v"),
            Sig::Array(e) => write!(f, "a{e}"),
            Sig::Dict(k, v) => write!(f, "a{{{k}{v}}}"),
            Sig::Struct(xs) => {
                f.write_str("(")?;
                for x in xs {
                    write!(f, "{x}")?;
                }
                f.write_str(")")
            }
        }
    }
}

/// The signature text of a sequence of types.
pub fn print(sigs: &[Sig]) -> String {
    sigs.iter().map(|s| s.to_string()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_prints_every_type() {
        for s in ["", "y", "bnqiuxtdsoghv", "ai", "aai", "a{sv}", "a{oa{sa{sv}}}", "(ii)", "a(sa(iv))", "(y(n(q)))", "ay", "a{yy}"] {
            assert_eq!(print(&parse(s).unwrap()), s, "{s}");
        }
        assert_eq!(parse("a{sv}").unwrap(), vec![Sig::Dict(Box::new(Sig::Str), Box::new(Sig::Variant))]);
    }

    #[test]
    fn refuses_invalid_signatures() {
        for s in ["a", "(", "()", "(i", "{sv}", "a{vs}", "a{(i)s}", "a{s}", "a{sss}", "z", "a{sv", ")", "ii)"] {
            assert!(parse(s).is_err(), "{s} must be refused");
        }
        let deep_ok = "a".repeat(32) + "y";
        assert!(parse(&deep_ok).is_ok());
        assert!(parse(&("a".repeat(33) + "y")).is_err());
        assert!(parse(&("(".repeat(33) + "y" + &")".repeat(33))).is_err());
        assert!(parse(&("(".repeat(32) + "y" + &")".repeat(32))).is_ok());
        assert!(parse(&"y".repeat(256)).is_err());
        assert!(Sig::parse_single("ii").is_err());
        assert!(Sig::parse_single("").is_err());
    }

    #[test]
    fn alignments_follow_the_spec() {
        let a: Vec<usize> = parse("ybnqiuxtdsoghva{sv}(y)").unwrap().iter().map(Sig::alignment).collect();
        assert_eq!(a, vec![1, 4, 2, 2, 4, 4, 8, 8, 8, 4, 4, 1, 4, 1, 4, 8]);
    }
}
