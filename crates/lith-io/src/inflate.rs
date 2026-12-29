//! RFC 1951 (deflate) decompression where the output length must equal exactly the `size` the caller gives (total scanline length of a PNG, the original size in a zip central directory): more or less is an error.
//! Two users: Lapis PNG ([`zlib`], with the RFC 1950 header) and VFS zip entries ([`inflate`], raw deflate).
//! Decoding is miniz_oxide (flate2's pure Rust backend, the version lith:compress uses); this file keeps only the zlib
//! header check and the "exactly `size` bytes" contract.
#![forbid(unsafe_code)]

/// Compressed data corrupt or truncated, or the decompressed length differs from the given one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Error;

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("invalid deflate data")
    }
}

impl std::error::Error for Error {}

type Result<T> = std::result::Result<T, Error>;

/// Decompresses a zlib stream (RFC 1950: 2-byte header, no preset dictionary; the trailing Adler-32 is not checked, as in UiImage) into exactly `cap` bytes.
pub fn zlib(data: &[u8], cap: usize) -> Result<Vec<u8>> {
    if data.len() < 2
        || data[0] & 15 != 8
        || (u32::from(data[0]) * 256 + u32::from(data[1])) % 31 != 0
        || data[1] & 32 != 0
    {
        return Err(Error);
    }
    inflate(&data[2..], cap)
}

/// Decompresses a raw deflate stream (RFC 1951) into exactly `cap` bytes.
pub fn inflate(data: &[u8], cap: usize) -> Result<Vec<u8>> {
    match miniz_oxide::inflate::decompress_to_vec_with_limit(data, cap) {
        Ok(out) if out.len() == cap => Ok(out),
        _ => Err(Error),
    }
}
