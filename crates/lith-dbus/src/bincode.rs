//! Bincode-LE (`packages/compiler/src/bindgen/bincode-le.ts`) ⇄ D-Bus body, driven by the D-Bus signature, so
//! the wire core needs no per-API code: a generated `.gen.ts` writes the in-arguments in order as Bincode-LE and reads a
//! method's out-arguments (a struct of them when several: fields inline, which is the same bytes) or a signal's
//! arguments the same way. The mapping (the one `bindgen/dbus/dbus-lower.ts` projects to TypeScript):
//!
//! | D-Bus | Bincode-LE |
//! |---|---|
//! | `y n q i u x t d` | u8 i16 u16 i32 u32 i64 u64 f64, fixed width LE |
//! | `b` | u8 0 / 1 |
//! | `s o g` | str (u64 length + UTF-8) |
//! | `ay` | bytes (u64 length + bytes; the same bytes as a seq of u8) |
//! | `aT` | seq (u64 count + items) |
//! | `a{KV}` | map (u64 count + key, value pairs) |
//! | `(…)` | the fields in order |
//! | `v` | the enum `DBusValue` (u32 case index + fields), [`VARIANT_CASES`] |
//! | `h` | u32: an fd handle of the caller's table, only through [`body_from_bincode_fds`] / [`body_to_bincode_fds`] (a plain conversion refuses `h`, as does an incoming `v`) |
//!
//! Reading Bincode refuses counts whose least size exceeds the input, nesting deeper than 64, bad bool / option tags
//! and invalid UTF-8, as the TS cursor does.
use crate::sig::{self, Sig};
use crate::wire::{self, Value};
use crate::{Error, Result};

/// The cases of the generated `DBusValue` enum, in tag order (`bindgen/dbus/dbus-lower.ts` declares the same list):
/// `bool { value }`, `byte`, `int16`, `uint16`, `int32`, `uint32`, `int64`, `uint64`, `double`, `string`, `objectPath`,
/// `signature` (each `{ value }`), `bytes { value }` (an `ay`), `array { signature, items: DBusValue[] }` (element
/// signature), `dict { keySignature, valueSignature, entries: DBusEntry[] }` (`DBusEntry { key, value }`),
/// `struct { fields: DBusValue[] }`, `variant { value?: DBusValue }` (a variant holding a variant).
pub const VARIANT_CASES: [&str; 18] = [
    "bool", "byte", "int16", "uint16", "int32", "uint32", "int64", "uint64", "double", "string", "objectPath", "signature", "bytes", "array",
    "dict", "struct", "variant", "fd",
];

const MAX_DEPTH: u32 = 64;

/// The least Bincode bytes of a value of `t` (the count bound).
fn min_bytes(t: &Sig) -> usize {
    match t {
        Sig::Byte | Sig::Bool => 1,
        Sig::I16 | Sig::U16 => 2,
        Sig::I32 | Sig::U32 | Sig::Fd => 4,
        Sig::I64 | Sig::U64 | Sig::F64 | Sig::Str | Sig::Path | Sig::Signature | Sig::Array(_) | Sig::Dict(..) => 8,
        Sig::Variant => 5, // u32 tag + the smallest case (bool / byte)
        Sig::Struct(fs) => fs.iter().map(min_bytes).sum(),
    }
}

struct In<'a> {
    b: &'a [u8],
    at: usize,
    depth: u32,
    /// Turns an `h` handle of the caller into the descriptor to send.
    #[cfg(unix)]
    fd_in: Option<&'a mut dyn FnMut(u32) -> Result<crate::Fd>>,
    #[cfg(unix)]
    fds: Vec<crate::Fd>,
}

