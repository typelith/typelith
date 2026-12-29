//! Bincode-LE (`runtime/bincode-le.ts`) for the WinRT dispatcher: lith-core's shared reader / writer and reply
//! envelope (`crate::bincode`, also the JNI dispatcher's), plus the HRESULT → `PlatformError` mapping.
use super::Hresult;

pub use crate::bincode::{envelope_err, Fail, Reader, Result, Writer};

impl Fail {
    /// A failing HRESULT: `E_ACCESSDENIED` → PERMISSION_DENIED, `REGDB_E_CLASSNOTREG` → UNSUPPORTED_OS,
    /// `HRESULT_FROM_WIN32(ERROR_CANCELLED)` → USER_CANCELLED (an operation or a dialog the user dismissed), else INTERNAL.
    pub fn hresult(hr: Hresult, what: &str) -> Self {
        let code = match hr {
            super::E_ACCESSDENIED => "PERMISSION_DENIED",
            super::REGDB_E_CLASSNOTREG => "UNSUPPORTED_OS",
            super::HRESULT_ERROR_CANCELLED => "USER_CANCELLED",
            _ => "INTERNAL",
        };
        Self::new(code, format!("{what}: HRESULT 0x{:08x}", hr as u32))
    }
}

/// A whole reply: the result bytes after u8 0 (a [`Writer::ok`]), or the error envelope.
pub fn envelope(r: Result<Writer>) -> Vec<u8> {
    match r {
        Ok(w) => w.0,
        Err(f) => envelope_err(&f),
    }
}
