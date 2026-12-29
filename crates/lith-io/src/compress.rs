//! Compression and decompression of whole buffers (feature `compress`; `lith:compress`, packages/std/src/lith/compress.ts):
//! names and formats follow the synchronous `node:zlib` functions: gzip (RFC 1952), zlib (RFC 1950), raw deflate (RFC 1951) both ways, Brotli, Zstandard, CRC-32.
//!
//! The implementation is flate2's pure Rust backend (miniz_oxide), brotli, zstd and crc32fast. **The compressed bytes differ from Node's (zlib)** (also at the same
//! level), but the formats are the same and each side decompresses the other's; where byte equality matters only the decompressed content can be compared. Corrupt or truncated input reports
//! [`Error`] (like Node's `Z_DATA_ERROR` / `unexpected end of file`).
//! `max` is the output limit (Node's `maxOutputLength`); exceeding it reports `ERR_BUFFER_TOO_LARGE`. Bytes after the end of a stream: ignored for zlib and raw deflate;
//! for gzip see [`Members`].
#![forbid(unsafe_code)]

use std::io::{BufRead, Read, Write};

use flate2::Compression;

/// Compression or decompression failure. `code` is Node's error code; `message` is for people (the meaning of Node's zlib error text, not word for word).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub code: &'static str,
    pub message: String,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

pub type Result<T> = std::result::Result<T, Error>;

fn error(what: &str, e: impl std::fmt::Display) -> Error {
    Error { code: "Z_DATA_ERROR", message: format!("{what}: {e}") }
}

/// Compression level: 0 (none) to 9; out-of-range values clamp (Node throws RangeError; the TS side checks first).
fn level(n: u32) -> Compression {
    Compression::new(n.min(9))
}

/// Whole-buffer output: writing into memory cannot fail for the compressor.
fn finish(r: std::io::Result<Vec<u8>>) -> Vec<u8> {
    r.unwrap_or_else(|e| unreachable!("compressing into memory failed: {e}"))
}

/// gzip (RFC 1952): no file name or time in the header (like Node's `gzipSync`; the OS byte may differ).
pub fn gzip(data: &[u8], n: u32) -> Vec<u8> {
    let mut w = flate2::GzBuilder::new().write(Vec::with_capacity(data.len() / 2 + 64), level(n));
    finish(w.write_all(data).and_then(|()| w.finish()))
}

/// zlib (RFC 1950: two-byte header, Adler-32 trailer).
pub fn deflate(data: &[u8], n: u32) -> Vec<u8> {
    let mut w = flate2::write::ZlibEncoder::new(Vec::with_capacity(data.len() / 2 + 64), level(n));
    finish(w.write_all(data).and_then(|()| w.finish()))
}

/// Raw deflate (RFC 1951, no header or checksum).
pub fn deflate_raw(data: &[u8], n: u32) -> Vec<u8> {
    let mut w = flate2::write::DeflateEncoder::new(Vec::with_capacity(data.len() / 2 + 64), level(n));
    finish(w.write_all(data).and_then(|()| w.finish()))
}

/// Reads `r` to the end.
fn read_all(mut r: impl Read, what: &str) -> Result<Vec<u8>> {
    let mut out = Vec::new();
    r.read_to_end(&mut out).map_err(|e| error(what, e))?;
    Ok(out)
}

/// Reads decompressor `r` to the end, at most `max` output bytes.
fn read_max(r: impl Read, what: &str, max: u64) -> Result<Vec<u8>> {
    let out = read_all(r.take(max.saturating_add(1)), what)?;
    if out.len() as u64 > max {
        return Err(Error { code: "ERR_BUFFER_TOO_LARGE", message: format!("Cannot create a Buffer larger than {max} bytes") });
    }
    Ok(out)
}