impl<'a> In<'a> {
    fn new(b: &'a [u8]) -> Self {
        In {
            b,
            at: 0,
            depth: 0,
            #[cfg(unix)]
            fd_in: None,
            #[cfg(unix)]
            fds: Vec::new(),
        }
    }
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        if n > self.b.len() - self.at {
            return Err(Error::Invalid("bincode: unexpected end of input".into()));
        }
        let s = &self.b[self.at..self.at + n];
        self.at += n;
        Ok(s)
    }
    fn arr<const N: usize>(&mut self) -> Result<[u8; N]> {
        Ok(self.take(N)?.try_into().unwrap())
    }
    fn flag(&mut self, what: &str) -> Result<bool> {
        match self.take(1)?[0] {
            0 => Ok(false),
            1 => Ok(true),
            b => Err(Error::Invalid(format!("bincode: invalid {what} tag {b}"))),
        }
    }
    fn count(&mut self, min: usize) -> Result<usize> {
        let n = u64::from_le_bytes(self.arr()?);
        let left = (self.b.len() - self.at) as u64;
        if (min as u64).checked_mul(n).is_none_or(|need| need > left) {
            return Err(Error::Invalid(format!("bincode: count {n} exceeds the input")));
        }
        Ok(n as usize)
    }
    fn bytes(&mut self) -> Result<Vec<u8>> {
        let n = self.count(1)?;
        Ok(self.take(n)?.to_vec())
    }
    fn string(&mut self) -> Result<String> {
        String::from_utf8(self.bytes()?).map_err(|_| Error::Invalid("bincode: invalid UTF-8".into()))
    }
    fn nest<T>(&mut self, f: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        self.depth += 1;
        if self.depth > MAX_DEPTH {
            return Err(Error::Invalid(format!("bincode: nesting deeper than {MAX_DEPTH}")));
        }
        let r = f(self);
        self.depth -= 1;
        r
    }

    fn value(&mut self, t: &Sig) -> Result<Value> {
        Ok(match t {
            Sig::Byte => Value::Byte(self.take(1)?[0]),
            Sig::Bool => Value::Bool(self.flag("bool")?),
            Sig::I16 => Value::I16(i16::from_le_bytes(self.arr()?)),
            Sig::U16 => Value::U16(u16::from_le_bytes(self.arr()?)),
            Sig::I32 => Value::I32(i32::from_le_bytes(self.arr()?)),
            Sig::U32 => Value::U32(u32::from_le_bytes(self.arr()?)),
            Sig::I64 => Value::I64(i64::from_le_bytes(self.arr()?)),
            Sig::U64 => Value::U64(u64::from_le_bytes(self.arr()?)),
            Sig::F64 => Value::F64(f64::from_le_bytes(self.arr()?)),
            Sig::Str => Value::Str(self.string()?),
            Sig::Path => Value::Path(self.string()?),
            Sig::Signature => Value::Signature(self.string()?),
            Sig::Fd => self.fd()?,
            Sig::Array(e) if **e == Sig::Byte => Value::Array(Sig::Byte, self.bytes()?.into_iter().map(Value::Byte).collect()),
            Sig::Array(e) => {
                let n = self.count(min_bytes(e))?;
                Value::Array((**e).clone(), self.nest(|r| (0..n).map(|_| r.value(e)).collect::<Result<Vec<_>>>())?)
            }
            Sig::Dict(k, v) => {
                let n = self.count(min_bytes(k) + min_bytes(v))?;
                let entries = self.nest(|r| (0..n).map(|_| Ok((r.value(k)?, r.value(v)?))).collect::<Result<Vec<_>>>())?;
                Value::Dict((**k).clone(), (**v).clone(), entries)
            }
            Sig::Struct(fs) => Value::Struct(fs.iter().map(|f| self.value(f)).collect::<Result<Vec<_>>>()?),
            Sig::Variant => Value::Variant(Box::new(self.nest(|r| r.variant())?)),
        })
    }

    #[cfg(unix)]
    fn fd(&mut self) -> Result<Value> {
        let id = u32::from_le_bytes(self.arr()?);
        let Some(resolve) = self.fd_in.as_mut() else { return Err(Error::Unsupported("unix fd passing (h) without an fd table".into())) };
        self.fds.push(resolve(id)?);
        Ok(Value::Fd(self.fds.len() as u32 - 1))
    }
    #[cfg(not(unix))]
    fn fd(&mut self) -> Result<Value> {
        Err(Error::Unsupported("unix fd passing (h)".into()))
    }

    /// A `DBusValue`: the content of a variant.
    fn variant(&mut self) -> Result<Value> {
        let tag = u32::from_le_bytes(self.arr()?);
        let sig_of = |s: String| Sig::parse_single(&s).map_err(|e| Error::Invalid(format!("DBusValue: {e}")));
        Ok(match tag {
            0 => Value::Bool(self.flag("bool")?),
            1 => Value::Byte(self.take(1)?[0]),
            2 => Value::I16(i16::from_le_bytes(self.arr()?)),
            3 => Value::U16(u16::from_le_bytes(self.arr()?)),
            4 => Value::I32(i32::from_le_bytes(self.arr()?)),
            5 => Value::U32(u32::from_le_bytes(self.arr()?)),
            6 => Value::I64(i64::from_le_bytes(self.arr()?)),
            7 => Value::U64(u64::from_le_bytes(self.arr()?)),
            8 => Value::F64(f64::from_le_bytes(self.arr()?)),
            9 => Value::Str(self.string()?),
            10 => Value::Path(self.string()?),
            11 => Value::Signature(self.string()?),
            12 => Value::Array(Sig::Byte, self.bytes()?.into_iter().map(Value::Byte).collect()),
            13 => {
                let elem = sig_of(self.string()?)?;
                let n = self.count(5)?;
                Value::Array(elem, self.nest(|r| (0..n).map(|_| r.variant()).collect::<Result<Vec<_>>>())?)
            }
            14 => {
                let k = sig_of(self.string()?)?;
                let v = sig_of(self.string()?)?;
                let n = self.count(10)?;
                let entries = self.nest(|r| (0..n).map(|_| Ok((r.variant()?, r.variant()?))).collect::<Result<Vec<_>>>())?;
                Value::Dict(k, v, entries)
            }
            15 => {
                let n = self.count(5)?;
                Value::Struct(self.nest(|r| (0..n).map(|_| r.variant()).collect::<Result<Vec<_>>>())?)
            }
            16 => {
                if !self.flag("option")? {
                    return Err(Error::Invalid("DBusValue: a variant case without a value".into()));
                }
                Value::Variant(Box::new(self.nest(|r| r.variant())?))
            }
            // Send only. Older generated readers cannot take ownership of a descriptor in a variant.
            17 => self.fd()?,
            t => return Err(Error::Invalid(format!("bincode: invalid DBusValue tag {t}"))),
        })
    }
}

