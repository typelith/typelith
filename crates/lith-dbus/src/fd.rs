//! Unix file descriptors in messages (the `h` type). A message owns the descriptors that travel with it as
//! [`Fd`]s (shared, closed when the last clone goes); a body's `h` value is an index into that list
//! ([`crate::Value::Fd`]), the header's `UNIX_FDS` field its length. The `SCM_RIGHTS` socket calls are the only `unsafe`
//! of the feature and live in `lith-core` (`platform::fdpass`), so this crate stays `#![forbid(unsafe_code)]`.
use std::os::fd::{AsFd, BorrowedFd, OwnedFd};
use std::sync::Arc;

/// One descriptor a message carries.
#[derive(Clone, Debug)]
pub struct Fd(pub Arc<OwnedFd>);

impl Fd {
    pub fn new(fd: OwnedFd) -> Fd {
        Fd(Arc::new(fd))
    }
    pub fn as_fd(&self) -> BorrowedFd<'_> {
        self.0.as_fd()
    }
    /// A new descriptor for the same open file (`dup` with close-on-exec).
    pub fn try_clone(&self) -> crate::Result<OwnedFd> {
        Ok(self.0.try_clone()?)
    }
}

impl PartialEq for Fd {
    fn eq(&self, other: &Fd) -> bool {
        use std::os::fd::AsRawFd;
        self.0.as_raw_fd() == other.0.as_raw_fd()
    }
}
