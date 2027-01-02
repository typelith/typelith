//! The ring entries of `lith:internal:system`: `lith:crypto` and `crypto.subtle`. A crate of its own, for its own archive
//! members: the linker keeps every exception table of a member it extracts, so a digest must not extract HTTP or TLS.
#![forbid(unsafe_code)]

extern crate self as lith;
pub use lith_core::kernel::{__native, Any, Bytes, Error, Managed, OwnedBytes, Pinned, Promise, Result, Scope, SysError, ValueCodec, View, ViewMut};
pub use lith_macros::{class, methods};

mod crypto;
mod digest;
mod keys;
mod webcrypto;

fn invalid(_: impl std::fmt::Debug) -> SysError {
    SysError::new("ERR_CRYPTO_OPERATION_FAILED", "crypto", "Invalid key, parameters or authentication tag")
}

fn closed_key() -> Error {
    Error::Type {
        expected: "open SecretKey",
        actual: "closed SecretKey".into(),
    }
}
