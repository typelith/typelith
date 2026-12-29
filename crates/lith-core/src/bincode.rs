//! The Bincode-LE cursor and writer of the native `lith bindgen` dispatchers (byte for byte bindgen's
//! `runtime/bincode-le.ts`) and the reply envelope of `runtime/transport.ts` (u8 0 + result, or u8 1 + str code + str
//! message). One copy shared by the JNI (`jni/`) and WinRT (`winrt/`) dispatchers; each adds its own conversions as
//! inherent methods in its `wire.rs` (`prim` for `jvalue`s, `hresult` for HRESULTs).

/// Why a call failed: a `PlatformError` code of the generated module and its message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fail {
    pub code: &'static str,
    pub message: String,
}

impl Fail {
    pub fn new(code: &'static str, message: impl Into<String>) -> Fail { Fail { code, message: message.into() } }
    pub fn internal(message: impl Into<String>) -> Fail { Fail::new("INTERNAL", message) }
    pub fn unsupported(message: impl Into<String>) -> Fail { Fail::new("UNSUPPORTED_OPTION", message) }
}

pub type Result<T> = std::result::Result<T, Fail>;

fn bad(what: &str) -> Fail { Fail::internal(format!("bincode: {what}")) }

/// A cursor over a request (or a batch program).
pub struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    pub fn new(bytes: &'a [u8]) -> Reader<'a> { Reader { bytes, at: 0 } }
    pub fn remaining(&self) -> usize { self.bytes.len() - self.at }
    pub fn is_empty(&self) -> bool { self.at == self.bytes.len() }
    pub fn end(&self) -> Result<()> { if self.is_empty() { Ok(()) } else { Err(bad("trailing bytes in the request")) } }
    pub fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        if n > self.remaining() {
            return Err(bad("unexpected end of the request"));
        }
        let s = &self.bytes[self.at..self.at + n];
        self.at += n;
        Ok(s)
    }
    pub fn array<const N: usize>(&mut self) -> Result<[u8; N]> { Ok(self.take(N)?.try_into().expect("N bytes")) }
    pub fn u8(&mut self) -> Result<u8> { Ok(self.take(1)?[0]) }
    pub fn u32(&mut self) -> Result<u32> { Ok(u32::from_le_bytes(self.array()?)) }
    pub fn u64(&mut self) -> Result<u64> { Ok(u64::from_le_bytes(self.array()?)) }
    /// `n` (≤ 8) raw bytes as the low bytes of a word (a fixed-width scalar of that size).
    pub fn fixed(&mut self, n: usize) -> Result<u64> {
        let mut b = [0u8; 8];
        b[..n].copy_from_slice(self.take(n)?);
        Ok(u64::from_le_bytes(b))
    }
    /// A u64 count of items at least `min` bytes each that fit in what is left (no allocation from a corrupt count).
    pub fn count(&mut self, min: usize) -> Result<usize> {
        let n = self.u64()?;
        if n.saturating_mul(min.max(1) as u64) > self.remaining() as u64 {
            return Err(bad(&format!("count {n} exceeds the request")));
        }
        Ok(n as usize)
    }
    pub fn bytes(&mut self) -> Result<&'a [u8]> {
        let n = self.count(1)?;
        self.take(n)
    }
    pub fn str(&mut self) -> Result<&'a str> {
        std::str::from_utf8(self.bytes()?).map_err(|_| bad("invalid UTF-8 (an unpaired surrogate only crosses to a UTF-16 platform)"))
    }
    /// A string for a UTF-16 platform, as TS has it: `str`, plus unpaired surrogates in their three-byte form (WTF-8).
    pub fn utf16(&mut self) -> Result<Vec<u16>> {
        let mut rest = self.bytes()?;
        let mut out = Vec::new();
        loop {
            let at = match std::str::from_utf8(rest) {
                Ok(s) => return Ok(out.into_iter().chain(s.encode_utf16()).collect()),
                Err(e) => e.valid_up_to(),
            };
            out.extend(std::str::from_utf8(&rest[..at]).map_err(|_| bad("invalid UTF-8"))?.encode_utf16());
            match rest[at..] {
                [0xed, b @ 0xa0..=0xbf, c @ 0x80..=0xbf, ..] => out.push(0xd800 | (u16::from(b & 0x1f) << 6) | u16::from(c & 0x3f)),
                _ => return Err(bad("invalid UTF-8")),
            }
            rest = &rest[at + 3..];
        }
    }
}

