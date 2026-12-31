//! Inner RPC, RFC 8949 §4.2.1. One definite item per authenticated frame.
//! Like lith:serde, keep integer and float tokens distinct. RPC maps have text
//! keys in encoded order. Reject tags, non-finite numbers and indefinite items.
#![forbid(unsafe_code)]

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Token<'a> {
    Uint(u64),
    /// CBOR argument n represents -1-n, including the value -2^64.
    Negative(u64),
    Float(f64),
    Bool(bool),
    Null,
    Bytes(&'a [u8]),
    Text(&'a str),
    Array(usize),
    Map(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub enum Error {
    Truncated,
    Trailing,
    Invalid,
    NonCanonical,
    Depth,
}

use Error::*;
use Token::*;

fn width(n: u64) -> u8 {
    match n {
        0..=23 => n as u8,
        24..=255 => 24,
        256..=65535 => 25,
        65536..=0xffff_ffff => 26,
        _ => 27,
    }
}

// Exact binary16 round trip, including signed zero and subnormals.
fn half(bits: u16) -> f64 {
    let sign = if bits & 0x8000 == 0 { 1.0 } else { -1.0 };
    let exp = i32::from(bits >> 10 & 31);
    let mant = f64::from(bits & 1023);
    if exp == 0 {
        sign * mant / 16777216.0
    } else {
        sign * (1024.0 + mant) * 2f64.powi(exp - 25)
    }
}

fn float_bits(x: f64) -> Result<(u8, u64), Error> {
    if !x.is_finite() {
        return Err(Invalid);
    }
    if (x as f32) as f64 != x {
        return Ok((27, x.to_bits()));
    }
    let bits = (x as f32).to_bits();
    let exp = (bits >> 23 & 255) as i32 - 127;
    let sign = ((bits >> 16) & 0x8000) as u16;
    let h = match exp {
        ..=-15 => (x.abs() * 16777216.0) as u16,
        -14..=15 => ((exp + 15) as u16) << 10 | ((bits >> 13) as u16 & 1023),
        _ => return Ok((26, bits.into())),
    } | sign;
    if half(h) == x {
        Ok((25, h.into()))
    } else {
        Ok((26, bits.into()))
    }
}

struct Frame<'a> {
    left: usize,
    map: bool,
    prev: Option<&'a str>,
}

#[derive(Default)]
struct Shape<'a> {
    started: bool,
    stack: Vec<Frame<'a>>,
}

impl<'a> Shape<'a> {
    fn accept(&mut self, token: Token<'a>) -> Result<(), Error> {
        if let Some(f) = self.stack.last_mut() {
            if f.map && f.left & 1 == 0 {
                let Text(key) = token else {
                    return Err(Invalid);
                };
                // For definite text, encoded headers sort by UTF-8 byte count.
                if f.prev.is_some_and(|p| (p.len(), p) >= (key.len(), key)) {
                    return Err(NonCanonical);
                }
                f.prev = Some(key);
            }
            f.left -= 1;
        } else if self.started {
            return Err(Trailing);
        }
        self.started = true;
        let left = match token {
            Array(n) => n,
            Map(n) => n.checked_mul(2).ok_or(Invalid)?,
            _ => 0,
        };
        if left != 0 {
            if self.stack.len() == 64 {
                return Err(Depth);
            }
            self.stack.push(Frame {
                left,
                map: matches!(token, Map(_)),
                prev: None,
            });
        }
        while self.stack.last().is_some_and(|f| f.left == 0) {
            self.stack.pop();
        }
        Ok(())
    }

    fn finish(self) -> Result<(), Error> {
        if self.started && self.stack.is_empty() {
            Ok(())
        } else {
            Err(Truncated)
        }
    }
}

/// Read in preorder. Container tokens carry element or pair counts. Discard
/// the cursor on error, and check finish() before acting on a request.
pub struct Cursor<'a> {
    rest: &'a [u8],
    shape: Shape<'a>,
}

impl<'a> Cursor<'a> {
    pub fn new(rest: &'a [u8]) -> Self {
        Self {
            rest,
            shape: Shape::default(),
        }
    }

