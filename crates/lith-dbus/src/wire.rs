//! D-Bus marshalling (spec "Marshaling (Wire Format)"). Values are written little-endian; both byte orders are read.
//! Alignment is relative to the start of the buffer, which is the message start for the header and an 8-aligned offset
//! for the body, so one rule serves both. The reader refuses non-zero padding, booleans other than 0 / 1, strings that
//! are not NUL-terminated UTF-8 or contain NUL, invalid object paths and signatures, arrays over 64 MiB or that do not end
//! exactly at their length, and nesting deeper than 64 containers (variants included).
use crate::sig::{self, Sig};
use crate::{Error, Result};

pub const MAX_ARRAY_BYTES: usize = 1 << 26;
pub const MAX_DEPTH: u32 = 64;

/// A marshalled value with its type. An array carries its element type (an empty array still has one).
#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Byte(u8),
    Bool(bool),
    I16(i16),
    U16(u16),
    I32(i32),
    U32(u32),
    I64(i64),
    U64(u64),
    F64(f64),
    Str(String),
    Path(String),
    Signature(String),
    /// An index into the message's unix fd table (the fds themselves are not carried by this core).
    Fd(u32),
    Variant(Box<Value>),
    Array(Sig, Vec<Value>),
    Dict(Sig, Sig, Vec<(Value, Value)>),
    Struct(Vec<Value>),
}

impl Value {
    pub fn sig(&self) -> Sig {
        match self {
            Value::Byte(_) => Sig::Byte,
            Value::Bool(_) => Sig::Bool,
            Value::I16(_) => Sig::I16,
            Value::U16(_) => Sig::U16,
            Value::I32(_) => Sig::I32,
            Value::U32(_) => Sig::U32,
            Value::I64(_) => Sig::I64,
            Value::U64(_) => Sig::U64,
            Value::F64(_) => Sig::F64,
            Value::Str(_) => Sig::Str,
            Value::Path(_) => Sig::Path,
            Value::Signature(_) => Sig::Signature,
            Value::Fd(_) => Sig::Fd,
            Value::Variant(_) => Sig::Variant,
            Value::Array(e, _) => Sig::Array(Box::new(e.clone())),
            Value::Dict(k, v, _) => Sig::Dict(Box::new(k.clone()), Box::new(v.clone())),
            Value::Struct(xs) => Sig::Struct(xs.iter().map(Value::sig).collect()),
        }
    }
    pub fn str(s: &str) -> Value {
        Value::Str(s.to_owned())
    }
    pub fn variant(v: Value) -> Value {
        Value::Variant(Box::new(v))
    }
}