#[derive(Default)]
struct Out<'a> {
    b: Vec<u8>,
    /// The descriptors of the message being read, and what gives each a handle of the caller's table.
    #[cfg(unix)]
    fds: &'a [crate::Fd],
    #[cfg(unix)]
    register: Option<&'a mut dyn FnMut(&crate::Fd) -> u32>,
    #[cfg(not(unix))]
    _p: std::marker::PhantomData<&'a ()>,
}

impl Out<'_> {
    fn new() -> Self {
        Out {
            b: Vec::new(),
            #[cfg(unix)]
            fds: &[],
            #[cfg(unix)]
            register: None,
            #[cfg(not(unix))]
            _p: std::marker::PhantomData,
        }
    }
    fn u64(&mut self, n: usize) {
        self.b.extend_from_slice(&(n as u64).to_le_bytes());
    }
    fn str(&mut self, s: &str) {
        self.u64(s.len());
        self.b.extend_from_slice(s.as_bytes());
    }
    fn bytes_of(&mut self, items: &[Value]) -> Result<()> {
        self.u64(items.len());
        for x in items {
            match x {
                Value::Byte(b) => self.b.push(*b),
                _ => return Err(Error::Invalid("an ay element is not a byte".into())),
            }
        }
        Ok(())
    }

    #[cfg(unix)]
    fn fd(&mut self, i: u32) -> Result<()> {
        let fd = self.fds.get(i as usize).ok_or_else(|| Error::Wire(format!("an h value indexes fd {i}, the message carries {}", self.fds.len())))?;
        let Some(register) = self.register.as_mut() else { return Err(Error::Unsupported("unix fd passing (h) without an fd table".into())) };
        let id = register(fd);
        self.b.extend_from_slice(&id.to_le_bytes());
        Ok(())
    }
    #[cfg(not(unix))]
    fn fd(&mut self, _: u32) -> Result<()> {
        Err(Error::Unsupported("unix fd passing (h)".into()))
    }

    /// `v` as Bincode of its D-Bus type (the shape [`In::value`] reads).
    fn value(&mut self, v: &Value) -> Result<()> {
        match v {
            Value::Byte(x) => self.b.push(*x),
            Value::Bool(x) => self.b.push(*x as u8),
            Value::I16(x) => self.b.extend_from_slice(&x.to_le_bytes()),
            Value::U16(x) => self.b.extend_from_slice(&x.to_le_bytes()),
            Value::I32(x) => self.b.extend_from_slice(&x.to_le_bytes()),
            Value::U32(x) => self.b.extend_from_slice(&x.to_le_bytes()),
            Value::I64(x) => self.b.extend_from_slice(&x.to_le_bytes()),
            Value::U64(x) => self.b.extend_from_slice(&x.to_le_bytes()),
            Value::F64(x) => self.b.extend_from_slice(&x.to_le_bytes()),
            Value::Str(s) | Value::Path(s) | Value::Signature(s) => self.str(s),
            Value::Fd(i) => self.fd(*i)?,
            Value::Array(Sig::Byte, items) => self.bytes_of(items)?,
            Value::Array(_, items) => {
                self.u64(items.len());
                for x in items {
                    self.value(x)?;
                }
            }
            Value::Dict(_, _, entries) => {
                self.u64(entries.len());
                for (k, x) in entries {
                    self.value(k)?;
                    self.value(x)?;
                }
            }
            Value::Struct(fs) => {
                for x in fs {
                    self.value(x)?;
                }
            }
            Value::Variant(inner) => self.variant(inner)?,
        }
        Ok(())
    }

    /// `v` (a variant's content) as a `DBusValue`.
    fn variant(&mut self, v: &Value) -> Result<()> {
        let tag = |o: &mut Out, t: u32| o.b.extend_from_slice(&t.to_le_bytes());
        match v {
            Value::Bool(_) => tag(self, 0),
            Value::Byte(_) => tag(self, 1),
            Value::I16(_) => tag(self, 2),
            Value::U16(_) => tag(self, 3),
            Value::I32(_) => tag(self, 4),
            Value::U32(_) => tag(self, 5),
            Value::I64(_) => tag(self, 6),
            Value::U64(_) => tag(self, 7),
            Value::F64(_) => tag(self, 8),
            Value::Str(_) => tag(self, 9),
            Value::Path(_) => tag(self, 10),
            Value::Signature(_) => tag(self, 11),
            Value::Fd(i) => {
                tag(self, 17);
                return self.fd(*i);
            }
            Value::Array(Sig::Byte, items) => {
                tag(self, 12);
                return self.bytes_of(items);
            }
            Value::Array(e, items) => {
                tag(self, 13);
                self.str(&e.to_string());
                self.u64(items.len());
                for x in items {
                    self.variant(x)?;
                }
                return Ok(());
            }
            Value::Dict(k, val, entries) => {
                tag(self, 14);
                self.str(&k.to_string());
                self.str(&val.to_string());
                self.u64(entries.len());
                for (x, y) in entries {
                    self.variant(x)?;
                    self.variant(y)?;
                }
                return Ok(());
            }
            Value::Struct(fs) => {
                tag(self, 15);
                self.u64(fs.len());
                for x in fs {
                    self.variant(x)?;
                }
                return Ok(());
            }
            Value::Variant(inner) => {
                tag(self, 16);
                self.b.push(1);
                return self.variant(inner);
            }
        }
        self.value(v)
    }
}

