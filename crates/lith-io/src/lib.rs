//! lith-io: async IO on the shared Tokio runtime, exposed to the managed runtime through `lith`.
//!
//! - [`stream`]: streams across the Rust ↔ TS boundary (Stream / Sink / Reader / Writer)
//! - [`fs`] (feature `fs`; includes the synchronous [`fs::blocking`]), [`process`] (feature `process`, child processes), [`http_client`], [`http_server`] (feature `net`, errors are [`net::NetError`]): async file and HTTP operations
//! - [`vfs`] (feature `vfs`): a subset of Node's `node:vfs` (memory, real directory and zip sources); the zip reading of [`archive`] is used by it
//! - [`compress`] (feature `compress`): gzip / zlib / raw deflate both ways, Brotli, Zstandard, CRC-32 (`lith:compress`)
//! - [`inflate`]: RFC 1951 decompression (shared by the deflate entries of zip and Lapis PNG)
//! - [`errno`]: errno names and libuv description text (the fs error type is in [`fs`]: a plain Rust type)

// liblith.a: system frameworks that third-party dependencies require through #[link] are written into the manifest section (the compiler takes them from the manifest when linking a program).
// net: rustls-native-certs → security-framework (Security, CoreFoundation); vfs: notify's FSEvents (CoreServices, CoreFoundation)
#[cfg(feature = "net")]
lith_macros::manifest!(
    r#"{"k":"link","os":"macos","framework":"Security"}"#,
    r#"{"k":"link","os":"macos","framework":"CoreFoundation"}"#,
    r#"{"k":"link","os":"ios","framework":"CoreFoundation"}"#
);
#[cfg(feature = "vfs")]
lith_macros::manifest!(
    r#"{"k":"link","os":"macos","framework":"CoreServices"}"#,
    r#"{"k":"link","os":"macos","framework":"CoreFoundation"}"#
);

#[cfg(feature = "compress")]
pub mod compress;
#[cfg(feature = "compress")]
pub mod codec;
#[cfg(all(feature = "vfs", any(test, feature = "compress")))]
pub mod archive;
pub mod errno;
#[cfg(feature = "fs")]
pub mod fs;
pub mod inflate;
#[cfg(feature = "net")]
pub mod http_client;
#[cfg(feature = "net")]
mod http_common;
#[cfg(all(feature = "net", lith_inspect))]
pub mod inspect;
#[cfg(feature = "net")]
pub mod probe;
#[cfg(feature = "net")]
pub mod http_server;
#[cfg(feature = "net")]
mod ws;
#[cfg(feature = "net")]
pub mod net;
#[cfg(feature = "process")]
pub mod process;
#[cfg(all(feature = "process", unix))]
mod process_tree;
#[cfg(feature = "process")]
pub mod pty;
#[cfg(feature = "rt")]
pub mod stream;
#[cfg(feature = "rt")]
pub use stream::{
    channel, channel_with_weight, from_io, io_error, iter, BudgetSnapshot, Delivery, ItemChannel,
    Reader, Sink, Stream, StreamKernel, Weight, Writer,
};
#[cfg(feature = "vfs")]
pub mod vfs;

pub use errno::{errno_name, errno_text};

#[cfg(test)]
use {lith_core_test_program as _, lith_runtime as _};

#[cfg(any(feature = "process", all(feature = "fs", feature = "rt")))]
fn blocking<T>(f: impl FnOnce() -> T) -> T {
    match tokio::runtime::Handle::try_current().map(|h| h.runtime_flavor()) {
        Ok(tokio::runtime::RuntimeFlavor::MultiThread) => tokio::task::block_in_place(f),
        _ => f(),
    }
}

#[cfg(any(feature = "compress", feature = "vfs"))]
/// CRC-32 (IEEE 802.3, the one of zip and PNG), continuing from `initial` (Node's `zlib.crc32(data, value)`; 0 when starting).
pub fn crc32(data: &[u8], initial: u32) -> u32 {
    let mut h = crc32fast::Hasher::new_with_initial(initial);
    h.update(data);
    h.finalize()
}

/// `FileExt::read_exact_at` on every host: positional reads (`pread` on Unix, `seek_read` on Windows, which may return short).
#[cfg(all(unix, any(feature = "net", feature = "vfs")))]
fn read_exact_at(file: &std::fs::File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(buffer, offset)
}

#[cfg(all(windows, any(feature = "net", feature = "vfs")))]
fn read_exact_at(file: &std::fs::File, mut buffer: &mut [u8], mut offset: u64) -> std::io::Result<()> {
    {
        use std::os::windows::fs::FileExt;
        while !buffer.is_empty() {
            match file.seek_read(buffer, offset) {
                Ok(0) => return Err(std::io::ErrorKind::UnexpectedEof.into()),
                Ok(n) => {
                    buffer = &mut buffer[n..];
                    offset += n as u64;
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }
}
