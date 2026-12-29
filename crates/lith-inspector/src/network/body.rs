//! One byte budget across all isolates, including in-flight responses.
//! Only the inspector worker inflates data. It never polls a business stream.
#[cfg(test)]
use crate::Fields;
use crate::{value, Value};
use base64::{engine::general_purpose::STANDARD, Engine};
use flate2::{read::MultiGzDecoder, Decompress, FlushDecompress, Status};
use lru::LruCache;
use parking_lot::Mutex;
use std::{
    io::Read,
    num::NonZeroUsize,
    sync::LazyLock,
};

const RESOURCE: usize = 8 << 20;
const TOTAL: usize = 64 << 20;
pub(super) static POOL: LazyLock<Mutex<Pool>> = LazyLock::new(|| Mutex::new(Pool::new(TOTAL)));

enum Body {
    Pending(Vec<u8>),
    Ready(Vec<u8>, bool),
    Error(&'static str),
}
impl Body {
    fn size(&self) -> usize {
        match self {
            Self::Pending(v) | Self::Ready(v, _) => v.capacity(),
            Self::Error(_) => 0,
        }
    }
}
pub(super) struct Pool {
    entries: LruCache<String, Body>,
    used: usize,
    limit: usize,
}
impl Pool {
    fn new(limit: usize) -> Self {
        Self {
            entries: LruCache::new(NonZeroUsize::new(16384).unwrap()),
            used: 0,
            limit,
        }
    }
    fn put(&mut self, id: String, body: Body) {
        self.used += body.size();
        if let Some((_, old)) = self.entries.push(id, body) {
            self.used -= old.size();
        }
        while self.used > self.limit {
            self.used -= self.entries.pop_lru().unwrap().1.size();
        }
    }
    fn take(&mut self, id: &str) -> Option<Body> {
        let body = self.entries.pop(id)?;
        self.used -= body.size();
        Some(body)
    }
    pub(super) fn begin(&mut self, id: String) {
        self.put(id, Body::Pending(Vec::new()));
    }
    pub(super) fn append(&mut self, id: &str, bytes: &[u8]) {
        let Some(Body::Pending(v)) = self.entries.peek_mut(id) else {
            return;
        };
        if v.len() + bytes.len() > RESOURCE {
            self.fail(id, "Response exceeded capture limit");
            return;
        }
        let old = v.capacity();
        v.extend_from_slice(bytes);
        self.used += v.capacity() - old;
        self.entries.promote(id);
        while self.used > self.limit {
            self.used -= self.entries.pop_lru().unwrap().1.size();
        }
    }
    pub(super) fn fail(&mut self, id: &str, reason: &'static str) {
        self.put(id.to_owned(), Body::Error(reason));
    }
    pub(super) fn get(&mut self, id: &str) -> Result<Value, &'static str> {
        match self.entries.get(id) {
            Some(Body::Ready(bytes, text)) => {
                if let Some(body) = std::str::from_utf8(bytes).ok().filter(|_| *text) {
                    return Ok(value!({"body":body,"base64Encoded":false}));
                }
                Ok(value!({"body":STANDARD.encode(bytes),"base64Encoded":true}))
            }
            Some(Body::Error(reason)) => Err(reason),
            Some(Body::Pending(_)) => Err("Response is still loading"),
            None => Err("Response was evicted or never captured"),
        }
    }
}
pub(super) fn finish(id: &str, encoding: &str, text: bool) -> usize {
    let mut pool = POOL.lock();
    if !matches!(pool.entries.peek(id), Some(Body::Pending(_))) {
        return 0;
    }
    let Some(Body::Pending(bytes)) = pool.take(id) else {
        unreachable!()
    };
    drop(pool);
    match decode(bytes, encoding) {
        Ok(bytes) => {
            let len = bytes.len();
            POOL.lock()
                .put(id.into(), Body::Ready(bytes, text));
            len
        }
        Err(reason) => {
            POOL.lock().fail(id, reason);
            0
        }
    }
}
fn decode(bytes: Vec<u8>, encoding: &str) -> Result<Vec<u8>, &'static str> {
    if bytes.is_empty() || matches!(encoding, "" | "identity") {
        return Ok(bytes);
    }
    let input = bytes.as_slice();
    let decoder: Box<dyn Read + '_> = match encoding {
        "gzip" | "x-gzip" => Box::new(MultiGzDecoder::new(input)),
        "deflate" => return inflate(input),
        "br" => Box::new(brotli::Decompressor::new(input, 8192)),
        _ => return Err("Unsupported response encoding"),
    };
    let mut out = Vec::new();
    decoder
        .take((RESOURCE + 1) as u64)
        .read_to_end(&mut out)
        .map_err(|_| "Invalid compressed response")?;
    if out.len() > RESOURCE {
        return Err("Response exceeded inflation limit");
    }
    Ok(out)
}