fn decode_values<'a>(
    signature: &str,
    input: &'a [u8],
    #[cfg(unix)] resolve: Option<&'a mut dyn FnMut(u32) -> Result<crate::Fd>>,
) -> Result<(Vec<Value>, Vec<crate::Fd>)> {
    let sigs = sig::parse(signature)?;
    let mut r = In::new(input);
    #[cfg(unix)]
    {
        r.fd_in = resolve;
    }
    let values = sigs.iter().map(|t| r.value(t)).collect::<Result<Vec<_>>>()?;
    if r.at != input.len() {
        return Err(Error::Invalid("bincode: trailing bytes".into()));
    }
    Ok((values, r.fds))
}

/// Bincode-LE `input` of the types `signature` → the values (all of `input` must be used).
pub fn values_from_bincode(signature: &str, input: &[u8]) -> Result<Vec<Value>> {
    #[cfg(unix)]
    return decode_values(signature, input, None).map(|(v, _)| v);
    #[cfg(not(unix))]
    return decode_values(signature, input).map(|(v, _)| v);
}

/// Values → Bincode-LE (each value by its own type).
pub fn values_to_bincode(values: &[Value]) -> Result<Vec<u8>> {
    let mut o = Out::new();
    for v in values {
        o.value(v)?;
    }
    Ok(o.b)
}