/// `[A-Za-z0-9_]+` elements separated by `/`, starting with `/`; `/` alone is the root (spec "Valid Object Paths").
pub fn valid_path(s: &str) -> bool {
    if s == "/" {
        return true;
    }
    s.starts_with('/') && s[1..].split('/').all(|e| !e.is_empty() && e.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_'))
}

fn element(e: &str, digit_first: bool, dash: bool) -> bool {
    let mut cs = e.bytes();
    match cs.next() {
        Some(c) if c.is_ascii_alphabetic() || c == b'_' || (dash && c == b'-') || (digit_first && c.is_ascii_digit()) => {}
        _ => return false,
    }
    cs.all(|c| c.is_ascii_alphanumeric() || c == b'_' || (dash && c == b'-'))
}

/// An interface or error name: two or more `.`-separated elements, at most 255 bytes.
pub fn valid_interface(s: &str) -> bool {
    s.len() <= 255 && s.split('.').count() >= 2 && s.split('.').all(|e| element(e, false, false))
}

/// A member (method / signal / property) name.
pub fn valid_member(s: &str) -> bool {
    s.len() <= 255 && element(s, false, false)
}

/// A bus name: a unique `:x.y` name (elements may start with a digit) or a well-known one (`-` allowed).
pub fn valid_bus_name(s: &str) -> bool {
    if s.len() > 255 {
        return false;
    }
    let (unique, rest) = match s.strip_prefix(':') {
        Some(r) => (true, r),
        None => (false, s),
    };
    rest.split('.').count() >= 2 && rest.split('.').all(|e| element(e, unique, true))
}

fn pad_to(at: usize, n: usize) -> usize {
    at.div_ceil(n) * n
}

/// Marshals values, little-endian (big-endian with [`Encoder::big_endian`], which only tests use: messages are sent LE).
#[derive(Default)]
pub struct Encoder {
    pub buf: Vec<u8>,
    depth: u32,
    big: bool,
}

impl Encoder {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn big_endian() -> Self {
        Encoder { big: true, ..Self::default() }
    }
    pub fn align(&mut self, n: usize) {
        let to = pad_to(self.buf.len(), n);
        self.buf.resize(to, 0);
    }
    pub fn u8(&mut self, v: u8) {
        self.buf.push(v);
    }
    fn integer<const N: usize>(&mut self, mut bytes: [u8; N]) {
        self.align(N);
        if self.big { bytes.reverse(); }
        self.buf.extend_from_slice(&bytes);
    }
    pub fn u16(&mut self, v: u16) { self.integer(v.to_le_bytes()); }
    pub fn u32(&mut self, v: u32) { self.integer(v.to_le_bytes()); }
    pub fn u64(&mut self, v: u64) { self.integer(v.to_le_bytes()); }
    fn string(&mut self, s: &str) -> Result<()> {
        if s.as_bytes().contains(&0) {
            return Err(Error::Invalid("a string contains NUL".into()));
        }
        let n = u32::try_from(s.len()).map_err(|_| Error::Invalid("a string over 4 GiB".into()))?;
        self.u32(n);
        self.buf.extend_from_slice(s.as_bytes());
        self.buf.push(0);
        Ok(())
    }
    fn signature(&mut self, s: &str) -> Result<()> {
        sig::parse(s)?;
        self.buf.push(s.len() as u8);
        self.buf.extend_from_slice(s.as_bytes());
        self.buf.push(0);
        Ok(())
    }

    /// Writes `v` (aligned to its type).
    pub fn value(&mut self, v: &Value) -> Result<()> {
        match v {
            Value::Byte(x) => self.u8(*x),
            Value::Bool(x) => self.u32(*x as u32),
            Value::I16(x) => self.u16(*x as u16),
            Value::U16(x) => self.u16(*x),
            Value::I32(x) => self.u32(*x as u32),
            Value::U32(x) | Value::Fd(x) => self.u32(*x),
            Value::I64(x) => self.u64(*x as u64),
            Value::U64(x) => self.u64(*x),
            Value::F64(x) => self.u64(x.to_bits()),
            Value::Str(s) => self.string(s)?,
            Value::Path(s) => {
                if !valid_path(s) {
                    return Err(Error::Invalid(format!("\"{s}\" is not an object path")));
                }
                self.string(s)?
            }
            Value::Signature(s) => self.signature(s)?,
            Value::Variant(inner) => {
                let s = inner.sig().to_string();
                self.nest(|e| {
                    e.signature(&s)?;
                    e.value(inner)
                })?
            }
            Value::Array(elem, items) => {
                let want = elem.clone();
                self.array(elem, |e| {
                    for x in items {
                        if x.sig() != want {
                            return Err(Error::Invalid(format!("an a{want} element of type {}", x.sig())));
                        }
                        e.value(x)?;
                    }
                    Ok(())
                })?
            }
            Value::Dict(k, val, entries) => {
                if !k.is_basic() {
                    return Err(Error::Invalid(format!("dict key type {k} is not basic")));
                }
                let entry = Sig::Struct(vec![k.clone(), val.clone()]);
                self.array(&entry, |e| {
                    for (x, y) in entries {
                        if x.sig() != *k || y.sig() != *val {
                            return Err(Error::Invalid(format!("an a{{{k}{val}}} entry of types {}{}", x.sig(), y.sig())));
                        }
                        e.align(8);
                        e.value(x)?;
                        e.value(y)?;
                    }
                    Ok(())
                })?
            }
            Value::Struct(fields) => {
                if fields.is_empty() {
                    return Err(Error::Invalid("an empty struct".into()));
                }
                self.nest(|e| {
                    e.align(8);
                    for x in fields {
                        e.value(x)?;
                    }
                    Ok(())
                })?
            }
        }
        Ok(())
    }

    fn nest(&mut self, f: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(Error::Invalid(format!("nesting deeper than {MAX_DEPTH}")));
        }
        let r = f(self);
        self.depth -= 1;
        r
    }

    /// An array of `elem`: u32 byte length, padding to the element alignment (also when empty), the elements.
    pub fn array(&mut self, elem: &Sig, f: impl FnOnce(&mut Self) -> Result<()>) -> Result<()> {
        self.u32(0);
        let len_at = self.buf.len() - 4;
        self.align(elem.alignment());
        let start = self.buf.len();
        self.nest(f)?;
        let n = self.buf.len() - start;
        if n > MAX_ARRAY_BYTES {
            return Err(Error::Invalid("an array over 64 MiB".into()));
        }
        let n = n as u32;
        self.buf[len_at..len_at + 4].copy_from_slice(&if self.big { n.to_be_bytes() } else { n.to_le_bytes() });
        Ok(())
    }
}

