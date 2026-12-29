//! Keep byte adapters and their generic instantiations in independent
//! archive members. A byte transfer or Base64 call must not extract HTTP or TLS.
#![forbid(unsafe_code)]

extern crate self as lith;
pub use lith_core::kernel::{__native, Any, Error, Managed, OwnedBytes, Pinned, Result, Scope, SysError, ValueCodec};
pub use lith_macros::{class, methods, record};

#[cfg(feature = "encoding")]
mod encoding;

#[cfg(feature = "io")]
use lith_core::kernel::Bytes;

/// TransferArrayBuffer: the storage moves to a new Bytes (no copy) and `bytes` is
/// detached.
#[cfg(feature = "io")]
#[lith_macros::export_native]
fn bytes_transfer(scope: &mut Scope<'_>, bytes: Pinned<Bytes>) -> Result<Pinned<Bytes>> {
    let storage = bytes.get(scope)?.take_storage(scope)?;
    Bytes::from_owned(scope, storage)?.pin()
}
