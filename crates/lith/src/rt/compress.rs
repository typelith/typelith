//! Separate compression leaves so link-time garbage collection can discard codecs.
#![forbid(unsafe_code)]
use crate::SysError;
use lith_io::compress;

#[lith::class]
#[repr(C)]
pub struct Compress {}

fn failed(e: compress::Error) -> SysError {
    SysError::new(e.code, "decompress", e.message)
}

#[cfg(feature = "tokio")]
async fn blocking(work: impl FnOnce() -> Result<Vec<u8>, SysError> + Send + 'static) -> Result<Vec<u8>, SysError> {
    lith_core::exec::shared_runtime().spawn_blocking(work).await
        .map_err(|e| SysError::new("EIO", "compress", e.to_string()))?
}

// Expand whole impls so lith::methods sees each monomorphic signature.
macro_rules! codecs {
    ($($name:ident => $sync:ident($data:ident $(, $level:ident: $ty:ident)?) $body:block)*) => {
        #[lith::methods]
        impl Compress {
            #[lith::fast]
            #[lith::inlinable]
            pub fn crc32(data: &[u8], initial: u32) -> u32 { compress::crc32(data, initial) }
            $(pub fn $sync($data: &[u8] $(, $level: $ty)?) -> Result<Vec<u8>, SysError> $body)*
        }
        #[cfg(feature = "tokio")]
        #[lith::methods]
        impl Compress {
            $(pub async fn $name(data: Vec<u8> $(, $level: $ty)?) -> Result<Vec<u8>, SysError> {
                blocking(move || Self::$sync(&data $(, $level)?)).await
            })*
        }
    };
}

codecs! {
    gzip => gzip_sync(data, level: u32) { Ok(compress::gzip(data, level)) }
    gunzip => gunzip_sync(data, max: f64) { compress::gunzip(data, max as u64).map_err(failed) }
    deflate => deflate_sync(data, level: u32) { Ok(compress::deflate(data, level)) }
    inflate => inflate_sync(data, max: f64) { compress::inflate(data, max as u64).map_err(failed) }
    deflate_raw => deflate_raw_sync(data, level: u32) { Ok(compress::deflate_raw(data, level)) }
    inflate_raw => inflate_raw_sync(data, max: f64) { compress::inflate_raw(data, max as u64).map_err(failed) }
    brotli_compress => brotli_compress_sync(data, level: u32) { compress::brotli_compress(data, level).map_err(failed) }
    brotli_decompress => brotli_decompress_sync(data, max: f64) { compress::brotli_decompress(data, max as u64).map_err(failed) }
    zstd_compress => zstd_compress_sync(data, level: i32) { compress::zstd_compress(data, level).map_err(failed) }
    zstd_decompress => zstd_decompress_sync(data, max: f64) { compress::zstd_decompress(data, max as u64).map_err(failed) }
}

// Stream transforms use the caller's output window. Only the counts cross
// RecordOut. String decoders remain terminal operations in encoding.rs.
use lith_io::codec::{ByteCodec, CompressionState, WINDOW};
use crate::{Error, Opaque, Pinned, Scope, ViewMut};
use std::cell::RefCell;

#[lith::record]
pub struct CompressionProgress {
    consumed: u32,
    produced: u32,
    state: u32,
}

// Keep each constructor in a separate native entry. A literal format only
// reaches the corresponding entry through the overloaded TS constructor.
macro_rules! codec_entry {
    ($entry:ident, $codec:expr) => {
        #[lith::export]
        fn $entry(scope: &mut Scope<'_>) -> crate::Result<Pinned<Opaque<RefCell<CompressionState>>>> {
            Opaque::new(scope, RefCell::new($codec))?.pin()
        }
    };
}
codec_entry!(compression_gzip, CompressionState::gzip());
codec_entry!(compression_gunzip, CompressionState::gunzip());
codec_entry!(compression_deflate, CompressionState::deflate());
codec_entry!(compression_deflate_raw, CompressionState::deflate_raw());
codec_entry!(compression_inflate, CompressionState::inflate(true));
codec_entry!(compression_inflate_raw, CompressionState::inflate(false));
codec_entry!(compression_brotli, CompressionState::brotli());
codec_entry!(compression_unbrotli, CompressionState::unbrotli());
codec_entry!(compression_zstd, CompressionState::zstd().map_err(failed)?);
codec_entry!(compression_unzstd, CompressionState::unzstd().map_err(failed)?);

#[lith::export(record = true)]
fn compression_step(
    scope: &mut Scope<'_>, handle: &Opaque<RefCell<CompressionState>>,
    input: &Any, output: ViewMut<u8>, eof: bool,
) -> crate::Result<CompressionProgress> {
    let input = lith_core::kernel::BytesArg::decode(input.clone())?;
    if input.len() > WINDOW || output.len(scope)? > WINDOW {
        return Err(Error::Message("compression windows must be at most 64 KiB".into()));
    }
    let codec = handle.get(scope)?;
    let mut progress = None;
    input.with_read(scope, |data| output.with_write(scope, |buf| {
        let p = codec.borrow_mut().step(data, buf, eof).map_err(failed)?;
        let n = p.produced;
        progress = Some(CompressionProgress { consumed: p.consumed as u32, produced: n as u32, state: p.state as u32 });
        Ok(n)
    }))??;
    progress.ok_or(Error::Integration("missing compression progress"))
}