/// Decompresses concatenated gzip members in turn, reading like Node: a zero byte after a member ends the stream (block alignment padding); any other byte starts the next member.
pub(crate) struct Members<R: BufRead>(Option<flate2::bufread::GzDecoder<R>>);
impl<R: BufRead> Members<R> {
    pub(crate) fn new(input: R) -> Self {
        Self(Some(flate2::bufread::GzDecoder::new(input)))
    }
}
impl<R: BufRead> Read for Members<R> {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        while let Some(member) = &mut self.0 {
            let n = member.read(out)?;
            if n != 0 || out.is_empty() {
                return Ok(n);
            }
            let mut rest = self.0.take().expect("the member just read").into_inner();
            if rest.fill_buf()?.first().is_some_and(|&b| b != 0) {
                self.0 = Some(flate2::bufread::GzDecoder::new(rest));
            }
        }
        Ok(0)
    }
}

/// gzip decompression (Node's `gunzipSync`).
pub fn gunzip(data: &[u8], max: u64) -> Result<Vec<u8>> {
    if data.is_empty() {
        return Err(truncated("gunzip"));
    }
    read_max(Members::new(data), "gunzip", max)
}

/// zlib decompression (Node's `inflateSync`).
pub fn inflate(data: &[u8], max: u64) -> Result<Vec<u8>> {
    if data.is_empty() {
        return Err(truncated("inflate"));
    }
    read_max(flate2::read::ZlibDecoder::new(data), "inflate", max)
}

/// Raw deflate decompression (Node's `inflateRawSync`).
pub fn inflate_raw(data: &[u8], max: u64) -> Result<Vec<u8>> {
    if data.is_empty() {
        return Err(truncated("inflateRaw"));
    }
    read_max(flate2::read::DeflateDecoder::new(data), "inflateRaw", max)
}

/// Empty input is "unexpected end of file" (as in Node). A truncated stream is reported by the decoder.
fn truncated(what: &str) -> Error {
    error(what, "unexpected end of file")
}

pub fn brotli_compress(data: &[u8], quality: u32) -> Result<Vec<u8>> {
    read_all(brotli::CompressorReader::new(data, 4096, quality, 22), "brotliCompress")
}

pub fn brotli_decompress(data: &[u8], max: u64) -> Result<Vec<u8>> {
    read_max(brotli::Decompressor::new(data, 4096), "brotliDecompress", max)
}

pub fn zstd_compress(data: &[u8], level: i32) -> Result<Vec<u8>> {
    zstd::stream::encode_all(data, level).map_err(|e| error("zstdCompress", e))
}

pub fn zstd_decompress(data: &[u8], max: u64) -> Result<Vec<u8>> {
    let decoder = zstd::stream::read::Decoder::new(data).map_err(|e| error("zstdDecompress", e))?;
    read_max(decoder, "zstdDecompress", max)
}

