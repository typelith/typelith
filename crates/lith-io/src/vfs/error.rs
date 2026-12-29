//! `VfsError`: the [`FsError`] of `lith:fs` (Node's `code` / `syscall` / `path`) plus a detail (what is broken in a zip).

use crate::errno::posix;
use crate::fs::FsError;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VfsError {
    /// `path` is the normalized path inside the virtual file system (the given host path when opening an archive or building a source)
    pub error: FsError,
    /// Detail, may be empty
    pub detail: String,
}

impl std::ops::Deref for VfsError {
    type Target = FsError;
    fn deref(&self) -> &FsError {
        &self.error
    }
}

impl From<FsError> for VfsError {
    fn from(error: FsError) -> VfsError {
        VfsError { error, detail: String::new() }
    }
}

impl VfsError {
    /// An error without syscall and path yet (used inside sources; the outer [`VfsError::at`] fills them).
    pub(crate) fn new(code: &'static str, errno: i32) -> VfsError {
        FsError { code, errno, ..FsError::default() }.into()
    }
    pub(crate) fn not_found() -> VfsError {
        VfsError::new("ENOENT", posix::ENOENT)
    }
    pub(crate) fn not_dir() -> VfsError {
        VfsError::new("ENOTDIR", posix::ENOTDIR)
    }
    pub(crate) fn is_dir() -> VfsError {
        VfsError::new("EISDIR", posix::EISDIR)
    }
    pub(crate) fn exists() -> VfsError {
        VfsError::new("EEXIST", posix::EEXIST)
    }
    pub(crate) fn read_only() -> VfsError {
        VfsError::new("EROFS", posix::EROFS)
    }
    pub(crate) fn bad_zip(detail: &str) -> VfsError {
        VfsError { detail: detail.to_string(), ..VfsError::new("EINVAL", posix::EINVAL) }
    }
    /// An operating system error.
    pub(crate) fn io(e: &std::io::Error) -> VfsError {
        crate::fs::ops::io_error(e, "", "").into()
    }
    /// Fills syscall and path (does not change ones already set).
    pub(crate) fn at(mut self, syscall: &'static str, path: &str) -> VfsError {
        if self.error.syscall.is_empty() {
            self.error.syscall = syscall;
            self.error.path = path.to_string();
        }
        self
    }
}

impl std::fmt::Display for VfsError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.error.message())?;
        if !self.detail.is_empty() {
            write!(f, " ({})", self.detail)?;
        }
        Ok(())
    }
}

impl std::error::Error for VfsError {}
