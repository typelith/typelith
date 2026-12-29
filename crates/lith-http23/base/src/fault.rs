//! Failures under one set of codes for both protocols, and the once-only end of an exchange or a connection.
use parking_lot::Mutex;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

pub const RESET: &str = "E_RESET";
pub const REFUSED: &str = "E_REFUSED";
pub const CLOSED: &str = "E_CLOSED";
pub const CONNECTION: &str = "E_CONNECTION";
pub const TIMED_OUT: &str = "ETIMEDOUT";
pub const PROTOCOL: &str = "E_PROTOCOL";
pub const TOO_LARGE: &str = "E_TOO_LARGE";
pub const CANCELLED: &str = "ECANCELED";
pub const FINGERPRINT: &str = "E_FINGERPRINT";
pub const ADMISSION: &str = "E_ADMISSION";
pub const INVALID: &str = "EINVAL";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fault {
    pub code: &'static str,
    pub message: String,
}

impl Fault {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into() }
    }
    pub fn cancelled() -> Self {
        Self::new(CANCELLED, "the request was cancelled")
    }
    /// An OS error under its errno name.
    pub fn os(error: &std::io::Error, what: &str) -> Self {
        let code = error.raw_os_error().map_or(CONNECTION, lith::io::errno_name);
        Self::new(code, format!("{what}: {error}"))
    }
}

impl From<Fault> for lith::SysError {
    fn from(f: Fault) -> Self {
        lith::SysError::new(f.code, "http23", f.message)
    }
}
impl From<Fault> for lith::Error {
    fn from(f: Fault) -> Self {
        lith::SysError::from(f).into()
    }
}
impl From<Fault> for std::io::Error {
    fn from(f: Fault) -> Self {
        lith::io::io_error(f.into())
    }
}

/// Settles once: `None` is a regular end. The first outcome stays.
#[derive(Clone, Default)]
pub struct Latch(Arc<LatchState>);
#[derive(Default)]
struct LatchState {
    ended: CancellationToken,
    outcome: Mutex<Option<Fault>>,
}

impl Latch {
    pub fn end(&self, outcome: Option<Fault>) {
        let mut slot = self.0.outcome.lock();
        if !self.0.ended.is_cancelled() {
            *slot = outcome;
            self.0.ended.cancel();
        }
    }
    pub fn ended(&self) -> bool {
        self.0.ended.is_cancelled()
    }
    pub fn fault(&self) -> Option<Fault> {
        self.0.outcome.lock().clone()
    }
    pub async fn wait(&self) -> Option<Fault> {
        self.0.ended.cancelled().await;
        self.fault()
    }
}