pub use crate::crc32;

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Vec<u8> {
        let mut v = Vec::new();
        for i in 0..20000u32 {
            v.extend_from_slice(format!("line {i} {}\n", i % 7).as_bytes());
        }
        v
    }

    #[test]
    fn round_trips() {
        let data = sample();
        for n in [0, 1, 6, 9] {
            assert_eq!(gunzip(&gzip(&data, n), u64::MAX).unwrap(), data);
            assert_eq!(inflate(&deflate(&data, n), u64::MAX).unwrap(), data);
            assert_eq!(inflate_raw(&deflate_raw(&data, n), u64::MAX).unwrap(), data);
        }
        assert_eq!(brotli_decompress(&brotli_compress(&data, 5).unwrap(), u64::MAX).unwrap(), data);
        assert_eq!(zstd_decompress(&zstd_compress(&data, 3).unwrap(), u64::MAX).unwrap(), data);
        assert!(zstd_decompress(b"invalid", u64::MAX).is_err());
        assert!(gzip(&data, 1).len() < data.len() / 3);
        let max = data.len() as u64 - 1;
        for e in [gunzip(&gzip(&data, 1), max), inflate(&deflate(&data, 1), max), brotli_decompress(&brotli_compress(&data, 1).unwrap(), max), zstd_decompress(&zstd_compress(&data, 1).unwrap(), max)] {
            assert_eq!(e.unwrap_err().code, "ERR_BUFFER_TOO_LARGE");
        }
        assert_eq!(gunzip(&gzip(b"", 1), u64::MAX).unwrap(), b"");
        assert_eq!(inflate_raw(&deflate_raw(b"", 1), u64::MAX).unwrap(), b"");
    }

    #[test]
    fn gzip_members_concatenate() {
        let mut two = gzip(b"ab", 1);
        two.extend(gzip(b"cd", 9));
        assert_eq!(gunzip(&two, u64::MAX).unwrap(), b"abcd");
        // zero bytes after a member are padding, as to Node; anything else there is not
        two.extend([0; 9]);
        assert_eq!(gunzip(&two, u64::MAX).unwrap(), b"abcd");
        two = gzip(b"ab", 1);
        two.extend([1, 2, 3]);
        assert!(gunzip(&two, u64::MAX).is_err());
    }

    #[test]
    fn bad_input_is_an_error() {
        assert!(gunzip(b"", u64::MAX).is_err());
        assert!(gunzip(b"not gzip at all", u64::MAX).is_err());
        assert!(inflate(b"\x78\x9c\xff\xff", u64::MAX).is_err());
        assert!(inflate(b"", u64::MAX).is_err());
        let z = gzip(&sample(), 6);
        assert!(gunzip(&z[..z.len() / 2], u64::MAX).is_err(), "truncated");
        let d = deflate(&sample(), 6);
        assert!(inflate(&d[..d.len() / 2], u64::MAX).is_err(), "truncated");
        let r = deflate_raw(&sample(), 6);
        assert!(inflate_raw(&r[..r.len() / 2], u64::MAX).is_err(), "truncated");
        assert!(brotli_decompress(b"\xff\xff\xff", u64::MAX).is_err());
    }

    // Node: zlib.gzipSync("hello hello hello", { level: 1 }) / zlib.brotliCompressSync("hello hello hello") /
    // zlib.deflateSync(…) — produced by zlib, read here
    #[test]
    fn reads_zlibs_output() {
        let gz = [
            0x1f, 0x8b, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x13, 0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x57, 0xc8, 0x40,
            0x90, 0x00, 0x80, 0x88, 0xf9, 0xe5, 0x11, 0x00, 0x00, 0x00,
        ];
        assert_eq!(gunzip(&gz, u64::MAX).unwrap(), b"hello hello hello");
        let br = [
            0x1b, 0x10, 0x00, 0xf8, 0x8d, 0x94, 0x6e, 0xde, 0x44, 0x55, 0x86, 0x96, 0x6c, 0x20, 0x6f, 0x01, 0x4f, 0x1c, 0x60, 0x1c,
        ];
        assert_eq!(brotli_decompress(&br, u64::MAX).unwrap(), b"hello hello hello");
        let z = [0x78, 0x9c, 0xcb, 0x48, 0xcd, 0xc9, 0xc9, 0x57, 0xc8, 0x40, 0x90, 0x00, 0x3a, 0x2e, 0x06, 0x7d];
        assert_eq!(inflate(&z, u64::MAX).unwrap(), b"hello hello hello");
        assert_eq!(inflate_raw(&z[2..z.len() - 4], u64::MAX).unwrap(), b"hello hello hello");
        let mut trailing = z.to_vec();
        trailing.extend_from_slice(b"xyz");
        assert_eq!(inflate(&trailing, u64::MAX).unwrap(), b"hello hello hello", "bytes after the stream are ignored, as by zlib");
    }

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789", 0), 0xCBF4_3926);
        assert_eq!(crc32(b"", 0), 0);
        assert_eq!(crc32(b"56789", crc32(b"1234", 0)), 0xCBF4_3926);
    }
}