/// Unmarshals values of either byte order.
pub struct Decoder<'a> {
    pub buf: &'a [u8],
    pub at: usize,
    pub big: bool,
    fd_count: Option<u32>,
    depth: u32,
    /// Only checking the bytes: arrays of fixed-size numbers are stepped over and come out empty.
    check: bool,
}

impl<'a> Decoder<'a> {
    pub fn new(buf: &'a [u8], big: bool) -> Self {
        Decoder { buf, at: 0, big, depth: 0, fd_count: None, check: false }
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        if n > self.buf.len() - self.at {
            return Err(Error::Wire(format!("{n} bytes needed at offset {}, {} left", self.at, self.buf.len() - self.at)));
        }
        let s = &self.buf[self.at..self.at + n];
        self.at += n;
        Ok(s)
    }
    pub fn align(&mut self, n: usize) -> Result<()> {
        let to = pad_to(self.at, n);
        let pad = self.take(to - self.at.min(to))?;
        if pad.iter().any(|&b| b != 0) {
            return Err(Error::Wire(format!("non-zero padding before offset {to}")));
        }
        Ok(())
    }
    pub fn u8(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn integer<const N: usize>(&mut self) -> Result<[u8; N]> {
        self.align(N)?;
        let mut bytes: [u8; N] = self.take(N)?.try_into().unwrap();
        if self.big { bytes.reverse(); }
        Ok(bytes)
    }
    pub fn u16(&mut self) -> Result<u16> { self.integer().map(u16::from_le_bytes) }
    pub fn u32(&mut self) -> Result<u32> { self.integer().map(u32::from_le_bytes) }
    pub fn u64(&mut self) -> Result<u64> { self.integer().map(u64::from_le_bytes) }
    fn text(&mut self, n: usize) -> Result<String> {
        let b = self.take(n)?;
        if self.take(1)? != [0] {
            return Err(Error::Wire("a string is not NUL-terminated".into()));
        }
        if b.contains(&0) {
            return Err(Error::Wire("a string contains NUL".into()));
        }
        String::from_utf8(b.to_vec()).map_err(|_| Error::Wire("a string is not UTF-8".into()))
    }
    pub fn string(&mut self) -> Result<String> {
        let n = self.u32()? as usize;
        self.text(n)
    }
    pub fn signature(&mut self) -> Result<String> {
        let n = self.u8()? as usize;
        let s = self.text(n)?;
        sig::parse(&s)?;
        Ok(s)
    }
    fn nest<T>(&mut self, f: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(Error::Wire(format!("nesting deeper than {MAX_DEPTH}")));
        }
        let r = f(self);
        self.depth -= 1;
        r
    }
    /// Reads an array header; calls `item` until the array's bytes are used up.
    pub fn array(&mut self, elem: &Sig, mut item: impl FnMut(&mut Self) -> Result<()>) -> Result<()> {
        let n = self.u32()? as usize;
        if n > MAX_ARRAY_BYTES {
            return Err(Error::Wire(format!("an array of {n} bytes (over 64 MiB)")));
        }
        self.align(elem.alignment())?;
        let end = self.at.checked_add(n).filter(|&e| e <= self.buf.len()).ok_or_else(|| Error::Wire("an array runs past the end".into()))?;
        self.nest(|d| {
            while d.at < end {
                item(d)?;
            }
            Ok(())
        })?;
        if self.at != end {
            return Err(Error::Wire("an array element runs past the array's length".into()));
        }
        Ok(())
    }