    fn take(&mut self, n: usize) -> Result<&'a [u8], Error> {
        let (bytes, rest) = self.rest.split_at_checked(n).ok_or(Truncated)?;
        self.rest = rest;
        Ok(bytes)
    }

    pub fn read(&mut self) -> Result<Token<'a>, Error> {
        let head = self.take(1)?[0];
        let (major, ai) = (head >> 5, head & 31);
        let n = match ai {
            0..=23 => ai.into(),
            24..=27 => self
                .take(1 << (ai - 24))?
                .iter()
                .fold(0u64, |a, &b| a << 8 | u64::from(b)),
            _ => return Err(Invalid),
        };
        if major != 7 && width(n) != ai {
            return Err(NonCanonical);
        }
        let len = || usize::try_from(n).map_err(|_| Invalid);
        let token = match major {
            0 => Uint(n),
            1 => Negative(n),
            2 => Bytes(self.take(len()?)?),
            3 => Text(std::str::from_utf8(self.take(len()?)?).map_err(|_| Invalid)?),
            4 if len()? <= self.rest.len() => Array(len()?),
            5 if len()? <= self.rest.len() / 2 => Map(len()?),
            4 | 5 => return Err(Truncated),
            7 if ai == 20 || ai == 21 => Bool(ai == 21),
            7 if ai == 22 => Null,
            7 => {
                let x = match ai {
                    25 if n & 0x7c00 != 0x7c00 => half(n as u16),
                    26 => f32::from_bits(n as u32).into(),
                    27 => f64::from_bits(n),
                    _ => return Err(Invalid),
                };
                if float_bits(x)?.0 != ai {
                    return Err(NonCanonical);
                }
                Float(x)
            }
            _ => return Err(Invalid),
        };
        self.shape.accept(token)?;
        Ok(token)
    }

    pub fn finish(self) -> Result<(), Error> {
        if !self.rest.is_empty() {
            return Err(Trailing);
        }
        self.shape.finish()
    }
}

/// Emit tokens in preorder. As with Cursor, discard on error.
#[derive(Default)]
pub struct Encoder<'a> {
    bytes: Vec<u8>,
    shape: Shape<'a>,
}

impl<'a> Encoder<'a> {
    pub fn write(&mut self, token: Token<'a>) -> Result<(), Error> {
        let (major, n) = match token {
            Uint(n) => (0, n),
            Negative(n) => (1, n),
            Bytes(b) => (2, b.len() as u64),
            Text(s) => (3, s.len() as u64),
            Array(n) => (4, n as u64),
            Map(n) => (5, n as u64),
            Bool(b) => (7, 20 + u64::from(b)),
            Null => (7, 22),
            Float(_) => (7, 0),
        };
        let (ai, bits) = if let Float(x) = token {
            float_bits(x)?
        } else {
            (width(n), n)
        };
        self.shape.accept(token)?;
        self.bytes.push(major << 5 | ai);
        if ai >= 24 {
            self.bytes
                .extend_from_slice(&bits.to_be_bytes()[8 - (1 << (ai - 24))..]);
        }
        match token {
            Text(s) => self.bytes.extend_from_slice(s.as_bytes()),
            Bytes(b) => self.bytes.extend_from_slice(b),
            _ => {}
        }
        Ok(())
    }