/// Values → Bincode-LE where `h` is allowed (each `h` registered through `register`).
#[cfg(unix)]
pub fn values_to_bincode_fds(values: &[Value], fds: &[crate::Fd], register: &mut dyn FnMut(&crate::Fd) -> u32) -> Result<Vec<u8>> {
    let mut o = Out::new();
    o.fds = fds;
    o.register = Some(register);
    for v in values {
        o.value(v)?;
    }
    Ok(o.b)
}

/// Bincode-LE `input` of the types `signature` → the values and referenced descriptors.
#[cfg(unix)]
pub fn values_from_bincode_fds(signature: &str, input: &[u8], resolve: &mut dyn FnMut(u32) -> Result<crate::Fd>) -> Result<(Vec<Value>, Vec<crate::Fd>)> {
    decode_values(signature, input, Some(resolve))
}

/// [`body_from_bincode`] where `h` is allowed: each `h` is a u32 handle `resolve` turns into the descriptor to send; the
/// body's `h` values index the returned list (in order of appearance).
#[cfg(unix)]
pub fn body_from_bincode_fds(signature: &str, input: &[u8], resolve: &mut dyn FnMut(u32) -> Result<crate::Fd>) -> Result<(Vec<u8>, Vec<crate::Fd>)> {
    let (values, fds) = decode_values(signature, input, Some(resolve))?;
    Ok((wire::encode_body(&values)?, fds))
}

/// [`body_to_bincode`] where `h` is allowed: the body's `h` values index `fds` (the message's descriptors); each is written
/// as the u32 handle `register` gives it.
#[cfg(unix)]
pub fn body_to_bincode_fds(signature: &str, body: &[u8], big_endian: bool, fds: &[crate::Fd], register: &mut dyn FnMut(&crate::Fd) -> u32) -> Result<Vec<u8>> {
    let mut o = Out::new();
    o.fds = fds;
    o.register = Some(register);
    // a lone `ay` (a picture, a file) is copied as it is rather than through one value a byte
    if signature == "ay" {
        let mut d = wire::Decoder::new(body, big_endian);
        let mut len = 0;
        d.array(&Sig::Byte, |d| d.u8().map(|_| len += 1))?;
        if d.at == body.len() {
            o.u64(len);
            o.b.extend_from_slice(&body[body.len() - len..]);
            return Ok(o.b);
        }
    }
    for v in wire::decode_body(signature, body, big_endian)? {
        o.value(&v)?;
    }
    Ok(o.b)
}

/// Bincode-LE in-arguments → a little-endian D-Bus body of `signature`.
pub fn body_from_bincode(signature: &str, input: &[u8]) -> Result<Vec<u8>> {
    wire::encode_body(&values_from_bincode(signature, input)?)
}