    /// Reads a value of type `t`.
    pub fn value(&mut self, t: &Sig) -> Result<Value> {
        Ok(match t {
            Sig::Byte => Value::Byte(self.u8()?),
            Sig::Bool => match self.u32()? {
                0 => Value::Bool(false),
                1 => Value::Bool(true),
                b => return Err(Error::Wire(format!("boolean {b}"))),
            },
            Sig::I16 => Value::I16(self.u16()? as i16),
            Sig::U16 => Value::U16(self.u16()?),
            Sig::I32 => Value::I32(self.u32()? as i32),
            Sig::U32 => Value::U32(self.u32()?),
            Sig::Fd => {
                let index = self.u32()?;
                if self.fd_count.is_some_and(|n| index >= n) { return Err(Error::Wire(format!("invalid fd index {index}"))); }
                Value::Fd(index)
            }
            Sig::I64 => Value::I64(self.u64()? as i64),
            Sig::U64 => Value::U64(self.u64()?),
            Sig::F64 => Value::F64(f64::from_bits(self.u64()?)),
            Sig::Str => Value::Str(self.string()?),
            Sig::Path => {
                let s = self.string()?;
                if !valid_path(&s) {
                    return Err(Error::Wire(format!("\"{s}\" is not an object path")));
                }
                Value::Path(s)
            }
            Sig::Signature => Value::Signature(self.signature()?),
            Sig::Variant => self.nest(|d| {
                let s = d.signature()?;
                let inner = Sig::parse_single(&s)?;
                Ok(Value::Variant(Box::new(d.value(&inner)?)))
            })?,
            // any bytes are a valid number: a peer's 64 MiB `ay` must not become 64 million values to be checked
            Sig::Array(e) if self.check && matches!(**e, Sig::Byte | Sig::I16 | Sig::U16 | Sig::I32 | Sig::U32 | Sig::I64 | Sig::U64 | Sig::F64) => {
                let size = e.alignment();
                self.array(e, |d| d.take(size).map(drop))?;
                Value::Array((**e).clone(), Vec::new())
            }
            Sig::Array(e) => {
                let mut items = Vec::new();
                self.array(e, |d| {
                    items.push(d.value(e)?);
                    Ok(())
                })?;
                Value::Array((**e).clone(), items)
            }
            Sig::Dict(k, v) => {
                let mut entries = Vec::new();
                self.array(&Sig::Struct(vec![]), |d| {
                    d.align(8)?;
                    let x = d.value(k)?;
                    entries.push((x, d.value(v)?));
                    Ok(())
                })?;
                Value::Dict((**k).clone(), (**v).clone(), entries)
            }
            Sig::Struct(fields) => self.nest(|d| {
                d.align(8)?;
                fields.iter().map(|f| d.value(f)).collect::<Result<Vec<_>>>().map(Value::Struct)
            })?,
        })
    }
}

/// Marshals a body: the values in order (their types make the body signature).
pub fn encode_body(values: &[Value]) -> Result<Vec<u8>> {
    let mut e = Encoder::new();
    for v in values {
        e.value(v)?;
    }
    Ok(e.buf)
}

/// Unmarshals a body of signature `signature`; the body must be used up exactly.
pub fn decode_body(signature: &str, body: &[u8], big: bool) -> Result<Vec<Value>> {
    decode_attached(signature, body, big, None, false)
}