// The Read adapter accepts premature EOF. Require an actual end marker
// before making a zlib or raw deflate body available to DevTools.
fn inflate(input: &[u8]) -> Result<Vec<u8>, &'static str> {
    let zlib = input.len() >= 2
        && input[0] & 15 == 8
        && u16::from_be_bytes([input[0], input[1]]).is_multiple_of(31);
    let mut decoder = Decompress::new(zlib);
    let mut out = Vec::new();
    let mut block = [0; 16384];
    loop {
        let before = decoder.total_in() as usize;
        let status = decoder
            .decompress(&input[before..], &mut block, FlushDecompress::None)
            .map_err(|_| "Invalid deflate response")?;
        let end = decoder.total_out() as usize;
        if end > RESOURCE {
            return Err("Response exceeded inflation limit");
        }
        if end == out.len() && before == decoder.total_in() as usize && status != Status::StreamEnd
        {
            return Err("Incomplete deflate response");
        }
        out.extend_from_slice(&block[..end - out.len()]);
        if status == Status::StreamEnd {
            return if decoder.total_in() as usize == input.len() {
                Ok(out)
            } else {
                Err("Trailing deflate data")
            };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    #[test]
    fn eviction_and_partial_bodies() {
        let mut p = Pool::new(16);
        for id in ["a", "b"] {
            p.put(id.into(), Body::Ready(vec![1; 8], false));
        }
        assert_eq!(p.get("a").unwrap().field("base64Encoded"), &value!(true));
        p.begin("c".into());
        p.append("c", &[2; 8]);
        assert!(p.get("b").unwrap_err().contains("evicted"));
        assert!(p.get("a").is_ok());
        assert!(p.get("c").is_err());
        p.append("c", &vec![0; RESOURCE]);
        assert!(p.get("c").unwrap_err().contains("limit"));
    }
    #[test]
    fn bounded_decoders() {
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), Default::default());
        gzip.write_all(&vec![0; RESOURCE + 1]).unwrap();
        assert!(decode(gzip.finish().unwrap(), "gzip")
            .unwrap_err()
            .contains("inflation"));
        assert!(decode(vec![0, 1], "gzip").is_err());
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), Default::default());
        z.write_all(b"hello").unwrap();
        let mut encoded = z.finish().unwrap();
        assert_eq!(decode(encoded.clone(), "deflate").unwrap(), b"hello");
        encoded.pop();
        assert!(decode(encoded, "deflate").is_err());
        let mut raw = flate2::write::DeflateEncoder::new(Vec::new(), Default::default());
        raw.write_all(b"raw").unwrap();
        assert_eq!(decode(raw.finish().unwrap(), "deflate").unwrap(), b"raw");
        let mut br = Vec::new();
        {
            let mut w = brotli::CompressorWriter::new(&mut br, 4096, 4, 20);
            w.write_all(b"hello").unwrap();
        }
        assert_eq!(decode(br, "br").unwrap(), b"hello");
    }
}