/// A reply (or a callback's arguments) being written.
#[derive(Debug, Default)]
pub struct Writer(pub Vec<u8>);

impl Writer {
    /// A reply that starts with the ok status byte.
    pub fn ok() -> Writer { Writer(vec![0]) }
    pub fn u8(&mut self, v: u8) { self.0.push(v); }
    pub fn u32(&mut self, v: u32) { self.0.extend_from_slice(&v.to_le_bytes()); }
    pub fn u64(&mut self, v: u64) { self.0.extend_from_slice(&v.to_le_bytes()); }
    /// The low `n` bytes of `v`.
    pub fn fixed(&mut self, v: u64, n: usize) { self.0.extend_from_slice(&v.to_le_bytes()[..n]); }
    pub fn bytes(&mut self, b: &[u8]) {
        self.u64(b.len() as u64);
        self.0.extend_from_slice(b);
    }
    pub fn str(&mut self, s: &str) { self.bytes(s.as_bytes()); }
    /// A platform (UTF-16) string; an unpaired surrogate takes its three-byte form (WTF-8), never U+FFFD.
    pub fn utf16(&mut self, units: &[u16]) {
        let mut out = Vec::with_capacity(units.len());
        for c in char::decode_utf16(units.iter().copied()) {
            match c {
                Ok(c) => out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes()),
                Err(e) => {
                    let u = e.unpaired_surrogate();
                    out.extend_from_slice(&[0xed, 0x80 | ((u >> 6) & 0x3f) as u8, 0x80 | (u & 0x3f) as u8]);
                }
            }
        }
        self.bytes(&out);
    }
}

pub fn envelope_ok(result: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(1 + result.len());
    out.push(0);
    out.extend_from_slice(result);
    out
}

pub fn envelope_err(f: &Fail) -> Vec<u8> {
    let mut w = Writer(vec![1]);
    w.str(f.code);
    w.str(&f.message);
    w.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_refusals() {
        let mut w = Writer::ok();
        w.u8(7);
        w.u32(0x0102_0304);
        w.u64(u64::MAX - 1);
        w.fixed(0xaabb_ccdd, 2);
        w.str("héllo");
        w.bytes(&[1, 2, 3]);
        let mut r = Reader::new(&w.0);
        assert_eq!((r.u8().unwrap(), r.u8().unwrap(), r.u32().unwrap(), r.u64().unwrap()), (0, 7, 0x0102_0304, u64::MAX - 1));
        assert_eq!(r.fixed(2).unwrap(), 0xccdd);
        assert_eq!(r.str().unwrap(), "héllo");
        assert_eq!(r.bytes().unwrap(), &[1, 2, 3]);
        r.end().unwrap();
        assert!(r.u8().unwrap_err().message.contains("unexpected end"));
        // a count larger than what is left is refused before anything is allocated
        let mut huge = Writer::default();
        huge.u64(1 << 40);
        assert!(Reader::new(&huge.0).count(1).unwrap_err().message.contains("exceeds"));
        assert!(Reader::new(&[1, 0, 0, 0, 0, 0, 0, 0, 0xff]).str().unwrap_err().message.contains("UTF-8"));
        assert!(Reader::new(&[0]).end().unwrap_err().message.contains("trailing"));
        // a UTF-16 platform's string keeps its unpaired surrogates both ways; `str` refuses them
        let units = [0x61, 0xdc00, 0x00e9, 0xd83d, 0xde00, 0xd800];
        let mut w = Writer::default();
        w.utf16(&units);
        assert_eq!(Reader::new(&w.0).utf16().unwrap(), units);
        assert!(Reader::new(&w.0).str().is_err());
        assert!(Reader::new(&[1, 0, 0, 0, 0, 0, 0, 0, 0xff]).utf16().is_err());
        assert_eq!(envelope_ok(&[5]), vec![0, 5]);
        let e = envelope_err(&Fail::unsupported("x"));
        let mut r = Reader::new(&e[1..]);
        assert_eq!((e[0], r.str().unwrap(), r.str().unwrap()), (1, "UNSUPPORTED_OPTION", "x"));
    }
}