pub(crate) fn decode_attached(signature: &str, body: &[u8], big: bool, count: Option<u32>, check: bool) -> Result<Vec<Value>> {
    let sigs = sig::parse(signature)?;
    let mut d = Decoder::new(body, big);
    d.fd_count = count;
    d.check = check;
    let out = sigs.iter().map(|t| d.value(t)).collect::<Result<Vec<_>>>()?;
    if d.at != body.len() {
        return Err(Error::Wire(format!("{} trailing body bytes", body.len() - d.at)));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn enc(vs: &[Value]) -> Vec<u8> {
        encode_body(vs).unwrap()
    }

    // The vectors below are worked out by hand from the spec's alignment table.
    #[test]
    fn basic_types_hand_checked() {
        assert_eq!(enc(&[Value::Byte(7), Value::U16(0x0102)]), [7, 0, 2, 1]);
        assert_eq!(enc(&[Value::Byte(1), Value::Bool(true)]), [1, 0, 0, 0, 1, 0, 0, 0]);
        assert_eq!(enc(&[Value::I16(-2)]), [0xfe, 0xff]);
        assert_eq!(enc(&[Value::I32(-1), Value::U32(0x0a0b0c0d)]), [0xff, 0xff, 0xff, 0xff, 0x0d, 0x0c, 0x0b, 0x0a]);
        assert_eq!(enc(&[Value::Byte(9), Value::U64(1)]), [9, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(enc(&[Value::I64(-1)]), [0xff; 8]);
        assert_eq!(enc(&[Value::F64(1.0)]), [0, 0, 0, 0, 0, 0, 0xf0, 0x3f]);
        // "hi": u32 2, 'h' 'i', NUL
        assert_eq!(enc(&[Value::str("hi")]), [2, 0, 0, 0, b'h', b'i', 0]);
        // object path "/a" then a signature "ai" (u8 length, no alignment)
        assert_eq!(enc(&[Value::Path("/a".into()), Value::Signature("ai".into())]), [2, 0, 0, 0, b'/', b'a', 0, 2, b'a', b'i', 0]);
        assert_eq!(enc(&[Value::Fd(3)]), [3, 0, 0, 0]);
    }

    #[test]
    fn containers_hand_checked() {
        // ai [1, 2]: length 8, then the elements
        assert_eq!(enc(&[Value::Array(Sig::I32, vec![Value::I32(1), Value::I32(2)])]), [8, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0]);
        // at []: length 0, then padding to 8 even though there is no element
        assert_eq!(enc(&[Value::Array(Sig::U64, vec![])]), [0, 0, 0, 0, 0, 0, 0, 0]);
        // y then (yu): struct aligned to 8
        assert_eq!(enc(&[Value::Byte(1), Value::Struct(vec![Value::Byte(2), Value::U32(3)])]), [1, 0, 0, 0, 0, 0, 0, 0, 2, 0, 0, 0, 3, 0, 0, 0]);
        // v holding u 5: sig "u" (1, 'u', NUL), pad to 4, value
        assert_eq!(enc(&[Value::variant(Value::U32(5))]), [1, b'u', 0, 0, 5, 0, 0, 0]);
        // a{sy} {"a": 1}: length 4.. after padding to 8: entry = "a" (u32 1, 'a', NUL) + y
        let d = Value::Dict(Sig::Str, Sig::Byte, vec![(Value::str("a"), Value::Byte(1))]);
        assert_eq!(enc(&[d]), [7, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, b'a', 0, 1]);
        // a{sv} {"k": <b true>, "n": <s "x">}
        let d = Value::Dict(Sig::Str, Sig::Variant, vec![
            (Value::str("k"), Value::variant(Value::Bool(true))),
            (Value::str("n"), Value::variant(Value::str("x"))),
        ]);
        let want: Vec<u8> = vec![
            34, 0, 0, 0, 0, 0, 0, 0, // length (42 - 8), pad to 8
            1, 0, 0, 0, b'k', 0, 1, b'b', 0, 0, 0, 0, 1, 0, 0, 0, // "k", sig "b", pad, true (offset 8..24)
            1, 0, 0, 0, b'n', 0, 1, b's', 0, 0, 0, 0, 1, 0, 0, 0, b'x', 0, // entry 2 starts at 24 (8-aligned)
        ];
        assert_eq!(enc(&[d]), want);
    }

    #[test]
    fn reads_both_byte_orders() {
        let be = [0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7];
        assert_eq!(decode_body("ut", &be, true).unwrap(), vec![Value::U32(2), Value::U64(7)]);
        let le = [2, 0, 0, 0, 0, 0, 0, 0, 7, 0, 0, 0, 0, 0, 0, 0];
        assert_eq!(decode_body("ut", &le, false).unwrap(), vec![Value::U32(2), Value::U64(7)]);
        let be_arr = [0, 0, 0, 4, 0, 0, 0, 9, 0, 0, 0, 2, b'h', b'i', 0];
        assert_eq!(decode_body("ais", &be_arr, true).unwrap(), vec![Value::Array(Sig::I32, vec![Value::I32(9)]), Value::str("hi")]);
        let be_f = 2.5f64.to_be_bytes();
        assert_eq!(decode_body("d", &be_f, true).unwrap(), vec![Value::F64(2.5)]);
        assert_eq!(decode_body("n", &[0xff, 0xfe], true).unwrap(), vec![Value::I16(-2)]);
    }

    #[test]
    fn refuses_bad_wire_data() {
        for (sig, bytes) in [
            ("b", &[2u8, 0, 0, 0][..]),
            ("s", &[2, 0, 0, 0, b'h', b'i', 1]),
            ("s", &[2, 0, 0, 0, b'h', 0, 0]),
            ("s", &[2, 0, 0, 0, 0xff, 0xfe, 0]),
            ("o", &[2, 0, 0, 0, b'a', b'b', 0]),
            ("g", &[1, b'z', 0]),
            ("yu", &[1, 9, 0, 0, 5, 0, 0, 0]),
            ("ai", &[6, 0, 0, 0, 1, 0, 0, 0, 2, 0]),
            ("ai", &[0, 0, 0, 0x10, 0, 0, 0, 0]),
            ("u", &[1, 0, 0]),
            ("v", &[2, b'i', b'i', 0, 1, 0, 0, 0, 1, 0, 0, 0]),
            ("y", &[1, 2]),
        ] {
            assert!(decode_body(sig, bytes, false).is_err(), "{sig} {bytes:?} must be refused");
        }
        // a variant nested 65 deep
        let mut deep = Value::Byte(0);
        for _ in 0..64 {
            deep = Value::variant(deep);
        }
        assert!(encode_body(&[deep.clone()]).is_ok());
        assert!(encode_body(&[Value::variant(deep.clone())]).is_err());
        let b = encode_body(&[deep]).unwrap();
        let mut more = vec![1, b'v', 0];
        more.extend_from_slice(&b);
        assert!(decode_body("v", &more, false).is_err());
        // an element of the wrong type, an invalid path, a non-basic dict key
        assert!(encode_body(&[Value::Array(Sig::I32, vec![Value::U32(1)])]).is_err());
        assert!(encode_body(&[Value::Path("a/b".into())]).is_err());
        assert!(encode_body(&[Value::Dict(Sig::Variant, Sig::Byte, vec![])]).is_err());
    }

    #[test]
    fn names() {
        for p in ["/", "/a", "/org/freedesktop/portal/desktop", "/a_1/B2"] {
            assert!(valid_path(p), "{p}");
        }
        for p in ["", "a", "/a/", "//", "/a-b", "/a//b"] {
            assert!(!valid_path(p), "{p}");
        }
        assert!(valid_interface("org.freedesktop.DBus") && !valid_interface("org") && !valid_interface("org.1x") && !valid_interface("a..b"));
        assert!(valid_member("Hello") && !valid_member("Hel.lo") && !valid_member("1x"));
        assert!(valid_bus_name(":1.42") && valid_bus_name("org.freedesktop.portal-x") && !valid_bus_name("org") && !valid_bus_name(":1"));
    }
}