/// A D-Bus body of `signature` (either byte order) → the Bincode-LE a generated `.gen.ts` reads.
pub fn body_to_bincode(signature: &str, body: &[u8], big_endian: bool) -> Result<Vec<u8>> {
    values_to_bincode(&wire::decode_body(signature, body, big_endian)?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hand_checked_vectors() {
        // (s "hi", u 7) → str = u64 2 + "hi", u32 7
        assert_eq!(values_to_bincode(&[Value::str("hi"), Value::U32(7)]).unwrap(), [2, 0, 0, 0, 0, 0, 0, 0, b'h', b'i', 7, 0, 0, 0]);
        // ay [1, 2] → bytes
        let ay = Value::Array(Sig::Byte, vec![Value::Byte(1), Value::Byte(2)]);
        assert_eq!(values_to_bincode(&[ay]).unwrap(), [2, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
        // a{sv} {"modal": <true>} → map count 1, "modal", DBusValue bool (tag 0) 1
        let d = Value::Dict(Sig::Str, Sig::Variant, vec![(Value::str("modal"), Value::variant(Value::Bool(true)))]);
        let mut want = vec![1, 0, 0, 0, 0, 0, 0, 0, 5, 0, 0, 0, 0, 0, 0, 0];
        want.extend_from_slice(b"modal");
        want.extend_from_slice(&[0, 0, 0, 0, 1]);
        assert_eq!(values_to_bincode(std::slice::from_ref(&d)).unwrap(), want);
        assert_eq!(values_from_bincode("a{sv}", &want).unwrap(), vec![d]);
        // v holding a(ss) [("a","b")] → tag 13, elem sig "(ss)", count 1, struct case 15 with 2 string variants
        let v = Value::variant(Value::Array(Sig::Struct(vec![Sig::Str, Sig::Str]), vec![Value::Struct(vec![Value::str("a"), Value::str("b")])]));
        let b = values_to_bincode(std::slice::from_ref(&v)).unwrap();
        let mut want = vec![13, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0];
        want.extend_from_slice(b"(ss)");
        want.extend_from_slice(&[1, 0, 0, 0, 0, 0, 0, 0, 15, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0]);
        want.extend_from_slice(&[9, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, b'a', 9, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, b'b']);
        assert_eq!(b, want);
        assert_eq!(values_from_bincode("v", &b).unwrap(), vec![v]);
    }

    #[test]
    fn a_portal_call_body_end_to_end() {
        // OpenFile(parent_window s "", title s "Open", options a{sv} {"multiple": <true>}) as the .gen.ts writes it
        let mut bin = vec![0u8; 8];
        bin.extend_from_slice(&[4, 0, 0, 0, 0, 0, 0, 0]);
        bin.extend_from_slice(b"Open");
        bin.extend_from_slice(&[1, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0]);
        bin.extend_from_slice(b"multiple");
        bin.extend_from_slice(&[0, 0, 0, 0, 1]);
        let body = body_from_bincode("ssa{sv}", &bin).unwrap();
        let want = wire::encode_body(&[
            Value::str(""),
            Value::str("Open"),
            Value::Dict(Sig::Str, Sig::Variant, vec![(Value::str("multiple"), Value::variant(Value::Bool(true)))]),
        ])
        .unwrap();
        assert_eq!(body, want);
        assert_eq!(body_to_bincode("ssa{sv}", &body, false).unwrap(), bin);
    }

    #[test]
    fn refuses_bad_bincode() {
        assert!(values_from_bincode("b", &[2]).is_err());
        assert!(values_from_bincode("s", &[0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0]).is_err(), "count bound");
        assert!(values_from_bincode("s", &[1, 0, 0, 0, 0, 0, 0, 0, 0xff]).is_err(), "UTF-8");
        assert!(values_from_bincode("v", &[99, 0, 0, 0]).is_err(), "tag");
        assert!(values_from_bincode("v", &[16, 0, 0, 0, 0]).is_err(), "empty nested variant");
        assert!(values_from_bincode("u", &[1, 0, 0, 0, 9]).is_err(), "trailing");
        assert!(values_from_bincode("h", &[1, 0, 0, 0]).is_err(), "fds");
        // a DBusValue array whose items do not have its element signature fails when marshalled
        let bad = values_from_bincode("v", &[13, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, b'i', 1, 0, 0, 0, 0, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]).unwrap();
        assert!(wire::encode_body(&bad).is_err());
    }
}