    pub fn finish(self) -> Result<Vec<u8>, Error> {
        self.shape.finish()?;
        Ok(self.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vector(bytes: &[u8], tokens: &[Token<'_>]) {
        let mut r = Cursor::new(bytes);
        let mut w = Encoder::default();
        for &token in tokens {
            assert_eq!(r.read(), Ok(token));
            w.write(token).unwrap();
        }
        assert_eq!(r.finish(), Ok(()));
        assert_eq!(w.finish().unwrap(), bytes);
    }

    #[test]
    fn appendix_a() {
        vector(&[0], &[Uint(0)]);
        vector(&[0x18, 24], &[Uint(24)]);
        vector(&[0x19, 3, 232], &[Uint(1000)]);
        vector(&[0x1a, 0, 15, 66, 64], &[Uint(1_000_000)]);
        vector(
            &[0x1b, 255, 255, 255, 255, 255, 255, 255, 255],
            &[Uint(u64::MAX)],
        );
        vector(&[0x39, 3, 231], &[Negative(999)]);
        vector(
            &[0x3b, 255, 255, 255, 255, 255, 255, 255, 255],
            &[Negative(u64::MAX)],
        );
        vector(&[0xf9, 0x80, 0], &[Float(-0.0)]);
        vector(&[0xf9, 0, 1], &[Float(2f64.powi(-24))]);
        vector(&[0xf9, 0x3e, 0], &[Float(1.5)]);
        vector(&[0xfa, 0x47, 0xc3, 0x50, 0], &[Float(100000.0)]);
        vector(
            &[0xfb, 0x3f, 0xf1, 153, 153, 153, 153, 153, 154],
            &[Float(1.1)],
        );
        vector(&[0x62, 0xc3, 0xbc], &[Text("ü")]);
        vector(
            &[0x83, 0xf4, 0xf5, 0xf6],
            &[Array(3), Bool(false), Bool(true), Null],
        );
        vector(
            b"\xa2\x61a\x01\x61b\x82\x02\x03",
            &[
                Map(2),
                Text("a"),
                Uint(1),
                Text("b"),
                Array(2),
                Uint(2),
                Uint(3),
            ],
        );
    }

    #[test]
    fn borrowed_byte_string() {
        let buf = [0x44, 1, 2, 3, 4];
        vector(&buf, &[Bytes(&buf[1..])]);
        let Bytes(b) = Cursor::new(&buf).read().unwrap() else {
            panic!()
        };
        assert_eq!(b.as_ptr(), buf[1..].as_ptr());
    }

    #[test]
    fn rejects_malformed_and_noncanonical_items() {
        for bytes in [&[0x18, 1][..], &[0x78, 0], &[0xfa, 0x3f, 0x80, 0, 0]] {
            assert_eq!(Cursor::new(bytes).read(), Err(NonCanonical));
        }
        for bytes in [
            &[0xff][..],
            &[0x9f],
            &[0x61, 255],
            &[0xf9, 0x7c, 0],
            &[0xc1],
        ] {
            assert_eq!(Cursor::new(bytes).read(), Err(Invalid));
        }
        for bytes in [
            &[0x1b][..],
            &[0x42, 1],
            &[0x82, 0],
            &[0x5b, 255, 255, 255, 255, 255, 255, 255, 255],
        ] {
            assert_eq!(Cursor::new(bytes).read(), Err(Truncated));
        }
        let mut r = Cursor::new(&[0, 1]);
        assert_eq!(r.read(), Ok(Uint(0)));
        assert_eq!(r.finish(), Err(Trailing));
        let mut r = Cursor::new(&[0x81; 66]);
        for _ in 0..64 {
            r.read().unwrap();
        }
        assert_eq!(r.read(), Err(Depth));
        let mut w = Encoder::default();
        w.write(Array(1)).unwrap();
        assert_eq!(w.finish(), Err(Truncated));
    }

    #[test]
    fn map_order_and_uniqueness() {
        vector(
            b"\xa2\x61z\x80\x62aa\xa0",
            &[Map(2), Text("z"), Array(0), Text("aa"), Map(0)],
        );
        for bytes in [b"\xa2\x61z\x80\x61a\x00", b"\xa2\x61z\x80\x61z\x00"] {
            let mut r = Cursor::new(bytes);
            for _ in 0..3 {
                r.read().unwrap();
            }
            assert_eq!(r.read(), Err(NonCanonical));
        }
        let mut w = Encoder::default();
        for token in [Map(2), Text("aa"), Null] {
            w.write(token).unwrap();
        }
        assert_eq!(w.write(Text("z")), Err(NonCanonical));
    }
}

use std::borrow::Cow;

/// TC-A0 tree view. Text and binary leaves borrow the authenticated frame.
#[derive(Clone, Debug, PartialEq)]
#[non_exhaustive]
pub enum Value<'a> {
    Null,
    Bool(bool),
    Uint(u64),
    Negative(u64),
    Float(f64),
    Text(Cow<'a, str>),
    Bytes(Cow<'a, [u8]>),
    Array(Vec<Value<'a>>),
    Map(Vec<(Cow<'a, str>, Value<'a>)>),
}

impl<'a> Value<'a> {
    pub fn decode(bytes: &'a [u8]) -> Result<Self, Error> {
        let mut cursor = Cursor::new(bytes);
        let value = Self::read(&mut cursor)?;
        cursor.finish()?;
        Ok(value)
    }

    fn read(cursor: &mut Cursor<'a>) -> Result<Self, Error> {
        Ok(match cursor.read()? {
            Null => Self::Null,
            Bool(v) => Self::Bool(v),
            Uint(v) => Self::Uint(v),
            Negative(v) => Self::Negative(v),
            Float(v) => Self::Float(v),
            Text(v) => Self::Text(v.into()),
            Bytes(v) => Self::Bytes(v.into()),
            Array(n) => {
                let mut items = Vec::new();
                for _ in 0..n {
                    items.push(Self::read(cursor)?);
                }
                Self::Array(items)
            }
            Map(n) => {
                let mut entries = Vec::new();
                for _ in 0..n {
                    let Text(key) = cursor.read()? else {
                        return Err(Invalid);
                    };
                    entries.push((key.into(), Self::read(cursor)?));
                }
                Self::Map(entries)
            }
        })
    }

    pub fn encode(&self) -> Result<Vec<u8>, Error> {
        let mut encoder = Encoder::default();
        self.write(&mut encoder)?;
        encoder.finish()
    }

    fn write<'b>(&'b self, encoder: &mut Encoder<'b>) -> Result<(), Error> {
        match self {
            Self::Null => encoder.write(Null),
            Self::Bool(v) => encoder.write(Bool(*v)),
            Self::Uint(v) => encoder.write(Uint(*v)),
            Self::Negative(v) => encoder.write(Negative(*v)),
            Self::Float(v) => encoder.write(Float(*v)),
            Self::Text(v) => encoder.write(Text(v)),
            Self::Bytes(v) => encoder.write(Bytes(v)),
            Self::Array(items) => {
                encoder.write(Array(items.len()))?;
                for item in items {
                    item.write(encoder)?;
                }
                Ok(())
            }
            Self::Map(entries) => {
                encoder.write(Map(entries.len()))?;
                let mut ordered: Vec<_> = entries.iter().collect();
                ordered.sort_unstable_by_key(|(key, _)| (key.len(), key.as_ref()));
                for (key, value) in ordered {
                    // Shape checks strict order (including duplicates) in both directions.
                    encoder.write(Text(key))?;
                    value.write(encoder)?;
                }
                Ok(())
            }
        }
    }
}

#[cfg(test)]
mod value_tests {
    use super::{Error, Value::*};
    use std::borrow::Cow;

    #[test]
    fn canonical_tree_borrows_leaves() {
        let values = Array(vec![
            Negative(u64::MAX),
            Uint(u64::MAX),
            Float(-0.0),
            Null,
            Bool(true),
        ]);
        let bytes = Map(vec![
            ("aa".into(), values.clone()),
            ("z".into(), Bytes(vec![0, 255].into())),
        ])
        .encode()
        .unwrap();
        let value = super::Value::decode(&bytes).unwrap();
        assert_eq!(value.encode().unwrap(), bytes);
        let Map(entries) = value else { panic!() };
        assert_eq!(entries[0].0, "z");
        assert!(matches!(entries[0].1, Bytes(Cow::Borrowed(&[0, 255]))));
        assert_eq!(entries[1].1, values);
        assert!(matches!(
            super::Value::decode(b"\x61a"),
            Ok(Text(Cow::Borrowed("a")))
        ));
    }

    #[test]
    fn duplicate_keys_and_trailing_values_fail() {
        let dup = Map(vec![
            ("z".into(), Null),
            ("a".into(), Null),
            ("z".into(), Null),
        ]);
        assert_eq!(dup.encode(), Err(Error::NonCanonical));
        assert_eq!(
            super::Value::decode(b"\x81\xa2\x61z\x00\x61z\x01"),
            Err(Error::NonCanonical)
        );
        assert_eq!(super::Value::decode(&[0, 1]), Err(Error::Trailing));
    }
}
